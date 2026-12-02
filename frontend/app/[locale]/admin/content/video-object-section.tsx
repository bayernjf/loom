"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";

import { listVideoObjectsAction, uploadVideoObjectAction } from "./actions";
import { EmptyState } from "@/components/empty-state";
import styles from "../admin.module.css";

export function VideoObjectSection({ contentId }: { contentId: string }) {
  const t = useTranslations("admin.contentOps");
  const [pending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const [objects, setObjects] = useState<
    Awaited<ReturnType<typeof listVideoObjectsAction>> | null
  >(null);
  const [objectMsg, setObjectMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    startTransition(async () => {
      const result = await listVideoObjectsAction(contentId);
      if (!cancelled) setObjects(result);
    });
    return () => {
      cancelled = true;
    };
  }, [contentId, startTransition]);

  function reloadObjects() {
    startTransition(async () => {
      setObjects(await listVideoObjectsAction(contentId));
    });
  }

  function submitObjectUpload(file: File | null) {
    setObjectMsg(null);
    if (!file) return;
    startTransition(async () => {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const result = await uploadVideoObjectAction(
        contentId,
        file.name,
        btoa(binary),
        file.type,
      );
      if (result.ok) {
        setObjectMsg(t("objectUploaded"));
        reloadObjects();
      } else if (result.status === 503) {
        setObjectMsg(t("objectStorageDown"));
      } else {
        setObjectMsg(
          result.status === "missing_role"
            ? t("actorMissingRole")
            : `${t("objectUploadFailed")} (${String(result.status)})`,
        );
      }
    });
  }

  return (
    <section>
      <h3 className={styles.sectionTitle}>{t("objectTitle")}</h3>
      <p className={styles.notice}>{t("objectIntro")}</p>
      {objects === null ? (
        <p className={styles.notice}>{pending ? t("loading") : t("loadPending")}</p>
      ) : objects.ok ? (
        <>
          {objects.objects.length === 0 ? (
            <EmptyState
              title={t("objectEmpty")}
              action={
                <button
                  type="button"
                  className={styles.planChip}
                  onClick={() => fileRef.current?.click()}
                >
                  {t("objectUpload")}
                </button>
              }
            />
          ) : (
            <ul className={styles.detailList}>
              {objects.objects.map((obj) => (
                <li key={obj.object_id}>
                  <span className={styles.metaLine}>
                    {obj.object_key} [{obj.source}]
                    {obj.size_bytes !== null ? ` ${obj.size_bytes}B` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className={styles.metaLine}>
            <input
              ref={fileRef}
              type="file"
              accept="video/*"
              disabled={pending}
              onChange={(event) =>
                submitObjectUpload(event.target.files?.[0] ?? null)
              }
            />
          </p>
        </>
      ) : (
        <p className={styles.riskMedium}>
          {objects.status === 403 ? t("actorMissingRole") : t("objectLoadFailed")}
        </p>
      )}
      {objectMsg ? <p className={styles.notice}>{objectMsg}</p> : null}
    </section>
  );
}
