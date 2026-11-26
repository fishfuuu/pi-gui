/**
 * Background-task notifications arrive as an extension custom message whose text is the
 * `<background-task-notification>` payload. Rendering that payload as markdown makes every
 * finished shell task a full conversation block, so the timeline collapses it into one row
 * and keeps the raw payload behind a disclosure.
 */
export const BACKGROUND_TASK_NOTIFICATION_CUSTOM_TYPE = "background-task-notification";

export type BackgroundTaskNotificationTone = "completed" | "failed" | "other";

export interface BackgroundTaskNotificationSummary {
  readonly taskId?: string;
  readonly taskName?: string;
  readonly status?: string;
  readonly exitCode?: string;
  readonly error?: string;
  readonly outputFile?: string;
  readonly tone: BackgroundTaskNotificationTone;
}

function pickTag(text: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  const value = match?.[1]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

export function isBackgroundTaskNotification(customType: string | undefined): boolean {
  return customType === BACKGROUND_TASK_NOTIFICATION_CUSTOM_TYPE;
}

export function summarizeBackgroundTaskNotification(
  text: string,
): BackgroundTaskNotificationSummary {
  const status = pickTag(text, "status");
  const tone: BackgroundTaskNotificationTone =
    status === "completed"
      ? "completed"
      : status === "failed" || status === "killed"
        ? "failed"
        : "other";
  return {
    taskId: pickTag(text, "task-id"),
    taskName: pickTag(text, "task-name"),
    status,
    exitCode: pickTag(text, "exit-code"),
    error: pickTag(text, "error"),
    outputFile: pickTag(text, "output-file"),
    tone,
  };
}

/** The one-line label: task name plus its terminal state, e.g. `verify suite · failed (exit 1)`. */
export function backgroundTaskNotificationLabel(
  summary: BackgroundTaskNotificationSummary,
): string {
  const name = summary.taskName ?? summary.taskId ?? "background task";
  const state = summary.status ?? "updated";
  const exit = summary.exitCode === undefined ? "" : ` (exit ${summary.exitCode})`;
  return `${name} \u00b7 ${state}${exit}`;
}
