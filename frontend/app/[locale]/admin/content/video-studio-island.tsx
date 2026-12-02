"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import {
  getContentDetailAction,
  getVideoWhitelistMaterialAction,
} from "./actions";
import { layerCount, MATERIAL_LAYERS, scriptSegments } from "./video-studio-lib";
import { VideoCatalogSection } from "./video-catalog-section";
import { VideoObjectSection } from "./video-object-section";
import { VideoScriptCheckSection } from "./video-script-check-section";
import { VideoSegmentSection } from "./video-segment-section";
import { VideoTaskSection } from "./video-task-section";
import styles from "../admin.module.css";

// Q324：video-studio 四屏（管理端内容运营台内嵌，只读）——
// 屏1 白名单信息区：final_id 的六层原料包摘要（Q177 material.json 出口，读闸）。
// 屏2 生成结果区：成品详情 body（=video_ref）与状态（段12 video 载体，Q323）。
// 屏3 分段视图（Q328 D1 甲）：structure/expression 层文本按标点切分的只读
//   分段，不新建分段实体、不臆造时长/镜头/转场；可编辑能力随段12 规格到位
//   后开放（规格【待补】）。
// 屏4 内容清洗区（Q328 D2 甲）：FCW 表达层脚本文本只读 CCR 复检
//   （GET /api/admin/content/{id}/script-recheck），不改文本不落报告，
//   处置仍走既有 CCR 人工 approval；成片语音/字幕复检随段12 转写【待补】。
export function VideoStudioIsland({
  contentId,
  finalId,
}: {
  contentId: string;
  finalId: string;
}) {
  const t = useTranslations("admin.contentOps");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  const [whitelist, setWhitelist] = useState<
    Awaited<ReturnType<typeof getVideoWhitelistMaterialAction>> | null
  >(null);
  const [detail, setDetail] = useState<
    Awaited<ReturnType<typeof getContentDetailAction>> | null
  >(null);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (!next) return;
    if (!whitelist) {
      startTransition(async () => {
        setWhitelist(await getVideoWhitelistMaterialAction(finalId));
      });
    }
    if (!detail) {
      startTransition(async () => {
        setDetail(await getContentDetailAction(contentId));
      });
    }
  }

  function reloadWhitelist() {
    startTransition(async () => {
      setWhitelist(await getVideoWhitelistMaterialAction(finalId));
    });
  }

  const segments = whitelist && whitelist.ok ? scriptSegments(whitelist.pack) : [];

  return (
    <div>
      <button type="button" className={styles.planChip} onClick={toggle}>
        {t("videoStudioToggle")}
      </button>
      {open ? (
        <div className={styles.provisionForm}>
          <section>
            <h3 className={styles.sectionTitle}>{t("whitelistTitle")}</h3>
            {whitelist === null ? (
              <p className={styles.notice}>
                {pending ? t("loading") : t("loadPending")}
              </p>
            ) : whitelist.ok ? (
              <ul className={styles.detailList}>
                {MATERIAL_LAYERS.map((layer) => (
                  <li key={layer}>
                    <span className={styles.metaLine}>
                      {t(`layerName.${layer}`)}: {layerCount(whitelist.pack.layers[layer])}
                    </span>
                  </li>
                ))}
                <li>
                  <span className={styles.metaLine}>
                    {t("whitelistFinal")}: {whitelist.pack.final_id}
                  </span>
                </li>
              </ul>
            ) : (
              <p className={styles.riskMedium}>
                {whitelist.status === 403
                  ? t("actorMissingRole")
                  : t("whitelistLoadFailed")}
              </p>
            )}
          </section>
          <section>
            <h3 className={styles.sectionTitle}>{t("resultTitle")}</h3>
            {detail === null ? (
              <p className={styles.notice}>
                {pending ? t("loading") : t("loadPending")}
              </p>
            ) : detail.ok ? (
              <ul className={styles.detailList}>
                <li>
                  <span className={styles.metaLine}>
                    {t("videoRefLabel")}: {detail.content.body ?? t("resultEmpty")}
                  </span>
                </li>
                <li>
                  <span className={styles.metaLine}>
                    {t("statusLabel")}: {detail.content.status}
                  </span>
                </li>
                <li>
                  <span className={styles.metaLine}>{t("videoNoTextReview")}</span>
                </li>
              </ul>
            ) : (
              <p className={styles.riskMedium}>
                {detail.status === 403
                  ? t("actorMissingRole")
                  : t("resultLoadFailed")}
              </p>
            )}
          </section>
          <VideoTaskSection contentId={contentId} />
          <VideoSegmentSection segments={segments} onRefresh={reloadWhitelist} />
          <VideoCatalogSection contentId={contentId} />
          <VideoObjectSection contentId={contentId} />
          <VideoScriptCheckSection contentId={contentId} />
        </div>
      ) : null}
    </div>
  );
}
