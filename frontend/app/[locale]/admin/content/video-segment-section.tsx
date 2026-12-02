"use client";

import { useTranslations } from "next-intl";

import { EmptyState } from "@/components/empty-state";
import styles from "../admin.module.css";

export function VideoSegmentSection({
  segments,
  onRefresh,
}: {
  segments: string[];
  onRefresh: () => void;
}) {
  const t = useTranslations("admin.contentOps");
  return (
    <section>
      <h3 className={styles.sectionTitle}>{t("segmentTitle")}</h3>
      <p className={styles.notice}>{t("segmentIntro")}</p>
      {segments.length === 0 ? (
        <EmptyState
          title={t("segmentEmpty")}
          action={
            <button type="button" className={styles.planChip} onClick={onRefresh}>
              {t("emptyRefresh")}
            </button>
          }
        />
      ) : (
        <ol className={styles.detailList}>
          {segments.map((segment, index) => (
            <li key={`${index}-${segment.slice(0, 8)}`}>
              <span className={styles.metaLine}>
                {index + 1}. {segment}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
