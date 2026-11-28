import { expect, test } from "@playwright/test";
import { createNamedThread, launchDesktop, makeUserDataDir, makeWorkspace } from "../helpers/electron-app";

const SERVE_ONLY = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: {} });
const WITH_FUNNEL = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: { "x.ts.net:443": true } });

test("the phone surface opens, pairs, reads a snapshot and sends a message", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("phone-access");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { PI_APP_MOBILE_SERVE_STATUS: SERVE_ONLY },
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Phone target");

    const enabled = await window.evaluate(() => window.piApp.mobileAccess("enable"));
    expect(enabled.enabled).toBe(true);
    expect(enabled.code).toHaveLength(8);
    const base = `http://127.0.0.1:${enabled.port}`;

    // The page is public; every data route is not.
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("配对码");
    expect((await fetch(`${base}/api/bootstrap`)).status).toBe(401);

    const paired = await fetch(`${base}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code: enabled.code }),
    });
    const { token } = (await paired.json()) as { token: string };

    const bootstrap = await fetch(`${base}/api/bootstrap`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const target = (await bootstrap.json()) as { sessionId: string; generation: string };
    expect(target.sessionId).toBeTruthy();

    const stream = await fetch(`${base}/api/stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    const reader = stream.body?.getReader();
    const first = await reader?.read();
    const snapshot = JSON.parse(new TextDecoder().decode(first?.value).trim());
    expect(snapshot.type).toBe("snapshot");
    expect(snapshot.snapshot.session.title).toBe("Phone target");

    const sent = await fetch(`${base}/api/session/${target.sessionId}/message`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "从手机发来的消息", requestId: "req-core-1" }),
    });
    expect(sent.status).toBe(200);
    // The desktop shows the message it never typed.
    await expect(window.getByText("从手机发来的消息")).toBeVisible({ timeout: 15_000 });
    await reader?.cancel();

    const disabled = await window.evaluate(() => window.piApp.mobileAccess("disable"));
    expect(disabled.enabled).toBe(false);
    await expect(fetch(`${base}/api/bootstrap`)).rejects.toThrow();
  } finally {
    await harness.close();
  }
});

test("a funnel rule keeps the phone surface closed", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("phone-funnel");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { PI_APP_MOBILE_SERVE_STATUS: WITH_FUNNEL },
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Funnel blocked");
    const status = await window.evaluate(() =>
      window.piApp.mobileAccess("enable").catch((error: unknown) => ({ failed: String(error) })),
    );
    expect(status).toMatchObject({ failed: expect.stringContaining("funnel-enabled") });
  } finally {
    await harness.close();
  }
});

async function openPhone(window: Awaited<ReturnType<typeof launchDesktop>>["firstWindow"] extends never ? never : any) {
  const enabled = await window.evaluate(() => window.piApp.mobileAccess("enable"));
  const base = `http://127.0.0.1:${enabled.port}`;
  const paired = await fetch(`${base}/api/pair`, {
    method: "POST",
    body: JSON.stringify({ code: enabled.code }),
  });
  const { token } = (await paired.json()) as { token: string };
  const target = (await (
    await fetch(`${base}/api/bootstrap`, { headers: { authorization: `Bearer ${token}` } })
  ).json()) as { sessionId: string };
  const send = (text: string, requestId: string) =>
    fetch(`${base}/api/session/${target.sessionId}/message`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text, requestId }),
    });
  return { base, send };
}

test("three retries of one request id commit once and leave the draft alone", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("phone-retry");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { PI_APP_MOBILE_SERVE_STATUS: SERVE_ONLY },
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Phone retry");
    const { send } = await openPhone(window);

    // The desktop is mid-composition; nothing the phone does may consume what it typed.
    const composer = window.getByTestId("composer");
    await composer.click();
    await composer.fill("桌面正在写的草稿");

    const responses = await Promise.all([
      send("重试消息", "retry-1"),
      send("重试消息", "retry-1"),
      send("重试消息", "retry-1"),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    await expect(window.getByText("重试消息")).toHaveCount(1, { timeout: 20_000 });
    await expect(composer).toHaveValue("桌面正在写的草稿");
  } finally {
    await harness.close();
  }
});

test("a phone message joins a thread the desktop is already using", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("phone-shared");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { PI_APP_MOBILE_SERVE_STATUS: SERVE_ONLY },
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Phone shared");
    const { send } = await openPhone(window);

    // The desktop starts the turn; the phone adds to the same thread while it is under way.
    const desktopState = await window.evaluate(() =>
      window.piApp.submitComposer("桌面的消息").then(
        (state) => ({ ok: true, workspaces: state.workspaces.length }),
        (error: unknown) => ({ ok: false, error: String(error) }),
      ),
    );
    expect(desktopState).toMatchObject({ ok: true });
    await expect(window.getByText("桌面的消息")).toBeVisible({ timeout: 30_000 });

    const phoneState = await send("手机补一句", "shared-1");
    expect(phoneState.status).toBe(200);
    await expect(window.getByText("手机补一句")).toBeVisible({ timeout: 30_000 });
  } finally {
    await harness.close();
  }
});
