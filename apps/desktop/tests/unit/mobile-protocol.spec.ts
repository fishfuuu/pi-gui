import { expect, test } from "@playwright/test";
import {
  appendToRing,
  auditLine,
  authorize,
  matchRoute,
  pairingCodeValid,
  projectState,
  sliceTranscript,
  type MobileEntry,
} from "../../electron/remote/mobile-protocol";

const TOKEN = "a".repeat(64);

test.describe("pairing and auth", () => {
  test("a code expires and a wrong code never pairs", () => {
    const issued = 1_800_000_000_000;
    expect(pairingCodeValid("123456", "123456", issued + 60_000, issued)).toBe(true);
    expect(pairingCodeValid("123456", "123456", issued + 11 * 60_000, issued)).toBe(false);
    expect(pairingCodeValid("000000", "123456", issued + 60_000, issued)).toBe(false);
    expect(pairingCodeValid(undefined, "123456", issued + 60_000, issued)).toBe(false);
  });

  test("only the exact bearer token authorizes", () => {
    expect(authorize(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(authorize(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(authorize("Bearer wrong", TOKEN)).toBe(false);
    expect(authorize(undefined, TOKEN)).toBe(false);
    expect(authorize(TOKEN, TOKEN)).toBe(false);
    expect(authorize("Bearer ", TOKEN)).toBe(false);
  });
});

test.describe("route whitelist", () => {
  test("lists exactly the routes the phone may use", () => {
    expect(matchRoute("POST", "/api/pair")?.name).toBe("pair");
    expect(matchRoute("GET", "/api/state")?.name).toBe("state");
    expect(matchRoute("GET", "/api/tasks")?.name).toBe("tasks");
    expect(matchRoute("GET", "/api/session/abc/transcript")?.params.sessionId).toBe("abc");
    expect(matchRoute("POST", "/api/session/abc/message")?.name).toBe("message");
    expect(matchRoute("POST", "/api/session/abc/stop")?.name).toBe("stop");
  });

  test("everything else is absent, not merely hidden", () => {
    for (const [method, path] of [
      ["GET", "/api/settings"],
      ["POST", "/api/session/abc/terminal"],
      ["GET", "/api/workspace/files"],
      ["POST", "/api/session/abc/attachments"],
      ["GET", "/api/review/diff"],
      ["DELETE", "/api/state"],
      ["GET", "/api/session/abc/message"],
      ["POST", "/api/session/abc/transcript"],
      ["GET", "/api/session/abc/terminal"],
    ] as const) {
      expect(matchRoute(method, path)).toBeNull();
    }
  });
});

test.describe("transcript cursor", () => {
  // Sequence numbers, not array positions: the ring drops old rows, and a cursor stays meaningful.
  const entries: MobileEntry[] = Array.from({ length: 10 }, (_, index) => ({
    seq: 100 + index,
    id: `e${index}`,
    text: `t${index}`,
  }));
  const ring = appendToRing([], entries, 4); // retains seq 106..109

  test("the ring keeps only its newest entries", () => {
    expect(ring.map((entry) => entry.seq)).toEqual([106, 107, 108, 109]);
    const grown = appendToRing(ring, [{ seq: 110, id: "e10", text: "t10" }], 4);
    expect(grown.map((entry) => entry.seq)).toEqual([107, 108, 109, 110]);
  });

  test("resumes after the cursor", () => {
    const slice = sliceTranscript(ring, 107);
    expect(slice.entries.map((entry) => entry.seq)).toEqual([108, 109]);
    expect(slice.cursor).toBe(109);
    expect(slice.reset).toBe(false);
  });

  test("a fresh client gets the whole ring; a future cursor gets nothing new", () => {
    expect(sliceTranscript(ring, undefined).entries).toHaveLength(4);
    const ahead = sliceTranscript(ring, 999);
    expect(ahead.entries).toEqual([]);
    expect(ahead.reset).toBe(false);
  });

  test("a cursor the ring has already dropped asks for a reset", () => {
    // 105 is one before the oldest retained entry: that gap is real, so the client must resnapshot.
    expect(sliceTranscript(ring, 105).reset).toBe(true);
    expect(sliceTranscript(ring, 106).reset).toBe(false);
  });
});

test.describe("projection and audit", () => {
  test("the state projection carries no draft text, paths or provider keys", () => {
    const projected = projectState({
      selectedSessionId: "s1",
      selectedWorkspaceId: "w1",
      composerDraft: "secret draft",
      providerConfig: { provider: "magpie", apiKey: "sk-live-should-never-leak" },
      sessionCommandsBySession: { s1: [{ name: "deploy" }] },
      workspaces: [
        {
          id: "w1",
          name: "wealth-lab",
          path: "/Users/fishfu/wealth-lab",
          sessions: [
            { id: "s1", title: "Review", status: "running", runningSince: "2026-11-27T00:00:00Z" },
          ],
        },
      ],
    });
    const text = JSON.stringify(projected);
    expect(text).not.toContain("secret draft");
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("sk-live-should-never-leak");
    expect(text).not.toContain("deploy");
    expect(projected.sessions).toEqual([
      { id: "s1", title: "Review", status: "running", runningSince: "2026-11-27T00:00:00Z" },
    ]);
  });

  test("an audit line names the action without echoing message text", () => {
    const line = auditLine({
      at: "2026-11-27T10:00:00.000Z",
      ip: "100.64.0.9",
      action: "message",
      sessionId: "s1",
      bytes: 42,
    });
    expect(line).toBe("2026-11-27T10:00:00.000Z 100.64.0.9 message s1 42B");
  });
});
