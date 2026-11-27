import type { TimelineTranscriptItem } from "../../../contracts/timeline-types";
import {
  isBackgroundTaskNotification,
  summarizeBackgroundTaskNotification,
} from "./background-task-notification";

export type BackgroundTaskPhase = "running" | "done" | "failed";

export interface BackgroundTaskState {
  readonly id: string;
  readonly name: string;
  readonly toolName: string;
  readonly phase: BackgroundTaskPhase;
  readonly startedAt: string;
  readonly outputPath?: string;
}

/** A launched task's receipt names it, its task id, and where its output lands. */
const LAUNCH_PATTERN = /Started background task (.+?) \(([0-9a-z]{4,})\)/i;
const OUTPUT_PATTERN = /Output: ([^\s]+)/;
const RUNNING_PATTERN = /Status: running/;

const BACKGROUND_TOOL_NAMES = new Set(["bg_run", "bg_delegate", "bg_run_pi_attested"]);
const BACKGROUND_TOOL_PREFIXES = ["fusion_"];

export function isBackgroundTool(name: string): boolean {
  return (
    BACKGROUND_TOOL_NAMES.has(name) || BACKGROUND_TOOL_PREFIXES.some((p) => name.startsWith(p))
  );
}

function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (output === undefined || output === null) return "";
  try {
    return JSON.stringify(output);
  } catch {
    return "";
  }
}

/**
 * What this thread has launched in the background and where each one stands.
 *
 * The launch receipt is the only place a task's identity appears: `bg_run` returns immediately, so
 * its tool call is already finished while the task keeps running. The terminal notification is the
 * only place the end appears. Both are read here, and the transcript itself is never changed.
 */
export function deriveBackgroundTasks(
  items: readonly TimelineTranscriptItem[],
): BackgroundTaskState[] {
  const byId = new Map<string, BackgroundTaskState>();

  for (const item of items) {
    if (item.kind === "tool" && isBackgroundTool(item.toolName)) {
      const text = outputText(item.output);
      const launch = LAUNCH_PATTERN.exec(text);
      if (!launch?.[1] || !launch[2] || !RUNNING_PATTERN.test(text)) continue;
      const id = launch[2];
      if (byId.has(id)) continue;
      byId.set(id, {
        id,
        name: launch[1].trim(),
        toolName: item.toolName,
        phase: "running",
        startedAt: item.createdAt,
        ...(OUTPUT_PATTERN.exec(text)?.[1] ? { outputPath: OUTPUT_PATTERN.exec(text)![1]! } : {}),
      });
      continue;
    }

    if (item.kind === "custom" && isBackgroundTaskNotification(item.customType)) {
      const summary = summarizeBackgroundTaskNotification(item.text);
      const existing = summary.taskId ? byId.get(summary.taskId) : undefined;
      if (!existing) continue;
      byId.set(existing.id, {
        ...existing,
        phase: summary.tone === "failed" ? "failed" : "done",
      });
    }
  }

  return [...byId.values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

export function runningBackgroundTasks(
  tasks: readonly BackgroundTaskState[],
): BackgroundTaskState[] {
  return tasks.filter((task) => task.phase === "running");
}
