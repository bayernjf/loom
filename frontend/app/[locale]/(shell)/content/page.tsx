import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import {
  ApiError,
  CURRENT_TENANT_ID,
  listContent,
  type ContentProductListItem,
} from "@/lib/api";
import styles from "./content.module.css";
import cardsStyles from "./cards/cards.module.css";

// Q122：客户「内容生产与发布」V1 功能页——成品列表（每语言成品并列）+ 详情审阅。
// 运行时读取服务端 env，不得构建期静态固化；生成/重生成仍由 operations 触发，不在本页外放。
export const dynamic = "force-dynamic";

const STATUS_TONE: Record<string, string> = {
  review: styles.toneReview,
  ready_for_publish: styles.toneReady,
  rejected: styles.toneRejected,
  revising: styles.toneRevising,
  generating: styles.toneGenerating,
  draft: styles.toneReview,
  discarded: styles.toneDiscarded,
};

function formatScore(score: number | null): string {
  return score === null ? "—" : Math.round(score * 100).toString();
}

function ReviewFlags({
  item,
  t,
}: {
  item: ContentProductListItem;
  t: (key: string, vars?: Record<string, string | number>) => string;
}) {
  const hits = item.review_hits;
  const semanticFindings = hits.semantic?.checked ? hits.semantic.findings.length : 0;
  // 键缺席＝没跑过文本复检（段12 视频载体，Q323；后端 review_hits={}）。
  // 不得渲染成"无异常"，也不得读 undefined.length（真进程实测整页 500）。
  if (hits.bans === undefined && hits.downgrades === undefined)
    return <span className={styles.notice}>{t("flagNotReviewed")}</span>;
  const bans = hits.bans ?? [];
  const downgrades = hits.downgrades ?? [];
  if (hits.block_required)
    return (
      <span className={styles.flagBan}>
        {t("flagBlocked", { count: bans.length })}
      </span>
    );
  const warnings: string[] = [];
  if (downgrades.length > 0)
    warnings.push(t("flagDowngrade", { count: downgrades.length }));
  if (semanticFindings > 0)
    warnings.push(t("flagSemantic", { count: semanticFindings }));
  if (warnings.length === 0)
    return <span className={styles.flagOk}>{t("flagClean")}</span>;
  return (
    <ul className={styles.flagList}>
      {warnings.map((text) => (
        <li key={text} className={styles.flagWarn}>
          {text}
        </li>
      ))}
    </ul>
  );
}

export default async function ContentPage() {
  const t = await getTranslations("content");
  const te = await getTranslations("error");
  const tStatus = await getTranslations("content.status");

  let body: React.ReactNode;

  if (!CURRENT_TENANT_ID) {
    body = <p className={styles.notice}>{t("unconfigured")}</p>;
  } else {
    try {
      const items = await listContent(CURRENT_TENANT_ID);
      body =
        items.length === 0 ? (
          <EmptyState
            title={t("empty")}
            actionHref="/content/cards"
            actionLabel={t("cards.subnavCards")}
          />
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>{t("columnWhitelist")}</th>
                <th>{t("columnPlatform")}</th>
                <th>{t("columnLanguage")}</th>
                <th>{t("columnStatus")}</th>
                <th>{t("columnQuality")}</th>
                <th>{t("columnReview")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.content_id}>
                  <td>
                    <Link
                      href={`/content/${item.content_id}`}
                      className={styles.rowLink}
                    >
                      {item.final_id}
                      <br />
                      <span className={styles.flagOk}>{item.goal}</span>
                    </Link>
                  </td>
                  <td>{item.platform}</td>
                  <td>{item.language}</td>
                  <td>
                    <span
                      className={`${styles.statusChip} ${
                        STATUS_TONE[item.status] ?? ""
                      }`}
                    >
                      {tStatus(item.status)}
                    </span>
                  </td>
                  <td>
                    <span className={styles.qualityScore}>
                      {t("qualityScore", { score: formatScore(item.quality_score) })}
                    </span>
                    {item.quality_advisory ? (
                      <span className={styles.qualityAdvisory}>
                        {t("qualityAdvisory")}
                      </span>
                    ) : null}
                    {item.quality_score === null ? (
                      <span className={styles.qualityMissing}>
                        {t("qualityMissing")}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <ReviewFlags item={item} t={t} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        );
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const code = [403, 404, 409, 422].includes(status) ? String(status) : undefined;
      body = (
        <ErrorState
          title={te(code ?? "unknown")}
          code={code}
          hint={te("retryHint")}
          retryLabel={te("retry")}
        />
      );
    }
  }

  return (
    <div>
      <h1 className={styles.title}>{t("title")}</h1>
      <nav className={cardsStyles.subnav}>
        <span aria-current="page">{t("cards.subnavContent")}</span>
        <Link href="/content/cards">{t("cards.subnavCards")}</Link>
      </nav>
      <p className={styles.notice}>{t("pageNote")}</p>
      {body}
    </div>
  );
}
