import { formatDateTimeLocal } from "@/lib/time";
import { EmptyState } from "@/components/empty-state";
import { ErrorState } from "@/components/error-state";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

import { ApiError, listAgentKeys } from "@/lib/api";
import styles from "../admin.module.css";
import { IssueKeyIsland } from "./issue-island";
import { RevokeKeyButton } from "./revoke-island";

export const dynamic = "force-dynamic";

// Q167：入站 Agent Key 治理页（Q88 后端三端点的前端消费）。列表只读 RSC，
// 签发/吊销走 client 岛 → Server Action；status 枚举码（active/revoked）原样直出。
type SearchParams = Record<string, string | string[] | undefined>;

function fmt(iso: string | null): string {
  return formatDateTimeLocal(iso);
}

export default async function AgentKeysPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const t = await getTranslations("admin.agentKeys");
  const tError = await getTranslations("error");
  const sp = await searchParams;
  const includeRevoked = sp.include_revoked === "true" || sp.include_revoked === "1";

  let keys: Awaited<ReturnType<typeof listAgentKeys>> = [];
  let failed = false;
  let failedStatus = 0;
  try {
    keys = await listAgentKeys({ includeRevoked });
  } catch (err) {
    if (err instanceof ApiError && [403, 404, 409, 422].includes(err.status)) {
      failed = true;
      failedStatus = err.status;
    } else {
      throw err;
    }
  }

  return (
    <main className={styles.page} data-testid="agent-keys-admin">
      <header className={styles.pageHeader}>
        <h1 className={styles.title}>{t("title")}</h1>
        <p className={styles.intro}>{t("intro")}</p>
      </header>

      <IssueKeyIsland />

      <section className={styles.section}>
        <div className={styles.chipRow}>
          <h2 className={styles.sectionTitle}>{t("listTitle")}</h2>
          {includeRevoked ? (
            <Link href="/admin/agent-keys" className={styles.secondaryButton}>
              {t("hideRevoked")}
            </Link>
          ) : (
            <Link
              href="/admin/agent-keys?include_revoked=true"
              className={styles.secondaryButton}
            >
              {t("showRevoked")}
            </Link>
          )}
        </div>

        {failed && (
          <ErrorState
            title={t("loadFailed")}
            code={[403, 404, 409, 422].includes(failedStatus) ? String(failedStatus) : undefined}
            hint={tError("retryHint")}
            retryLabel={tError("retry")}
          />
        )}
        {!failed && keys.length === 0 && (
          <EmptyState
            title={t("empty")}
            actionHref="#issue-agent-key"
            actionLabel={t("emptyAction")}
          />
        )}

        {keys.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>{t("colName")}</th>
                  <th>{t("colPrefix")}</th>
                  <th>{t("colStatus")}</th>
                  <th>{t("colCreated")}</th>
                  <th>{t("colLastUsed")}</th>
                  <th>{t("colAction")}</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => {
                  const revoked = key.status === "revoked";
                  return (
                    <tr key={key.key_id}>
                      <td>{key.name}</td>
                      <td>
                        <span className={styles.metaLine}>{key.key_prefix}</span>
                      </td>
                      <td>
                        <span
                          className={`${styles.chip} ${
                            revoked ? "" : styles.chipActive
                          }`}
                        >
                          {key.status}
                        </span>
                      </td>
                      <td>{fmt(key.created_at)}</td>
                      <td>{fmt(key.last_used_at)}</td>
                      <td>
                        <RevokeKeyButton
                          keyId={key.key_id}
                          name={key.name}
                          revoked={revoked}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
