import { getTranslations } from "next-intl/server";

import { LoomBrand } from "@/components/loom-brand";
import styles from "../admin/admin.module.css";

export const dynamic = "force-dynamic";

// 统一身份入口：只做一件事——把浏览器交给 model-hub 的授权端点。
// 三段跳转（login → hub authorize → 本产品 callback）里这一段必须在浏览器里发生，
// 所以这里是一个 <a> 而不是服务端 fetch；/api/* 由 next.config 的 rewrite 转发到
// backend，前端因此只有一个入口端口，回调地址与页面同源。
export default async function LoginPage() {
  const t = await getTranslations("auth");
  const tCommon = await getTranslations("common");

  return (
    <main
      className={`${styles.page} ${styles.loginPage}`}
      data-testid="hub-sso-login-page"
    >
      <header className={styles.loginHeader}>
        <LoomBrand name={tCommon("appName")} />
      </header>
      <section className={styles.section}>
        <h1 className={styles.title}>{t("title")}</h1>
        <p className={styles.intro}>{t("intro")}</p>
        {/* 这里必须是整页跳转：目标是一个出站的 302，不是 app 内页面。
            no-html-link-for-pages 把 /api/* 误判成 page，故按行禁用。 */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a
          className={styles.primaryButton}
          href="/api/auth/model-hub/login"
          style={{ display: "inline-block", marginTop: "var(--space-4)", textDecoration: "none" }}
        >
          {t("submit")}
        </a>
        <p className={styles.notice} style={{ marginTop: "var(--space-4)" }}>
          {t("hint")}
        </p>
      </section>
    </main>
  );
}
