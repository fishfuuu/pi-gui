import { mkdtemp, readFile, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createMobileAccess, MobileAccessError, type MobileAccessDeps } from "../../electron/remote/mobile-access";
import type { MobileSnapshot } from "../../electron/remote/mobile-protocol";

const NOW = 1_800_000_000_000;
const serveOnly = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: {} });
const withFunnel = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: { "x.ts.net:443": true } });

const snapshot: MobileSnapshot = {
  generation: "g1",
  session: { title: "PR #32 fixes", workspaceName: "wealth-lab", status: "running" },
  rows: [{ id: "r1", position: 1, role: "user", text: "跑一下测试" }],
  truncated: false,
};

async function deps(over: Partial<MobileAccessDeps> = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "mobile-access-"));
  const sent: string[] = [];
  const base: MobileAccessDeps = {
    configDir,
    serveStatus: async () => serveOnly,
    selection: () => ({ workspaceId: "w1", sessionId: "s1" }),
    snapshot: () => snapshot,
    send: async ({ text }) => {
      sent.push(text);
      return { accepted: true, outcome: "queued" };
    },
    subscribe: () => () => undefined,
    writeFile: (path, data, mode) => writeFile(path, data, { mode }),
    appendFile: (path, line) => appendFile(path, line),
    removeFile: (path) => rm(path, { force: true }),
    now: () => NOW,
    ...over,
  };
  return { deps: base, configDir, sent };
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
});

test("opens with a short lived code, stores only the token hash and audits writes", async () => {
  const { deps: port, configDir, sent } = await deps();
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

    const sentResponse = await fetch(`${base}/api/session/s1/message`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: "把最后的 40 行贴给我", requestId: "req-1" }),
    });
    expect(sentResponse.status).toBe(200);
    expect(sent).toHaveLength(1);

    const audit = await readFile(join(configDir, "mobile-audit.log"), "utf8");
    expect(audit).toContain("message s1");
    expect(audit).not.toContain("40 行");
  } finally {
    await access.close();
  }
});

test("disabling stops the listener and revoking deletes the token", async () => {
  const { deps: port, configDir } = await deps();
  const access = createMobileAccess(port);
  const status = await access.enable();
  const base = `http://127.0.0.1:${status.port}`;

  await access.revoke();
  await expect(readFile(join(configDir, "mobile-token.sha256"), "utf8")).rejects.toThrow();

  await access.disable();
  expect(access.status().enabled).toBe(false);
  await expect(fetch(`${base}/api/bootstrap`)).rejects.toThrow();
});
