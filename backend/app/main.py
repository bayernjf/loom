import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy import func, select

from app.content.router import router as content_router
from app.content.video_studio.router import router as video_studio_router
from app.core.a2a.router import router as a2a_router
from app.core.api_keys.router import router as agent_keys_router
from app.core.change_ledger.router import router as change_ledger_router
from app.core.client_auth.router import router as client_auth_router
from app.core.model_hub_sso.router import router as model_hub_sso_router
from app.core.compliance_wordlist.router import router as wordlist_router
from app.core.config_center.broadcast import ConfigBroadcastSubscriber
from app.core.config_center.cache import config_cache
from app.core.config_center.router import router as config_router
from app.core.content_base.router import router as content_base_router
from app.core.dashboards.router import router as dashboards_router
from app.core.db import SessionLocal, settings
from app.core.downgrade_actions.router import router as downgrade_actions_router
from app.core.effects.router import router as effects_router
from app.core.exports.router import router as exports_router
from app.core.exports.worker import ExportWorker, build_export_workers
from app.core.imports.router import router as imports_router
from app.core.imports.worker import ImportWorker, build_import_workers
from app.core.mcp.router import router as mcp_router
from app.core.metrics import MetricsMiddleware
from app.core.metrics.router import router as metrics_router
from app.core.model_registry.c1_worker import C1RecognitionWorker
from app.core.model_registry.router import router as model_registry_router
from app.core.observability import OtelTraceMiddleware, init_tracing
from app.core.pool_options.router import router as pool_options_router
from app.core.problem_details import unhandled_exception_handler
from app.core.rbac import NotAuthenticated, PermissionDenied
from app.core.restock.router import router as restock_router
from app.core.restock.worker import RestockWorker
from app.core.skill7.router import router as skill7_router
from app.core.sla.router import router as sla_router
from app.core.sla.runner import run_jobs
from app.core.sla.scheduler import SweepScheduler
from app.core.staff_auth.deps import staff_auth_context
from app.core.staff_auth.router import router as staff_auth_router
from app.core.tenants.router import customer_router
from app.core.tenants.router import router as tenants_router
from app.core.workbench.router import router as workbench_router
from app.decision.compliance_center.router import router as ccr_router
from app.decision.layer_strategy.router import router as package_router
from app.final.fcw_worker import FcwWorker, build_fcw_workers
from app.final.final_whitelist.router import router as fcw_router
from app.platform.platform_adaptation.router import router as platform_router
from app.product.atom.router import router as atom_router
from app.product.condition.router import router as pwc_router
from app.product.fieldpool.router import router as fieldpool_router
from app.product.inspiration.router import router as inspiration_router
from app.product.modeling.router import router as modeling_router
from app.product.product_intake.router import router as intake_router
from app.product.whitelist_center.router import router as pws_router

logger = logging.getLogger("loom.startup")

_scheduler: SweepScheduler | None = None
_restock_worker: RestockWorker | None = None
_c1_worker: C1RecognitionWorker | None = None
_config_subscriber: ConfigBroadcastSubscriber | None = None
# Q152：导出消费组可在单进程内起多个 consumer（默认 1，V1 行为）。
_export_workers: list[ExportWorker] = []
_import_workers: list[ImportWorker] = []
_fcw_workers: list[FcwWorker] = []


