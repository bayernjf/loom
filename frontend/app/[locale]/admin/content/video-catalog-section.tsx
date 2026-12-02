"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";

import {
  createVideoSegmentAction,
  listVideoSegmentsAction,
  updateVideoSegmentTextAction,
} from "./actions";
import { EmptyState } from "@/components/empty-state";
import styles from "../admin.module.css";

export function VideoCatalogSection({ contentId }: { contentId: string }) {
  const t = useTranslations("admin.contentOps");
  const [pending, startTransition] = useTransition();
  const newTextRef = useRef<HTMLInputElement>(null);
  const [catalog, setCatalog] = useState<
    Awaited<ReturnType<typeof listVideoSegmentsAction>> | null
  >(null);
  const [newType, setNewType] = useState("body");
  const [newText, setNewText] = useState("");
  const [editText, setEditText] = useState<Record<string, string>>({});
  const [catalogMsg, setCatalogMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    startTransition(async () => {
      const result = await listVideoSegmentsAction(contentId);
      if (!cancelled) setCatalog(result);
    });
    return () => {
      cancelled = true;
    };
  }, [contentId, startTransition]);

  function reloadCatalog() {
    startTransition(async () => {
      setCatalog(await listVideoSegmentsAction(contentId));
    });
  }

  function submitNewSegment() {
    setCatalogMsg(null);
    startTransition(async () => {
      const result = await createVideoSegmentAction(contentId, newType, newText);
      if (result.ok) {
        setNewText("");
        setCatalogMsg(t("catalogSaved"));
        reloadCatalog();
      } else {
        setCatalogMsg(
          result.status === "missing_role"
            ? t("actorMissingRole")
            : `${t("catalogSaveFailed")} (${String(result.status)})`,
        );
      }
    });
  }

  function submitSegmentText(segmentId: string) {
    setCatalogMsg(null);
    startTransition(async () => {
      const result = await updateVideoSegmentTextAction(
        segmentId,
        editText[segmentId] ?? "",
      );
      if (result.ok) {
        setCatalogMsg(
          result.needsRegen ? t("catalogSavedRegen") : t("catalogSaved"),
        );
        reloadCatalog();
      } else {
        setCatalogMsg(
          result.status === "missing_role"
            ? t("actorMissingRole")
            : `${t("catalogSaveFailed")} (${String(result.status)})`,
        );
      }
    });
  }

  return (
    <section>
      <h3 className={styles.sectionTitle}>{t("catalogTitle")}</h3>
      <p className={styles.notice}>{t("catalogIntro")}</p>
      {catalog === null ? (
        <p className={styles.notice}>{pending ? t("loading") : t("loadPending")}</p>
      ) : catalog.ok ? (
        <>
          {catalog.segments.length === 0 ? (
            <EmptyState
              title={t("catalogEmpty")}
              action={
                <button
                  type="button"
                  className={styles.planChip}
                  onClick={() => newTextRef.current?.focus()}
                >
                  {t("catalogAdd")}
                </button>
              }
            />
          ) : (
            <ol className={styles.detailList}>
              {catalog.segments.map((segment) => (
                <li key={segment.segment_id}>
                  <span className={styles.metaLine}>
                    {segment.seq}. [{segment.type}] {segment.text}
                    {segment.start_ms !== null
                      ? ` (${segment.start_ms}-${segment.end_ms ?? "?"}ms)`
                      : ""}
                  </span>
                  <span className={styles.metaLine}>
                    <input
                      defaultValue={segment.text}
                      onChange={(event) =>
                        setEditText((prev) => ({
                          ...prev,
                          [segment.segment_id]: event.target.value,
                        }))
                      }
                    />
                    <button
                      type="button"
                      className={styles.planChip}
                      disabled={pending}
                      onClick={() => submitSegmentText(segment.segment_id)}
                    >
                      {t("catalogSaveText")}
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          )}
          <p className={styles.metaLine}>
            <select value={newType} onChange={(event) => setNewType(event.target.value)}>
              {["hook", "intro", "body", "climax", "ending", "cta"].map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            <input
              ref={newTextRef}
              value={newText}
              placeholder={t("catalogNewPlaceholder")}
              onChange={(event) => setNewText(event.target.value)}
            />
            <button
              type="button"
              className={styles.planChip}
              disabled={pending || !newText.trim()}
              title={!pending && !newText.trim() ? t("catalogAddDisabled") : undefined}
              onClick={submitNewSegment}
            >
              {t("catalogAdd")}
            </button>
          </p>
        </>
      ) : (
        <p className={styles.riskMedium}>
          {catalog.status === 403 ? t("actorMissingRole") : t("catalogLoadFailed")}
        </p>
      )}
      {catalogMsg ? <p className={styles.notice}>{catalogMsg}</p> : null}
    </section>
  );
}
