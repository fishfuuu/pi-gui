import { expect, test } from "@playwright/test";
import { createNamedThread, launchDesktop, makeUserDataDir, makeWorkspace } from "../helpers/electron-app";

const SERVE_ONLY = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: {} });
const WITH_FUNNEL = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: { "x.ts.net:443": true } });

test("the phone surface opens, pairs, reads the thread and ends when the owner switches", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("phone-read");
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
    expect((await fetch(`${base}/`)).status).toBe(200);
    expect((await fetch(`${base}/api/bootstrap`)).status).toBe(401);

    const paired = await fetch(`${base}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code: enabled.code }),
    });
    const { token } = (await paired.json()) as { token: string };
    const auth = { authorization: `Bearer ${token}` };

    const target = (await (await fetch(`${base}/api/bootstrap`, { headers: auth })).json()) as {
      sessionId: string;
    };
    expect(target.sessionId).toBeTruthy();

    // Read-only: there is no route that could change anything.
    for (const path of ["/api/stop", "/api/settings", "/api/terminal"]) {
      const response = await fetch(`${base}${path}`, { method: "POST", headers: auth, body: "{}" });
      expect(response.status, path).toBe(404);
    }

    const stream = await fetch(`${base}/api/stream`, { method: "POST", headers: auth });
    const reader = stream.body?.getReader();
    const first = JSON.parse(new TextDecoder().decode((await reader?.read())?.value).trim());
    expect(first.type).toBe("snapshot");
    expect(first.snapshot.session.title).toBe("Phone target");

    // Switching threads must end this stream, not feed it another thread's content.
    await createNamedThread(window, "Another thread");
    let tail = "";
    for (let index = 0; index < 6; index += 1) {
      const read = await reader?.read();
      if (!read || read.done) break;
      tail += new TextDecoder().decode(read.value);
      if (tail.includes('"end"')) break;
    }
    expect(tail).toContain("reconnect");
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



test("a phone send lands once and reaches the desktop", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("phone-send");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { PI_APP_MOBILE_SERVE_STATUS: SERVE_ONLY },
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Phone send");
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

    // One attempt, retried with the same id: the thread must hold one copy, not two.
    const responses = await Promise.all([send("手机发来的消息", "dup-1"), send("手机发来的消息", "dup-1")]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    await expect(window.getByText("手机发来的消息").first()).toBeVisible({ timeout: 25_000 });
    const seen = await window.getByText("手机发来的消息").count();
    console.log("PHONE_SEND_ROWS=" + seen);
    expect(seen).toBe(1);

    // A different body under the same id is a conflict, not a silent replay.
    expect((await send("换了一句话", "dup-1")).status).toBe(409);

    // Slash commands never reach the extension layer.
    const slash = await send("/compact", "slash-1");
    expect(slash.status).toBe(400);
    expect(await slash.json()).toMatchObject({ error: "command-not-supported" });
  } finally {
    await harness.close();
  }
});
