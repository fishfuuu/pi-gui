import { mkdtemp, readFile, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createMobileAccess, MobileAccessError, type MobileAccessDeps } from "../../electron/remote/mobile-access";

const NOW = 1_800_000_000_000;
const serveOnly = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: {} });
const withFunnel = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: { "x.ts.net:443": true } });

const facts = {
  session: { sessionId: "s1", title: "PR #32 fixes", workspaceName: "wealth-lab", status: "running" },
  rows: [{ id: "r1", position: 1, role: "user" as const, text: "跑一下测试" }],
};

async function deps(over: Partial<MobileAccessDeps> = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "mobile-access-"));

  let current: { workspaceId: string; sessionId: string } | null = { workspaceId: "w1", sessionId: "s1" };
  let onClosed: (() => void) | null = null;

  const base: MobileAccessDeps = {
    configDir,
    serveStatus: async () => serveOnly,
    claimWindow: () => ({
      selection: () => current,
      onClosed: (listener) => {
        onClosed = listener;
        return () => {
          onClosed = null;
        };
      },
    }),
    threads: () => [
      { workspaceId: "w1", sessionId: "s1", title: "A", workspaceName: "wealth-lab", status: "idle", updatedAt: "" },
      { workspaceId: "w1", sessionId: "s2", title: "B", workspaceName: "wealth-lab", status: "idle", updatedAt: "" },
    ],
    createThread: async () => ({ workspaceId: "w1", sessionId: "s3" }),
    snapshot: () => facts,
    subscribe: () => () => undefined,
    writeFile: (path, data, mode) => writeFile(path, data, { mode }),
    appendFile: (path, line) => appendFile(path, line),
    removeFile: (path) => rm(path, { force: true }),
    now: () => NOW,
    ...over,
  };
  return {
    deps: base,
    configDir,
    select: (next: { workspaceId: string; sessionId: string } | null) => {
      current = next;
    },
    closeWindow: () => onClosed?.(),
  };
}

test("refuses to open when a funnel rule exists, and when serve cannot be read", async () => {
  const funnel = await deps({ serveStatus: async () => withFunnel });
  await expect(createMobileAccess(funnel.deps).enable()).rejects.toBeInstanceOf(MobileAccessError);

  const missing = await deps({
    serveStatus: async () => {
      throw new Error("tailscale not found");
    },
  });
  await expect(createMobileAccess(missing.deps).enable()).rejects.toMatchObject({
    code: "serve-unavailable",
  });

  const nothingSelected = await deps();
  nothingSelected.select(null);
  await expect(createMobileAccess(nothingSelected.deps).enable()).rejects.toMatchObject({
    code: "no-selection",
  });
});

