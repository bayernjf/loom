import { getTranslations } from "next-intl/server";

import { getHubIdentity } from "@/lib/hub-identity";
import { Sidebar } from "./sidebar";
import styles from "./shell.module.css";

export default async function ShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = await getTranslations("common");
  const identity = await getHubIdentity();

  return (
    <div className={styles.frame}>
      <Sidebar />
      <div className={styles.main}>
        <header className={styles.topbar}>
          <span>{t("appName")}</span>
          {identity !== null && (
            <span className={styles.identity} data-testid="hub-identity">
              {identity.user.email}
            </span>
          )}
        </header>
        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}
