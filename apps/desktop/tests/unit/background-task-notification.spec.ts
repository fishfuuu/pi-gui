import { expect, test } from "@playwright/test";
import {
  BACKGROUND_TASK_NOTIFICATION_CUSTOM_TYPE,
  backgroundTaskNotificationLabel,
  isBackgroundTaskNotification,
  summarizeBackgroundTaskNotification,
} from "../../src/features/conversation/background-task-notification";

const completedPayload = `<background-task-notification>
  <task-id>b0d9c87af</task-id>
  <task-name>revalidate glm settings</task-name>
  <status>completed</status>
  <exit-code>0</exit-code>
  <output-file>.pi/tasks/session-1/b0d9c87af.output</output-file>
  <summary>Background task "revalidate glm settings" completed</summary>
  <guidance>Do not call bg_status to reconfirm.</guidance>
</background-task-notification>`;

const failedPayload = `<background-task-notification>
  <task-id>bbe1c8c78</task-id>
  <task-name>list extension dirs</task-name>
  <status>failed</status>
  <exit-code>1</exit-code>
  <error>Exited with code 1</error>
  <output-file>.pi/tasks/session-1/bbe1c8c78.output</output-file>
</background-task-notification>`;

test.describe("background task notifications", () => {
  test("collapses a completed task into one label", () => {
    const summary = summarizeBackgroundTaskNotification(completedPayload);

    expect(summary.tone).toBe("completed");
    expect(summary.taskId).toBe("b0d9c87af");
    expect(summary.status).toBe("completed");
    expect(summary.outputFile).toBe(".pi/tasks/session-1/b0d9c87af.output");
    expect(backgroundTaskNotificationLabel(summary)).toBe(
      "revalidate glm settings · completed (exit 0)",
    );
  });

  test("marks a failure and keeps the error text", () => {
    const summary = summarizeBackgroundTaskNotification(failedPayload);

    expect(summary.tone).toBe("failed");
    expect(summary.error).toBe("Exited with code 1");
    expect(backgroundTaskNotificationLabel(summary)).toBe("list extension dirs · failed (exit 1)");
  });

  test("falls back when the payload carries no tags", () => {
    const summary = summarizeBackgroundTaskNotification("plain text without payload tags");

    expect(summary.tone).toBe("other");
    expect(summary.taskName).toBeUndefined();
    expect(backgroundTaskNotificationLabel(summary)).toBe("background task · updated");
  });

  test("only claims its own custom type", () => {
    expect(isBackgroundTaskNotification(BACKGROUND_TASK_NOTIFICATION_CUSTOM_TYPE)).toBe(true);
    expect(isBackgroundTaskNotification("extension-card")).toBe(false);
    expect(isBackgroundTaskNotification(undefined)).toBe(false);
  });
});