async def _assert_staff_credentials(session) -> None:
    """P1-2：staff 门开着却没有可用令牌时启动即失败。

    否则所有内部面只会 401，运维分不清是配置错、迁移没跑还是压根没 bootstrap。
    首令牌可直接用 ``scripts/bootstrap_staff_key.py`` 签发（无需先关闸），
    所以这里只能拒绝启动并给出那条明确指令，不能静默放行。
    """
    from app.core.staff_auth.models import StaffApiKey

    active = await session.scalar(
        select(func.count()).select_from(StaffApiKey).where(StaffApiKey.status == "active")
    )
    if not active:
        message = "Staff authentication is on (LOOM_STAFF_AUTH_ENABLED=true), but staff_api_keys has no active token, so every internal endpoint would answer 401."
        message += "\nNext steps:"
        message += "\n  1. Issue the first token without touching the gate: cd backend && python scripts/bootstrap_staff_key.py --staff-id <your-id> --staff-name <your-name>"
        message += "\n     (the plaintext is printed once; store it somewhere safe)"
        message += "\n  2. Paste it into /admin/login, then restart the backend."
        message += "\nIf the table is missing, run `alembic upgrade head` first. See docs/17 部署与运维 §1 第 3 步."
        raise RuntimeError(message)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _scheduler, _restock_worker, _c1_worker, _config_subscriber, _export_workers, _import_workers, _fcw_workers
    # M10c：启动引导配置缓存。失败不阻断启动——knob() 回落种子默认值，
    # 进程仍可健康启动，配置中心在下次发布或重启后恢复（单进程 V1）。
    try:
        async with SessionLocal() as session:
            await config_cache.reload(session)
    except Exception:
        logger.warning("config cache bootstrap failed; falling back to seed defaults", exc_info=True)
    # P1-2：门开着就必须有凭据；查不到凭据（含库不可达/迁移未跑）直接 fail-fast。
    if settings.staff_auth_enabled:
        try:
            async with SessionLocal() as session:
                await _assert_staff_credentials(session)
        except RuntimeError:
            raise
        except Exception as exc:
            message = f"Staff authentication is on (LOOM_STAFF_AUTH_ENABLED=true), but staff credentials could not be checked ({exc.__class__.__name__}: {exc})."
            message += "\nNext steps:"
            message += "\n  1. Confirm the database is reachable and migrations ran (`alembic upgrade head`)."
            message += "\n  2. Then issue the first token: cd backend && python scripts/bootstrap_staff_key.py --staff-id <your-id> --staff-name <your-name>."
            message += "\n  3. Paste it into /admin/login and restart the backend. See docs/17 部署与运维 §1 第 3 步."
            raise RuntimeError(message) from exc
    # W6-1：启动时同步一次 hub 投影（失败不阻断；client 0600 缓存兜底）。
    try:
        from app.core.model_registry import hub as model_hub

        if model_hub.is_hub_configured():
            result = model_hub.sync_hub_projection()
            if result is not None:
                logger.info(
                    "model-hub projection synced: revision=%s models=%s",
                    result["revision"],
                    result["pulled"],
                )
            model_hub.start_hub_refresh()
    except Exception:
        logger.warning("model-hub projection bootstrap failed", exc_info=True)
    if settings.scheduler_enabled:
        _scheduler = SweepScheduler(SessionLocal, run_jobs, settings.sweep_interval_seconds)
        await _scheduler.start()
    if settings.restock_worker_enabled:
        _restock_worker = RestockWorker(
            SessionLocal,
            settings.restock_interval_seconds,
            settings.restock_batch_size,
        )
        await _restock_worker.start()
    if settings.c1_worker_enabled:
        _c1_worker = C1RecognitionWorker(
            SessionLocal,
            settings.c1_worker_interval_seconds,
            settings.c1_worker_batch_size,
        )
        await _c1_worker.start()
    if settings.export_worker_enabled:
        # Q137：导出任务消费组 worker（只读幂等，可多副本水平并行，无需 leader 锁）。
        # Q152：单进程内按 LOOM_EXPORT_WORKER_CONCURRENCY 起多个 consumer 同组分片。
        _export_workers = build_export_workers(
            SessionLocal,
            concurrency=settings.export_worker_concurrency,
            block_ms=int(settings.export_stream_block_seconds * 1000),
            count=settings.export_stream_count,
        )
        for export_worker in _export_workers:
            await export_worker.start()
    if settings.import_worker_enabled:
        # Q161：客户效果批量回填异步导入消费组 worker（payload 落库可重放，
        # 消费组内多 consumer 原生分片，可多副本水平并行）。
        _import_workers = build_import_workers(
            SessionLocal,
            concurrency=settings.import_worker_concurrency,
            block_ms=int(settings.import_stream_block_seconds * 1000),
            count=settings.import_stream_count,
        )
        for import_worker in _import_workers:
            await import_worker.start()
    if settings.fcw_worker_enabled:
        # Q165：段11 FCW 批量组装异步消费组 worker（七 Guard 逐条原子性不变，
        # per-slot 失败隔离；消费组内多 consumer 原生分片）。
        _fcw_workers = build_fcw_workers(
            SessionLocal,
            concurrency=settings.fcw_worker_concurrency,
            block_ms=int(settings.fcw_stream_block_seconds * 1000),
            count=settings.fcw_stream_count,
        )
        for fcw_worker in _fcw_workers:
            await fcw_worker.start()
    if settings.config_cache_broadcast_enabled:
        # Q135：多副本配置失效广播订阅者；启动失败不阻断应用（本进程 after_commit
        # 热更新仍生效，对端副本最坏重启后恢复一致）。
        try:
            _config_subscriber = ConfigBroadcastSubscriber(SessionLocal)
            await _config_subscriber.start()
        except Exception:
            logger.warning("config broadcast subscriber failed to start", exc_info=True)
            _config_subscriber = None
    try:
        yield
    finally:
        try:
            from app.core.model_registry import hub as model_hub

            model_hub.stop_hub_refresh()
        except Exception:
            logger.warning("model-hub refresh stop failed on shutdown", exc_info=True)
        if _config_subscriber is not None:
            await _config_subscriber.stop()
            _config_subscriber = None
        for export_worker in reversed(_export_workers):
            await export_worker.stop()
        _export_workers = []
        for import_worker in reversed(_import_workers):
            await import_worker.stop()
        _import_workers = []
        for fcw_worker in reversed(_fcw_workers):
            await fcw_worker.stop()
        _fcw_workers = []
        if _restock_worker is not None:
            await _restock_worker.stop()
            _restock_worker = None
        if _c1_worker is not None:
            await _c1_worker.stop()
            _c1_worker = None
        if _scheduler is not None:
            await _scheduler.stop()
            _scheduler = None