test("opens with a short lived code, stores only the token hash and audits writes", async () => {
  const { deps: port, configDir } = await deps();
  const access = createMobileAccess(port);
  const status = await access.enable();
  try {
    expect(status.enabled).toBe(true);
    expect(status.code).toHaveLength(8);
    expect(status.expiresAt).toBe(new Date(NOW + 5 * 60_000).toISOString());

    const base = `http://127.0.0.1:${status.port}`;
    const paired = await fetch(`${base}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code: status.code }),
    });
    const { token } = (await paired.json()) as { token: string };
    expect(token).toHaveLength(64);

    // The stored file is a hash, never the credential itself.
    const stored = await readFile(join(configDir, "mobile-token.sha256"), "utf8");
    expect(stored).not.toBe(token);
    expect(stored).toMatch(/^[0-9a-f]{64}$/);

    expect((await fetch(`${base}/api/bootstrap`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);

    const audit = await readFile(join(configDir, "mobile-audit.log"), "utf8");
    expect(audit).toContain("pair accepted");
  } finally {
    await access.close();
  }
});

test("revoking kills the credential immediately, not only the file", async () => {
  const { deps: port, configDir } = await deps();
  const access = createMobileAccess(port);
  const status = await access.enable();
  const base = `http://127.0.0.1:${status.port}`;
  const paired = await fetch(`${base}/api/pair`, {
    method: "POST",
    body: JSON.stringify({ code: status.code }),
  });
  const { token } = (await paired.json()) as { token: string };
  const auth = { authorization: `Bearer ${token}` };

  // Before: the credential works.
  expect((await fetch(`${base}/api/bootstrap`, { headers: auth })).status).toBe(200);

  await access.revoke();
  await expect(readFile(join(configDir, "mobile-token.sha256"), "utf8")).rejects.toThrow();

  // After: the same token is worthless, even though the listener is still open.
  expect((await fetch(`${base}/api/bootstrap`, { headers: auth })).status).toBe(401);
  await access.close();
});

test("two enables at once produce one listener, and closing the window ends access", async () => {
  const { deps: port, closeWindow } = await deps();
  const access = createMobileAccess(port);
  const [first, second] = await Promise.all([access.enable(), access.enable()]);
  expect(first.port).toBe(second.port);
  expect(access.status().enabled).toBe(true);

  closeWindow();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(access.status().enabled).toBe(false);
  await expect(fetch(`http://127.0.0.1:${first.port}/api/bootstrap`)).rejects.toThrow();
});

test("a window that only raced the enable never receives the code", async () => {
  const { deps: port } = await deps();
  const access = createMobileAccess(port);
  const firstWindow = { id: "A" };
  const otherWindow = { id: "B" };

  const [mine, theirs] = await Promise.all([
    access.enable(firstWindow),
    access.enable(otherWindow),
  ]);
  try {
    // The shared attempt says "opening finished"; each caller is answered for itself.
    expect(mine.code).toHaveLength(8);
    expect(theirs.enabled).toBe(true);
    expect(theirs.code).toBeUndefined();
    expect(access.status(otherWindow).code).toBeUndefined();
    expect(access.status(firstWindow).code).toBe(mine.code);
  } finally {
    await access.close();
  }
});


test("the phone moves through threads without moving the window", async () => {
  const { deps: port } = await deps();
  const access = createMobileAccess(port);
  const status = await access.enable();
  const base = `http://127.0.0.1:${status.port}`;
  const paired = await fetch(`${base}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: status.code }),
  });
  const token = ((await paired.json()) as { token: string }).token;
  const auth = { authorization: `Bearer ${token}` };

  const read = async () => ((await (await fetch(`${base}/api/bootstrap`, { headers: auth })).json()) as { sessionId: string }).sessionId;
  const listed = (await (await fetch(`${base}/api/threads`, { headers: auth })).json()) as {
    threads: { sessionId: string }[];
  };

  // It starts where the window is, then follows only its own requests.
  expect(await read()).toBe("s1");
  expect(listed.threads.map((thread) => thread.sessionId)).toEqual(["s1", "s2"]);

  const opened = await fetch(`${base}/api/target`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "s2" }),
  });
  expect(opened.status).toBe(200);
  expect(await read()).toBe("s2");

  // A thread the phone cannot see is refused, and the target stays where it was.
  const rejected = await fetch(`${base}/api/target`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ sessionId: "nope" }),
  });
  expect(rejected.status).toBe(404);
  expect(await read()).toBe("s2");

  const created = await fetch(`${base}/api/threads`, { method: "POST", headers: auth });
  expect(((await created.json()) as { sessionId: string }).sessionId).toBe("s3");
  expect(await read()).toBe("s3");

  await access.close();
});


test("a phone screenshot goes to the driver, and bad ones are refused", async () => {
  const seen: { mimeType: string; bytes: number; text: string }[] = [];
  const { deps: port } = await deps({
    sendImage: async (input) => {
      seen.push({ mimeType: input.mimeType, bytes: input.data.length, text: input.text });
      return { accepted: true, outcome: "accepted" };
    },
  });
  const access = createMobileAccess(port);
  const status = await access.enable();
  const base = `http://127.0.0.1:${status.port}`;
  const paired = await fetch(`${base}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: status.code }),
  });
  const token = ((await paired.json()) as { token: string }).token;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  const ok = await fetch(`${base}/api/session/s1/image`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data: "aGVsbG8=", mimeType: "image/png", name: "shot.png", text: "看这个" }),
  });
  expect(ok.status).toBe(200);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.mimeType).toBe("image/png");
  expect(seen[0]?.text).toBe("看这个");

  const wrongType = await fetch(`${base}/api/session/s1/image`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data: "aGVsbG8=", mimeType: "application/pdf" }),
  });
  expect(wrongType.status).toBe(415);

  const tooBig = await fetch(`${base}/api/session/s1/image`, {
    method: "POST",
    headers,
    // 14 Mi characters decode to ~10.5 MB, just past the limit.
    body: JSON.stringify({ data: "A".repeat(14 * 1024 * 1024), mimeType: "image/png" }),
  });
  expect(tooBig.status).toBe(413);
  expect(seen).toHaveLength(1);

  await access.close();
});
