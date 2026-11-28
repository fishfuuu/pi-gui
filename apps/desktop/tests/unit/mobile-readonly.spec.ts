import { expect, test } from "@playwright/test";
import { startMobileServer, type MobileAppPort } from "../../electron/remote/mobile-server";
import type { MobileSnapshot } from "../../electron/remote/mobile-protocol";

const CODE = "ABCD2345";
const TOKEN = "t".repeat(64);

function fakeApp() {
  let selection: { workspaceId: string; sessionId: string } | null = {
    workspaceId: "w1",
    sessionId: "s1",
  };
  const audits: string[] = [];
  const snapshot = (target: { sessionId: string }): MobileSnapshot => ({
    generation: "g1",
    session: {
      sessionId: target.sessionId,
      title: `title ${target.sessionId}`,
      workspaceName: "wealth-lab",
      status: "running",
    },
    rows: [{ id: "r1", position: 1, role: "assistant", text: `body of ${target.sessionId}` }],
    truncated: false,
  });
  const app: MobileAppPort = {
    pairingCode: () => ({ code: CODE, issuedAt: 0 }),
    redeemPairing: (code) => (code === CODE ? TOKEN : null),
    tokenValid: (candidate) => candidate === TOKEN,
    bootstrap: () =>
      selection ? { ...selection, generation: "g1" } : null,
    snapshot: (target) => (selection?.sessionId === target.sessionId ? snapshot(target) : null),
    subscribe: () => () => undefined,
    audit: (line) => audits.push(line),
  };
  return {
    app,
    audits,
    select: (next: typeof selection) => {
      selection = next;
    },
  };
}

async function open(app: MobileAppPort) {
  const server = await startMobileServer({ app, port: 0, now: () => 1_000 });
  const base = `http://127.0.0.1:${server.port}`;
  const paired = await fetch(`${base}/api/pair`, { method: "POST", body: JSON.stringify({ code: CODE }) });
  const { token } = (await paired.json()) as { token: string };
  return { server, base, token };
}

test("no route can change a thread, a setting or a run", async () => {
  const { app } = fakeApp();
  const { server, base, token } = await open(app);
  try {
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    // Sending exists now; everything that would change a setting, a run or a file still does not.
    for (const path of ["/api/stop", "/api/settings", "/api/terminal", "/api/session/s1/delete"]) {
      const response = await fetch(`${base}${path}`, { method: "POST", headers: auth, body: "{}" });
      expect(response.status, path).toBe(404);
    }
  } finally {
    await server.close();
  }
});

test("a stream ends when the owner switches threads, and never carries the new one", async () => {
  const fake = fakeApp();
  const { server, base, token } = await open(fake.app);
  try {
    const stream = await fetch(`${base}/api/stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    const reader = stream.body?.getReader();
    const decoder = new TextDecoder();
    let received = "";
    const first = await reader?.read();
    received += decoder.decode(first?.value);
    expect(received).toContain("body of s1");

    // The owner moves to another thread: the same stream must end rather than follow them.
    fake.select({ workspaceId: "w1", sessionId: "s2" });
    server.refresh();

    for (let index = 0; index < 5; index += 1) {
      const read = await reader?.read();
      if (read?.done) break;
      received += decoder.decode(read?.value);
      if (received.includes('"end"')) break;
    }
    expect(received).toContain('"reason":"reconnect"');
    expect(received).not.toContain("body of s2");
    await reader?.cancel();
  } finally {
    await server.close();
  }
});

test("closing the listener stops every stream and its timer", async () => {
  const fake = fakeApp();
  const { server, base, token } = await open(fake.app);
  const stream = await fetch(`${base}/api/stream`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const reader = stream.body?.getReader();
  await reader?.read();
  await server.close();
  // The body ends because the listener stopped, not because the test cancelled it.
  const next = await reader?.read();
  expect(next?.done).toBe(true);
});
