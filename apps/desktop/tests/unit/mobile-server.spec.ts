import { expect, test } from "@playwright/test";
import { startMobileServer, type MobileAppPort } from "../../electron/remote/mobile-server";
import type { MobileSnapshot, SendOutcome } from "../../electron/remote/mobile-protocol";

const CODE = "A1B2C3D4";
const ISSUED = 1_800_000_000_000;

const snapshot: MobileSnapshot = {
  generation: "g1",
  session: { sessionId: "s1", title: "PR #32 fixes", workspaceName: "wealth-lab", status: "running" },
  rows: [{ id: "r1", position: 1, role: "user", text: "跑一下测试" }],
  truncated: false,
};

function fakeApp(over: Partial<MobileAppPort> = {}): { app: MobileAppPort; sent: string[]; audits: string[] } {
  const sent: string[] = [];
  const audits: string[] = [];
  let code: { code: string; issuedAt: number } | null = { code: CODE, issuedAt: ISSUED };
  let token = "t0ken";
  const app: MobileAppPort = {
    pairingCode: () => code,
    redeemPairing: (presented) => {
      if (!code || presented !== code.code) return null;
      code = null;
      return token;
    },
    tokenValid: (presented) => presented === token,
    bootstrap: () => ({ workspaceId: "w1", sessionId: "s1", generation: "g1" }),
    snapshot: () => snapshot,
    send: async ({ text }): Promise<SendOutcome> => {
      sent.push(text);
      return { accepted: true, outcome: "queued" };
    },
    subscribe: () => () => undefined,
    audit: (line) => audits.push(line),
    ...over,
  };
  return { app, sent, audits };
}

async function pair(base: string): Promise<string> {
  const paired = await fetch(`${base}/api/pair`, {
    method: "POST",
    body: JSON.stringify({ code: CODE }),
  });
  const body = (await paired.json()) as { token: string };
  return body.token;
}

async function open(app: MobileAppPort) {
  const server = await startMobileServer({ app, port: 0, now: () => ISSUED });
  const base = `http://127.0.0.1:${server.port}`;
  return { server, base };
}

test("refuses everything without the token, and has no other route at all", async () => {
  const { app } = fakeApp();
  const { server, base } = await open(app);
  try {
    const unpaired = await fetch(`${base}/api/bootstrap`);
    expect(unpaired.status).toBe(401);

    const settings = await fetch(`${base}/api/settings`, {
      headers: { authorization: "Bearer anything" },
    });
    expect(settings.status).toBe(404);

    const stop = await fetch(`${base}/api/session/s1/stop`, {
      method: "POST",
      headers: { authorization: "Bearer anything" },
    });
    expect(stop.status).toBe(404);
  } finally {
    await server.close();
  }
});

test("serves the page itself before any pairing, and nothing else publicly", async () => {
  const { app } = fakeApp();
  const { server, base } = await open(app);
  try {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("配对码");

    const other = await fetch(`${base}/secret.txt`);
    expect(other.status).toBe(404);
  } finally {
    await server.close();
  }
});

test("pairs once with the code, then serves a snapshot", async () => {
  const { app } = fakeApp();
  const { server, base } = await open(app);
  try {
    const wrong = await fetch(`${base}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code: "ZZZZZZZZ" }),
    });
    expect(wrong.status).toBe(401);

    const paired = await fetch(`${base}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code: CODE }),
    });
    expect(paired.status).toBe(200);
    const pairedBody = (await paired.json()) as { token: string };
    expect(pairedBody).toEqual({ token: "t0ken" });

    // The code is consumed: a second attempt with the same code fails.
    const again = await fetch(`${base}/api/pair`, {
      method: "POST",
      body: JSON.stringify({ code: CODE }),
    });
    expect(again.status).toBe(401);

    const token = pairedBody.token;
    const bootstrap = await fetch(`${base}/api/bootstrap`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await bootstrap.json()).toEqual({ workspaceId: "w1", sessionId: "s1", generation: "g1" });

    const stream = await fetch(`${base}/api/stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    const reader = stream.body?.getReader();
    const first = await reader?.read();
    const line = new TextDecoder().decode(first?.value).trim();
    expect(JSON.parse(line).type).toBe("snapshot");
    expect(JSON.parse(line).snapshot.rows).toHaveLength(1);
    await reader?.cancel();
  } finally {
    await server.close();
  }
});

test("sends once per request id and refuses extension commands", async () => {
  const { app, sent } = fakeApp();
  const { server, base } = await open(app);
  const headers = { authorization: `Bearer ${await pair(base)}` };
  try {
    const body = JSON.stringify({ text: "把最后 40 行贴给我", requestId: "req-1" });
    const first = await fetch(`${base}/api/session/s1/message`, { method: "POST", headers, body });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ outcome: "queued" });

    // A retry with the same id must not produce a second prompt.
    const retry = await fetch(`${base}/api/session/s1/message`, { method: "POST", headers, body });
    expect(retry.status).toBe(200);
    expect(sent).toHaveLength(1);

    const command = await fetch(`${base}/api/session/s1/message`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "/compact", requestId: "req-2" }),
    });
    expect(command.status).toBe(400);
    expect(await command.json()).toEqual({ error: "command-not-supported" });

    const stale = await fetch(`${base}/api/session/other/message`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "hi", requestId: "req-3" }),
    });
    expect(stale.status).toBe(409);
    expect(sent).toHaveLength(1);
  } finally {
    await server.close();
  }
});

test("revoking the token closes an open stream", async () => {
  let valid = true;
  const { app } = fakeApp({ tokenValid: () => valid });
  const { server, base } = await open(app);
  try {
    const token = await pair(base);
    const stream = await fetch(`${base}/api/stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    const reader = stream.body?.getReader();
    await reader?.read();

    valid = false;
    server.revoke();
    const closed = await reader?.read();
    expect(closed?.done).toBe(true);
  } finally {
    await server.close();
  }
});
