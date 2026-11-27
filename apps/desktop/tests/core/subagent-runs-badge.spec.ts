import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createNamedThread, launchDesktop, makeUserDataDir, makeWorkspace } from "../helpers/electron-app";

const TASK = "d5c53942ebd62ac453c35ebd6d028faf8";

/**
 * The badge is the only surface that says a delegate is still going, so it must survive the case the
 * reader cares about: a child that outlives its parent's turn, when nothing else is running.
 */
test("lists a delegate run that outlived its parent turn", async () => {
  test.setTimeout(30_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("subagent-runs");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Subagent badge");
    const selected = await window.evaluate(async () => {
      const state = await window.piApp.getState();
      return { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId };
    });
    expect(selected.sessionId).toBeTruthy();

    // A delegate record exactly as the background-task plugin writes it.
    const runDir = join(workspacePath, ".pi", "tasks", `${selected.sessionId}-47386`);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, `${TASK}.json`),
      JSON.stringify({
        id: TASK,
        name: "plan review",
        status: "running",
        isAgent: true,
        startTime: Date.now() - 5_000,
        delegate: {
          taskId: TASK,
          childSessionId: "delegate-97c059e6766e52ad63047e2c5a0b3495",
          route: { qualifiedId: "magpie/codex/gpt-6.2-sol" },
        },
      }),
    );

    // The delegate's own transcript, so the row can be opened and read.
    const childDir = join(workspacePath, ".pi", "delegate", `${selected.sessionId}-47386`, TASK, "child-session");
    await mkdir(childDir, { recursive: true });
    await writeFile(
      join(childDir, "2026-11-27T07-22-47-866Z_delegate-97c059e6766e52ad63047e2c5a0b3495.jsonl"),
      JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "评审结论：先修 Decimal 取整。" }],
        },
      }) + "\n",
    );

    // A shell run is background work too, and the count must include it.
    await writeFile(
      join(runDir, "ff00aa11bb22.json"),
      JSON.stringify({
        id: "ff00aa11bb22",
        name: "backend suite",
        status: "running",
        isAgent: false,
        startTime: Date.now() - 30_000,
        command: "pytest -q",
        outputPath: `.pi/tasks/run/ff00aa11bb22.output`,
      }),
    );

    // A finished delegate must not linger in a list that claims to show what is running.
    await writeFile(
      join(runDir, "aa11bb22cc33.json"),
      JSON.stringify({
        id: "aa11bb22cc33",
        name: "settled review",
        status: "completed",
        isAgent: true,
        startTime: Date.now() - 600_000,
        endTime: Date.now() - 500_000,
        delegate: {
          taskId: "aa11bb22cc33",
          childSessionId: "delegate-settled",
          route: { qualifiedId: "magpie/codex/gpt-6.2-sol" },
        },
      }),
    );

    await window.reload();
    const badge = window.getByTestId("running-tasks-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText("2");

    await badge.click();
    const list = window.getByTestId("running-tasks-list");
    await expect(list).toContainText("Delegates");
    await expect(list).toContainText("plan review");
    await expect(list).toContainText("magpie/codex/gpt-6.2-sol");
    await expect(list).toContainText("backend suite");
    await expect(list).not.toContainText("settled review");

    // Opening a delegate shows what it actually wrote, as plain text.
    await window.getByRole("button", { name: /plan review/ }).first().click();
    const detail = window.getByTestId("subagent-transcript");
    await expect(detail).toContainText("评审结论：先修 Decimal 取整。");
    await window.getByRole("button", { name: "关闭转录" }).click();
    await expect(detail).toBeHidden();

    await badge.click();
    await expect(list).toBeHidden();
  } finally {
    await harness.close();
  }
});