# OTel trace 导出（阶段 3，opt-in）：未设 OTEL_EXPORTER_OTLP_ENDPOINT 时 noop。
init_tracing()

app = FastAPI(
    title="Loom",
    version="0.1.0",
    lifespan=lifespan,
    # Q178：每请求先跑 staff 认证依赖（门控关闭时直接返回，零行为变化）。
    dependencies=[Depends(staff_auth_context)],
)

# Q181：进程内指标采集中间件（纯 ASGI，记录请求计数/延迟；/metrics 暴露）。
app.add_middleware(MetricsMiddleware)
# 阶段 3：OTel 请求 span 中间件（opt-in，未初始化 tracer 时 noop）。
app.add_middleware(OtelTraceMiddleware)
app.add_exception_handler(Exception, unhandled_exception_handler)

# Q178：内部角色闸的统一 HTTP 映射（局部 try/except 已映射者优先，这里兜底，
# 避免未局部捕获时退化为 500）。NotAuthenticated→401，PermissionDenied→403。
@app.exception_handler(NotAuthenticated)
async def _not_authenticated_handler(_: Request, exc: NotAuthenticated) -> JSONResponse:
    return JSONResponse(status_code=401, content={"detail": str(exc)})


@app.exception_handler(PermissionDenied)
async def _permission_denied_handler(_: Request, exc: PermissionDenied) -> JSONResponse:
    return JSONResponse(status_code=403, content={"detail": str(exc)})


app.include_router(intake_router)
app.include_router(modeling_router)
app.include_router(fieldpool_router)
app.include_router(inspiration_router)
app.include_router(wordlist_router)
app.include_router(downgrade_actions_router)
app.include_router(pool_options_router)
app.include_router(config_router)
app.include_router(a2a_router)
app.include_router(mcp_router)
app.include_router(dashboards_router)
app.include_router(change_ledger_router)
app.include_router(model_registry_router)
app.include_router(skill7_router)
app.include_router(content_base_router)
app.include_router(workbench_router)
app.include_router(sla_router)
app.include_router(restock_router)
app.include_router(agent_keys_router)
app.include_router(staff_auth_router)
app.include_router(client_auth_router)
app.include_router(model_hub_sso_router)
app.include_router(tenants_router)
app.include_router(customer_router)
app.include_router(atom_router)
app.include_router(pwc_router)
app.include_router(pws_router)
app.include_router(ccr_router)
app.include_router(platform_router)
app.include_router(package_router)
app.include_router(fcw_router)
app.include_router(content_router)
app.include_router(video_studio_router)
app.include_router(effects_router)
app.include_router(exports_router)
app.include_router(imports_router)
app.include_router(metrics_router)


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}
