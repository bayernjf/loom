"use client";

import { useEffect, useState } from "react";

import { Link, usePathname } from "@/i18n/navigation";
import { useTranslations } from "next-intl";

import { LoomBrand } from "@/components/loom-brand";
import { NAV_ITEMS } from "../nav";
import styles from "./shell.module.css";

export function Sidebar() {
  const t = useTranslations();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // 路由变化后收起移动抽屉，避免导航后遮罩仍盖住内容。
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <>
      <button
        type="button"
        className={styles.mobileToggle}
        aria-expanded={open}
        aria-controls="loom-sidebar"
        aria-label={t("shell.primaryNav")}
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true">☰</span>
      </button>
      {open && (
        <button
          type="button"
          className={styles.scrim}
          aria-label={t("shell.closeNav")}
          onClick={() => setOpen(false)}
        />
      )}
      <nav
        id="loom-sidebar"
        className={`${styles.sidebar} ${open ? styles.sidebarOpen : ""}`}
        aria-label={t("shell.primaryNav")}
      >
        <button
          type="button"
          className={styles.mobileClose}
          aria-label={t("shell.closeNav")}
          onClick={() => setOpen(false)}
        >
          ×
        </button>
        <LoomBrand
          name={t("common.appName")}
          tagline={t("common.appTagline")}
          className={styles.brand}
        />
        {NAV_ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={active ? styles.navItemActive : styles.navItem}
          >
            <span>{t(item.labelKey)}</span>
            {item.phase === "v2" && (
              <span className={styles.v2Badge}>{t("shell.v2Badge")}</span>
            )}
          </Link>
        );
        })}
      </nav>
    </>
  );
}
