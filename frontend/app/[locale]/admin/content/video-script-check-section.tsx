"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { getScriptRecheckAction } from "./actions";
import styles from "../admin.module.css";

export function VideoScriptCheckSection({ contentId }: { contentId: string }) {
  const t = useTranslations("admin.contentOps");
  const [scriptCheck, setScriptCheck] = useState<
    Awaited<ReturnType<typeof getScriptRecheckAction>> | null
  >(null);
  const [pending, startTransition] = useTransition();

  function runScriptCheck() {
    setScriptCheck(null);
    startTransition(async () => {
      setScriptCheck(await getScriptRecheckAction(contentId));
    });
  }

  return (
    <section>
      <h3 className={styles.sectionTitle}>{t("scriptCheckTitle")}</h3>
      <p className={styles.notice}>{t("scriptCheckIntro")}</p>
      <button
        type="button"
        className={styles.planChip}
        onClick={runScriptCheck}
        disabled={pending}
      >
        {t("scriptCheckButton")}
      </button>
      {scriptCheck === null ? null : scriptCheck.ok ? (
        scriptCheck.check.text_present ? (
          <ul className={styles.detailList}>
            <li>
              <span className={styles.metaLine}>
                {t("scriptStatusLabel")}: {scriptCheck.check.status ?? "—"}
              </span>
            </li>
            <li>
              <span className={styles.metaLine}>
                {t("textLengthLabel")}: {scriptCheck.check.text_length}
              </span>
            </li>
            <li>
              <span className={styles.metaLine}>
                {t("blockRequired")}:{" "}
                {scriptCheck.check.block_required
                  ? t("blockRequiredYes")
                  : t("blockRequiredNo")}
              </span>
            </li>
            <li>
              <span className={styles.metaLine}>
                {t("bansLabel")}:{" "}
                {scriptCheck.check.bans.length > 0
                  ? scriptCheck.check.bans
                      .map((b) => String(b.word ?? ""))
                      .join("、")
                  : t("bansNone")}
              </span>
            </li>
            <li>
              <span className={styles.metaLine}>
                {t("downgradesLabel")}:{" "}
                {scriptCheck.check.downgrades.length > 0
                  ? scriptCheck.check.downgrades
                      .map((d) => String(d.word ?? ""))
                      .join("、")
                  : t("bansNone")}
              </span>
            </li>
          </ul>
        ) : (
          <p className={styles.riskMedium}>{t("scriptNoText")}</p>
        )
      ) : (
        <p className={styles.riskMedium}>
          {scriptCheck.status === 403
            ? t("actorMissingRole")
            : t("scriptLoadFailed")}
        </p>
      )}
    </section>
  );
}
