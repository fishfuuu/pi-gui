import { expect, test } from "@playwright/test";
import { MOBILE_PAGE_HTML } from "../../electron/remote/mobile-page";
import {
  applyTranscriptEvent,
  auditLine,
  authorize,
  matchRoute,
  pairingCodeValid,
  parseServeStatus,
  projectSnapshot,
  toMobileRows,
  beginSend,
  MAX_LEDGER_ENTRIES,
  type MobileRow,
  type SendLedger,
} from "../../electron/remote/mobile-protocol";

const TOKEN = "a".repeat(64);
const ISSUED = 1_800_000_000_000;

test.describe("pairing and auth", () => {
  test("an eight character code is single use and dies after five minutes", () => {
    expect(pairingCodeValid("A1B2C3D4", "A1B2C3D4", ISSUED + 60_000, ISSUED)).toBe(true);
    expect(pairingCodeValid("A1B2C3D4", "A1B2C3D4", ISSUED + 6 * 60_000, ISSUED)).toBe(false);
    expect(pairingCodeValid("a1b2c3d4", "A1B2C3D4", ISSUED + 60_000, ISSUED)).toBe(false);
    expect(pairingCodeValid(undefined, "A1B2C3D4", ISSUED + 60_000, ISSUED)).toBe(false);
  });

  test("the authorization scheme is exact", () => {
    expect(authorize(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(authorize(`bearer ${TOKEN}`, TOKEN)).toBe(false);
    expect(authorize(TOKEN, TOKEN)).toBe(false);
    expect(authorize("Bearer ", TOKEN)).toBe(false);
    expect(authorize(undefined, TOKEN)).toBe(false);
  });
});

test.describe("routes and exposure", () => {
  test("four routes, and nothing else exists", () => {
    expect(matchRoute("POST", "/api/pair")?.name).toBe("pair");
    expect(matchRoute("GET", "/api/bootstrap")?.name).toBe("bootstrap");
    expect(matchRoute("POST", "/api/stream")?.name).toBe("stream");
    expect(matchRoute("POST", "/api/session/abc/message")?.name).toBe("message");
    for (const [method, path] of [
      ["POST", "/api/session/abc/stop"],
      ["GET", "/api/tasks"],
      ["GET", "/api/settings"],
      ["POST", "/api/session/abc/terminal"],
      ["GET", "/api/workspace/files"],
      ["DELETE", "/api/state"],
    ] as const) {
      expect(matchRoute(method, path)).toBeNull();
    }
  });

  test("a funnel configuration refuses to start remote access", () => {
    const serveOnly = JSON.stringify({ TCP: { "443": { HTTPS: true } }, AllowFunnel: {} });
    const withFunnel = JSON.stringify({
      TCP: { "443": { HTTPS: true } },
      AllowFunnel: { "ts.net:443": true },
    });
    expect(parseServeStatus(serveOnly)).toEqual({ funnel: false, https: true });
    expect(parseServeStatus(withFunnel).funnel).toBe(true);
    expect(parseServeStatus("not json")).toEqual({ funnel: true, https: false });
  });
});

test.describe("snapshot and live updates", () => {
  const rows: MobileRow[] = [
    { id: "r1", position: 1, role: "user", text: "跑一下测试" },
    { id: "r2", position: 2, role: "tool", category: "command", label: "4 commands" },
    { id: "r3", position: 3, role: "assistant", text: "失败在取整" },
  ];

  test("the snapshot is the whole projected transcript, and says when it was cut", () => {
    const snapshot = projectSnapshot({
      workspaceName: "wealth-lab",
      sessionId: "s1",
      sessionTitle: "PR #32 fixes",
      status: "running",
      runningSince: "2026-11-27T00:00:00Z",
      generation: "g7",
      rows,
    });
    expect(snapshot.session).toEqual({
      sessionId: "s1",
      title: "PR #32 fixes",
      workspaceName: "wealth-lab",
      status: "running",
      runningSince: "2026-11-27T00:00:00Z",
    });
    expect(snapshot.generation).toBe("g7");
    expect(snapshot.rows).toEqual(rows);
    expect(snapshot.truncated).toBe(false);
    expect(
      projectSnapshot({ ...snapshot, rows, maxRows: 1 }).truncated,
    ).toBe(true);
  });

  test("an update replaces by id in place, a removal drops the row", () => {
    const grown = applyTranscriptEvent(rows, {
      type: "upsert",
      row: { id: "r3", position: 3, role: "assistant", text: "失败在取整，已定位" },
    });
    expect(grown.map((row) => row.id)).toEqual(["r1", "r2", "r3"]);
    expect(grown[2]?.text).toBe("失败在取整，已定位");

    const appended = applyTranscriptEvent(grown, {
      type: "upsert",
      row: { id: "r4", position: 4, role: "assistant", text: "补完了回归" },
    });
    expect(appended.map((row) => row.id)).toEqual(["r1", "r2", "r3", "r4"]);

    const removed = applyTranscriptEvent(appended, { type: "remove", id: "r2" });
    expect(removed.map((row) => row.id)).toEqual(["r1", "r3", "r4"]);
  });

  test("a projection carries no draft, path, provider key or command text", () => {
    const text = JSON.stringify(
      projectSnapshot({
        workspaceName: "wealth-lab",
        sessionId: "s1",
        sessionTitle: "PR #32 fixes",
        status: "idle",
        generation: "g1",
        rows,
        draft: "secret draft",
        workspacePath: "/Users/fishfu/wealth-lab",
        providerApiKey: "sk-live-should-never-leak",
      }),
    );
    expect(text).not.toContain("secret draft");
    expect(text).not.toContain("/Users/");
    expect(text).not.toContain("sk-live-should-never-leak");
    expect(text).not.toContain("pytest");
  });
});

test.describe("audit and send ledger", () => {
  test("an audit line names the action without echoing text", () => {
    const line = auditLine({
      at: "2026-11-27T10:00:00.000Z",
      peer: "tailnet:fishfu-phone",
      action: "message",
      sessionId: "s1",
      bytes: 42,
    });
    expect(line).toBe("2026-11-27T10:00:00.000Z tailnet:fishfu-phone message s1 42B");
  });

  const entry = { accepted: true as const, outcome: "queued" as const };
  const runOf = (outcome = entry) => () => Promise.resolve(outcome);

  test("a retry waits for the first attempt and keeps its answer", async () => {
    const ledger: SendLedger = new Map();
    const first = beginSend(ledger, {
      requestId: "req-1",
      scope: "w1:s1",
      body: "跑测试",
      now: ISSUED,
      run: runOf(),
    });
    const second = beginSend(ledger, {
      requestId: "req-1",
      scope: "w1:s1",
      body: "跑测试",
      now: ISSUED + 1_000,
      run: runOf({ accepted: false, outcome: "failed" }),
    });
    expect(first.kind).toBe("fresh");
    expect(second.kind).toBe("replay");
    expect(await first.result).toEqual(entry);
    expect(await second.result).toEqual(entry);
  });

  test("the same id with different text is a conflict, and a settled id sends again after the ttl", async () => {
    const ledger: SendLedger = new Map();
    const first = beginSend(ledger, {
      requestId: "req-2",
      scope: "w1:s1",
      body: "a",
      now: ISSUED,
      run: runOf(),
    });
    // An in-flight attempt must never age out: only settlement starts the clock.
    await first.result;
    expect(
      beginSend(ledger, { requestId: "req-2", scope: "w1:s1", body: "b", now: ISSUED + 1, run: runOf() })
        .kind,
    ).toBe("conflict");
    expect(
      beginSend(ledger, {
        requestId: "req-2",
        scope: "w1:s1",
        body: "a",
        now: ISSUED + 11 * 60_000,
        run: runOf(),
      }).kind,
    ).toBe("fresh");
  });

  test("the ledger stays bounded", () => {
    const ledger: SendLedger = new Map();
    for (let index = 0; index <= MAX_LEDGER_ENTRIES; index += 1) {
      beginSend(ledger, {
        requestId: `req-${index}`,
        scope: "w1:s1",
        body: "x",
        now: ISSUED + index,
        run: runOf(),
      });
    }
    expect(ledger.size).toBe(MAX_LEDGER_ENTRIES);
  });
});

test.describe("rows for the phone", () => {
  test("prose survives and a tool becomes a fixed label", () => {
    const rows = toMobileRows([
      { kind: "message", role: "user", text: "把 backend 的测试跑一遍" },
      { kind: "message", role: "assistant", text: "先看失败面。" },
      { kind: "tool", toolName: "bash" },
      { kind: "tool", toolName: "read" },
      { kind: "tool", toolName: "bg_delegate" },
      { kind: "tool", toolName: "mystery" },
    ]);

    // One line for the run of tool calls, so a busy reply cannot push itself off the screen.
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant", "tool"]);
    expect(rows.map((row) => row.position)).toEqual([1, 2, 3]);
    expect(rows[2]?.label).toBe("运行了命令 等 4 步");
  });

  test("tool input, tool output and summaries never become rows", () => {
    const rows = toMobileRows([
      { kind: "tool", toolName: "bash", text: "pytest -q backend -k secret" },
      { kind: "message", role: "branchSummary", text: "分支摘要" },
      { kind: "message", role: "compactionSummary", text: "压缩摘要" },
      { kind: "message", role: "assistant", toolName: "read", text: "   " },
    ]);

    // The tool call itself is a row, but its command text is not: nothing carries it through.
    expect(rows.map((row) => row.role)).toEqual(["tool"]);
    expect(JSON.stringify(rows)).not.toContain("pytest");
    expect(JSON.stringify(rows)).not.toContain("摘要");
  });
});

test.describe("the page that ships", () => {
  test("ships a script that parses once the template is evaluated", async () => {
    const html = MOBILE_PAGE_HTML;
    const script = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
    // The template is evaluated here, so this checks the artifact rather than the source.
    expect(() => new Function(script)).not.toThrow();
  });
});

test("only an absent or empty funnel rule proves there is no funnel", () => {
  expect(parseServeStatus(JSON.stringify({ TCP: {} })).funnel).toBe(false);
  expect(parseServeStatus(JSON.stringify({ AllowFunnel: {} })).funnel).toBe(false);
  expect(parseServeStatus(JSON.stringify({ AllowFunnel: { "x.ts.net:443": true } })).funnel).toBe(true);
  // Shapes this code does not model are refused rather than assumed harmless.
  expect(parseServeStatus(JSON.stringify({ AllowFunnel: "yes" })).funnel).toBe(true);
  expect(parseServeStatus(JSON.stringify({ AllowFunnel: [] })).funnel).toBe(true);
  expect(parseServeStatus(JSON.stringify({ AllowFunnel: 1 })).funnel).toBe(true);
  expect(parseServeStatus("not json").funnel).toBe(true);
});

test("a long title and multibyte rows still fit one frame", () => {
  const snapshot = projectSnapshot({
    generation: "g1",
    sessionId: "s1",
    sessionTitle: "题".repeat(5_000),
    workspaceName: "w".repeat(5_000),
    status: "running",
    rows: Array.from({ length: 300 }, (_, index) => ({
      id: `r${index}`,
      position: index + 1,
      role: "assistant" as const,
      text: "长".repeat(4_000),
    })),
  });

  expect(snapshot.session.title.length).toBeLessThanOrEqual(200);
  expect(snapshot.session.workspaceName.length).toBeLessThanOrEqual(80);
  expect(snapshot.truncated).toBe(true);
  const frame = JSON.stringify({ type: "snapshot", snapshot });
  expect(Buffer.byteLength(frame)).toBeLessThanOrEqual(192 * 1024 + 64);
});

test.describe("markdown for the phone", () => {
  test("renders code, bold, lists and tables without letting markup through", async () => {
    const { renderPhoneMarkdown } = await import("../../electron/remote/mobile-protocol");
    const html = renderPhoneMarkdown(
      ["## 标题", "**重点** 和 `代码`", "- 一", "- 二", "```ts", "const a = 1;", "```", "| a | b |"].join("\n"),
    );
    expect(html).toContain("<h3");
    expect(html).toContain("<strong>重点</strong>");
    expect(html).toContain("<code>代码</code>");
    expect(html).toContain("<li>一</li>");
    expect(html).toContain('class="md-code"');
    expect(html).toContain("const a = 1;");
    expect(html).toContain('class="md-table"');
  });

  test("a transcript line cannot become markup or a script", async () => {
    const { renderPhoneMarkdown } = await import("../../electron/remote/mobile-protocol");
    const html = renderPhoneMarkdown('<img src=x onerror="alert(1)"> 与 **粗** 与 ```\n<script>bad()</script>\n```');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;img");
    expect(html).toContain("<strong>粗</strong>");
  });

  test("consecutive tool calls become one line", () => {
    const rows = toMobileRows([
      { kind: "tool", toolName: "read" },
      { kind: "tool", toolName: "read" },
      { kind: "tool", toolName: "grep" },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.label).toBe("读取了文件 等 3 步");
  });
});
