"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";

import {
  approveVideoTaskAction,
  createVideoTaskAction,
  listVideoTasksAction,
  rejectVideoTaskAction,
  syncVideoTaskAction,
} from "./actions";
import { EmptyState } from "@/components/empty-state";
import {
  VIDEO_ASPECT_RATIOS,
  VIDEO_MODES,
  VIDEO_SECONDS_MAX,
  VIDEO_SECONDS_MIN,
  VIDEO_SIZES,
  VIDEO_TASK_STATUS_KEYS,
} from "./video-studio-lib";
import styles from "../admin.module.css";

export function VideoTaskSection({ contentId }: { contentId: string }) {
  const t = useTranslations("admin.contentOps");
  const [pending, startTransition] = useTransition();
  const promptRef = useRef<HTMLInputElement>(null);
  const [tasks, setTasks] = useState<Awaited<ReturnType<typeof listVideoTasksAction>> | null>(null);
  const [taskMsg, setTaskMsg] = useState<string | null>(null);
  const [newMode, setNewMode] = useState<string>("text");
  const [newPrompt, setNewPrompt] = useState("");
  const [newSeconds, setNewSeconds] = useState(5);
  const [newSize, setNewSize] = useState("720P");
  const [newAspect, setNewAspect] = useState("16:9");
  const [confirmApproveId, setConfirmApproveId] = useState<string | null>(null);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    startTransition(async () => {
      const result = await listVideoTasksAction(contentId);
      if (!cancelled) setTasks(result);
    });
    return () => {
      cancelled = true;
    };
  }, [contentId, startTransition]);

  function reloadTasks() {
    startTransition(async () => {
      setTasks(await listVideoTasksAction(contentId));
    });
  }

  function taskFailureText(result: { status: string | number; detail?: string | null }) {
    const status = String(result.status);
    if (status === "403" || status === "missing_role") return t("actorMissingRole");
    if (status === "unconfigured") return t("actorUnconfigured");
    // 409 的 detail 是「为什么这次没花钱」的唯一答案（门控未开／当日上限已到／
    // 已有未终结任务／注册表未配 video 模型），必须原样回显，不吞成通用文案。
    if (status === "409" || status === "404") {
      return result.detail ? `${result.detail}` : t("taskOpFailed");
    }
    if (status === "422") return t("taskBadParams");
    return t("taskOpFailed");
  }

  function submitCreateTask() {
    setTaskMsg(null);
    startTransition(async () => {
      const result = await createVideoTaskAction(contentId, {
        mode: newMode,
        prompt: newPrompt,
        seconds: newSeconds,
        size: newSize,
        aspectRatio: newAspect,
      });
      if (result.ok) {
        setNewPrompt("");
        setTaskMsg(t("taskCreated"));
        reloadTasks();
      } else {
        setTaskMsg(taskFailureText(result));
      }
    });
  }

  function submitTaskAction(
    action: "approve" | "reject" | "sync",
    taskId: string,
    reason?: string,
  ) {
    setTaskMsg(null);
    setConfirmApproveId(null);
    startTransition(async () => {
      const call =
        action === "approve"
          ? approveVideoTaskAction(taskId)
          : action === "reject"
            ? rejectVideoTaskAction(taskId, reason ?? "")
            : syncVideoTaskAction(taskId);
      const result = await call;
      if (result.ok) {
        setTaskMsg(
          action === "approve" ? t("taskApproved") : action === "reject" ? t("taskRejectedMsg") : t("taskSynced"),
        );
        reloadTasks();
      } else {
        setTaskMsg(taskFailureText(result));
        reloadTasks();
      }
    });
  }

  return (
    <section>
      <h3 className={styles.sectionTitle}>{t("taskTitle")}</h3>
      <p className={styles.notice}>{t("taskIntro")}</p>
      {tasks === null ? (
        <p className={styles.notice}>{pending ? t("loading") : t("loadPending")}</p>
      ) : tasks.ok ? (
        tasks.tasks.length === 0 ? (
          <EmptyState
            title={t("taskEmpty")}
            hint={t("taskNoSpendHint")}
            action={
              <button
                type="button"
                className={styles.planChip}
                onClick={() => promptRef.current?.focus()}
              >
                {t("taskAdd")}
              </button>
            }
          />
        ) : (
          <ul className={styles.detailList}>
            {tasks.tasks.map((task) => (
              <li key={task.task_id}>
                <span className={styles.metaLine}>
                  {VIDEO_TASK_STATUS_KEYS.has(task.status)
                    ? t(`taskStatusName.${task.status}`)
                    : task.status}
                  {" · "}
                  {task.mode} / {task.seconds}s / {task.size} / {task.aspect_ratio}
                </span>
                <span className={styles.metaLine}>
                  {t("taskPromptLabel")}: {task.prompt}
                </span>
                <span className={styles.metaLine}>
                  {t("taskTrailLabel")}: {t("taskPollsLabel")}{task.polls}
                  {task.approved_by
                    ? ` · ${t("taskApprovedByLabel")}${task.approved_by}`
                    : ""}
                  {task.error ? ` · ${task.error}` : ""}
                </span>
                {task.url ? (
                  <span className={styles.metaLine}>
                    {t("taskUrlLabel")}: {task.url}
                  </span>
                ) : null}
                {task.status === "pending_approval" ? (
                  <span className={styles.metaLine}>
                    {confirmApproveId === task.task_id ? (
                      <>
                        <span className={styles.riskMedium}>
                          {t("taskCostWarn", {
                            seconds: task.seconds,
                            model: task.model_code,
                          })}
                        </span>
                        <button
                          type="button"
                          className={styles.planChip}
                          disabled={pending}
                          onClick={() => submitTaskAction("approve", task.task_id)}
                        >
                          {t("taskConfirmYes")}
                        </button>
                        <button
                          type="button"
                          className={styles.planChip}
                          onClick={() => setConfirmApproveId(null)}
                        >
                          {t("taskConfirmCancel")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={styles.planChip}
                          disabled={pending}
                          onClick={() => setConfirmApproveId(task.task_id)}
                        >
                          {t("taskApprove")}
                        </button>
                        <input
                          placeholder={t("taskRejectPlaceholder")}
                          onChange={(event) =>
                            setRejectReasons((prev) => ({
                              ...prev,
                              [task.task_id]: event.target.value,
                            }))
                          }
                        />
                        <button
                          type="button"
                          className={styles.planChip}
                          disabled={pending}
                          onClick={() =>
                            submitTaskAction(
                              "reject",
                              task.task_id,
                              rejectReasons[task.task_id] ?? "",
                            )
                          }
                        >
                          {t("taskReject")}
                        </button>
                      </>
                    )}
                  </span>
                ) : task.status === "submitted" ? (
                  <span className={styles.metaLine}>
                    <button
                      type="button"
                      className={styles.planChip}
                      disabled={pending}
                      onClick={() => submitTaskAction("sync", task.task_id)}
                    >
                      {t("taskSync")}
                    </button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : (
        <p className={styles.riskMedium}>
          {tasks.status === 403 ? t("actorMissingRole") : t("taskLoadFailed")}
        </p>
      )}
      <p className={styles.metaLine}>
        <select value={newMode} onChange={(event) => setNewMode(event.target.value)}>
          {VIDEO_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {mode}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={VIDEO_SECONDS_MIN}
          max={VIDEO_SECONDS_MAX}
          value={newSeconds}
          onChange={(event) => setNewSeconds(Number(event.target.value))}
        />
        <select value={newSize} onChange={(event) => setNewSize(event.target.value)}>
          {VIDEO_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
        <select value={newAspect} onChange={(event) => setNewAspect(event.target.value)}>
          {VIDEO_ASPECT_RATIOS.map((aspect) => (
            <option key={aspect} value={aspect}>
              {aspect}
            </option>
          ))}
        </select>
        <input
          ref={promptRef}
          value={newPrompt}
          placeholder={t("taskPromptPlaceholder")}
          onChange={(event) => setNewPrompt(event.target.value)}
        />
        <button
          type="button"
          className={styles.planChip}
          disabled={pending || !newPrompt.trim()}
          title={!pending && !newPrompt.trim() ? t("taskAddDisabled") : undefined}
          onClick={submitCreateTask}
        >
          {t("taskAdd")}
        </button>
      </p>
      <p className={styles.notice}>{t("taskNoSpendHint")}</p>
      {taskMsg ? <p className={styles.notice}>{taskMsg}</p> : null}
    </section>
  );
}
