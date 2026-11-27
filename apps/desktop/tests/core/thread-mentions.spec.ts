import { expect, test } from "@playwright/test";
import { createNamedThread, launchDesktop, makeUserDataDir, makeWorkspace, selectSession } from "../helpers/electron-app";

const SUBMIT = "pi-gui:submit-composer";

/** Captures the prompt the renderer hands to the main process, then refuses the send. */
async function captureSubmits(harness: Awaited<ReturnType<typeof launchDesktop>>): Promise<void> {
  await harness.electronApp.evaluate(({ ipcMain }, channel) => {
    type Handler = (...args: unknown[]) => unknown;
    const handlers = (ipcMain as typeof ipcMain & { readonly _invokeHandlers?: Map<string, Handler> })
      ._invokeHandlers;
    if (!handlers?.has(channel)) throw new Error(`No handler for ${channel}`);
    const store = globalThis as typeof globalThis & { __PI_SUBMITS__?: unknown[] };
    store.__PI_SUBMITS__ = [];
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (...args: unknown[]) => {
      store.__PI_SUBMITS__?.push(args[1]);
      throw new Error("captured-submit");
    });
  }, SUBMIT);
}

async function capturedSubmits(
  harness: Awaited<ReturnType<typeof launchDesktop>>,
): Promise<readonly unknown[]> {
  return harness.electronApp.evaluate(() => {
    const store = globalThis as typeof globalThis & { __PI_SUBMITS__?: unknown[] };
    return store.__PI_SUBMITS__ ?? [];
  });
}

test("points a prompt at another thread, once", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("thread-mentions");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Alpha thread");
    await createNamedThread(window, "Beta review");
    const sessions = await window.evaluate(async () => {
      const state = await window.piApp.getState();
      const workspace = state.workspaces[0];
      return (workspace?.sessions ?? []).map((session) => ({ id: session.id, title: session.title }));
    });
    const beta = sessions.find((session) => session.title === "Beta review");
    expect(beta).toBeTruthy();

    await selectSession(window, "Alpha thread");
    await captureSubmits(harness);

    const composer = window.getByTestId("composer");
    await composer.click();
    await composer.fill("@beta");
    // Threads are offered beside files and extensions, named by their title.
    const threadsSection = window.locator(".mention-menu").getByText("Threads", { exact: true });
    await expect(threadsSection).toBeVisible();
    await window.locator(".mention-menu__item", { hasText: "Beta review" }).first().click();

    await expect(composer).toHaveValue(new RegExp(`@thread:${beta!.id}`));

    await composer.press("Enter");
    await expect
      .poll(async () => (await capturedSubmits(harness)).length, { timeout: 10_000 })
      .toBeGreaterThan(0);

    const prompt = JSON.stringify((await capturedSubmits(harness))[0]);
    expect(prompt).toContain(`@thread:${beta!.id}`);
    expect(prompt.split("pi-gui:threads:begin").length - 1).toBe(1);
    expect(prompt.split("pi-gui:threads:end").length - 1).toBe(1);
    expect(prompt).toContain("Beta review");
  } finally {
    await harness.close();
  }
});

test("a typed slash command offers no thread candidate", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("thread-mentions-slash");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Gamma thread");
    await createNamedThread(window, "Delta review");

    const composer = window.getByTestId("composer");
    await composer.click();
    await composer.fill("/compact @delta");
    await expect(window.locator(".mention-menu").getByText("Threads", { exact: true })).toBeHidden();
  } finally {
    await harness.close();
  }
});
