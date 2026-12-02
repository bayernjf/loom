// Loom 统一空态（Q331 门面收口）：淡织纹 mark + 标题 + 可选提示。
// 颜色一律走设计 Token，无硬编码；用于替换各页列表空态的 `styles.notice` 灰卡片。
"use client";

import { Link } from "@/i18n/navigation";
import styles from "./empty-state.module.css";

export function EmptyState({
  title,
  hint,
  action,
  actionHref,
  actionLabel,
  className,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  /** 简单下一步用链接表达；复杂交互仍走 action。 */
  actionHref?: string;
  actionLabel?: string;
  className?: string;
}) {
  return (
    <div
      className={`${styles.root} ${className ?? ""}`}
      role="status"
      aria-live="polite"
      data-testid="empty-state"
    >
      <svg
        className={styles.mark}
        viewBox="0 0 32 32"
        width="36"
        height="36"
        aria-hidden="true"
        focusable="false"
      >
        <rect
          x="1.5"
          y="1.5"
          width="29"
          height="29"
          rx="7.5"
          fill="var(--color-brand-bg)"
        />
        <rect
          x="7.5"
          y="7.5"
          width="17"
          height="17"
          rx="2"
          fill="none"
          stroke="var(--color-brand-active)"
          strokeWidth="1.6"
        />
        <path
          d="M7.5 16h17M16 7.5v17"
          stroke="var(--color-brand-active)"
          strokeWidth="1.2"
          opacity="0.55"
        />
      </svg>
      <p className={styles.title}>{title}</p>
      {hint ? <p className={styles.hint}>{hint}</p> : null}
      {action ? (
        <div className={styles.action}>{action}</div>
      ) : actionHref && actionLabel ? (
        <div className={styles.action}>
          <Link className={styles.actionLink} href={actionHref}>
            {actionLabel}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
