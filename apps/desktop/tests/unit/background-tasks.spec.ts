import { expect, test } from "@playwright/test";
import type { TimelineTranscriptItem } from "../../contracts/timeline-types";
import {
  deriveBackgroundTasks,
  runningBackgroundTasks,
} from "../../src/features/conversation/background-tasks";

const launch = (id: string, taskId: string, at: string): TimelineTranscriptItem => ({
  kind: "tool",
  id,
  callId: id,
  toolName: "bg_run",
  status: "success",
  label: `Background Run: ${taskId}`,
  createdAt: at,
  input: { name: taskId },
  output: `Started background task ${taskId} (${taskId}a1)\nStatus: running\nPID: 42\nOutput: .pi/tasks/s-1/${taskId}a1.output\nTerminal notification: enabled.`,
});

const notice = (id: string, taskId: string, status: string): TimelineTranscriptItem => ({
  kind: "custom",
  id,
  customType: "background-task-notification",
  text: `<background-task-notification>\n  <task-id>${taskId}a1</task-id>\n  <task-name>${taskId}</task-name>\n  <status>${status}</status>\n</background-task-notification>`,
  createdAt: "2026-11-26T00:01:00Z",
});

const otherTool: TimelineTranscriptItem = {
  kind: "tool",
  id: "t-other",
  callId: "t-other",
  toolName: "bash",
  status: "success",
  label: "ls",
  createdAt: "2026-11-26T00:00:00Z",
  output: "Started background task not-a-task (deadbeef)",
};

test.describe("background task state", () => {
  test("reads a launch receipt as a running task", () => {
    const tasks = deriveBackgroundTasks([launch("t1", "build", "2026-11-26T00:00:10Z"), otherTool]);

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: "builda1",
      name: "build",
      toolName: "bg_run",
      phase: "running",
      outputPath: ".pi/tasks/s-1/builda1.output",
    });
    expect(runningBackgroundTasks(tasks)).toHaveLength(1);
  });

  test("a terminal notice ends the task and keeps its path", () => {
    const tasks = deriveBackgroundTasks([
      launch("t1", "build", "2026-11-26T00:00:10Z"),
      notice("n1", "build", "completed"),
    ]);

    expect(tasks[0]?.phase).toBe("done");
    expect(tasks[0]?.outputPath).toBe(".pi/tasks/s-1/builda1.output");
    expect(runningBackgroundTasks(tasks)).toHaveLength(0);
  });

  test("a failed notice marks the task failed", () => {
    const tasks = deriveBackgroundTasks([
      launch("t1", "tests", "2026-11-26T00:00:10Z"),
      notice("n1", "tests", "failed"),
    ]);

    expect(tasks[0]?.phase).toBe("failed");
  });

  test("ignores receipts from other tools and notices without a launch", () => {
    const tasks = deriveBackgroundTasks([otherTool, notice("n1", "orphan", "completed")]);

    expect(tasks).toEqual([]);
  });
});
