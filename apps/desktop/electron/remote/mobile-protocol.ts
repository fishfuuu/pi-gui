/**
 * The rules a phone client has to obey before it may touch this app.
 *
 * Everything here is pure: routing, authorization, the projection the phone is allowed to see, and
 * the idempotency ledger for sends. Keeping it free of Electron and the filesystem is what makes the
 * boundaries testable without a running app.
 */

export interface MobileRow {
  readonly id: string;
  readonly position: number;
  readonly role: "user" | "assistant" | "tool";
  /** Rendered, escaped HTML for text rows; the phone inserts it as markup. */
  readonly html?: string;
  readonly text?: string;
  readonly category?: "command" | "read" | "write" | "search" | "delegate" | "other";
  readonly label?: string;
}

export interface MobileSession {
  readonly sessionId: string;
  readonly title: string;
  readonly workspaceName: string;
  readonly status: string;
  readonly runningSince?: string;
}

/**
 * A deliberately small markdown renderer for the phone: fenced code, headings, lists, tables as a
 * monospace block, bold, italics and inline code. Every character of the input is escaped before any
 * tag is added, so a transcript line cannot become markup or a script.
 */
export function renderPhoneMarkdown(text: string): string {
  const escape = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (value: string) =>
    escape(value)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");

  const lines = text.split("\n");
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trimStart().startsWith("```")) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").trimStart().startsWith("```")) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      index += 1;
      out.push(`<pre class="md-code">${escape(body.join("\n"))}</pre>`);
      continue;
    }
    if (line.trimStart().startsWith("|")) {
      const body: string[] = [];
      while (index < lines.length && (lines[index] ?? "").trimStart().startsWith("|")) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      out.push(`<pre class="md-table">${escape(body.join("\n"))}</pre>`);
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`<h3 class="md-h">${inline(heading[1] ?? "")}</h3>`);
      index += 1;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? "")) {
        items.push((lines[index] ?? "").replace(/^\s*[-*]\s+/, ""));
        index += 1;
      }
      out.push(`<ul class="md-list">${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`);
      continue;
    }
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }
    out.push(`<p class="md-p">${inline(line)}</p>`);
    index += 1;
  }
  return out.join("");
}

/**
 * A cheap fingerprint of what the phone would render. Row count alone misses an edited assistant
 * row, a status change or a rename, which is exactly what a watching phone needs to see.
 */
export function snapshotFingerprint(snapshot: MobileSnapshot): string {
  // The whole projection, so a change to any field the page renders is noticed, not only a new row.
  return JSON.stringify(snapshot);
}

/** A message the phone sent that is waiting for the running turn to finish. */
export interface MobileQueuedMessage {
  readonly id: string;
  readonly text: string;
}

export interface MobileSnapshot {
  readonly generation: string;
  readonly session: MobileSession;
  readonly rows: readonly MobileRow[];
  /** Anything still waiting to be sent, so a "queued" receipt can be checked on screen. */
  readonly queued?: readonly MobileQueuedMessage[];
  readonly truncated: boolean;
}

export type MobileTranscriptEvent =
  | { readonly type: "upsert"; readonly row: MobileRow }
  | { readonly type: "remove"; readonly id: string };

export interface SendOutcome {
  readonly accepted: boolean;
  readonly outcome: "accepted" | "queued" | "failed";
  readonly code?: string;
}

export type SendLedger = Map<string, SendLedgerEntry>;

export interface RouteMatch {
  readonly name:
    | "pair"
    | "bootstrap"
    | "stream"
    | "message"
    | "image"
    | "threads"
    | "threads-new"
    | "target"
    | "push-key"
    | "push-subscribe";
  readonly params: { readonly sessionId?: string };
}

const PAIRING_CODE = /^[A-Z0-9]{8}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PAIRING_TTL_MS = 5 * 60 * 1000;
const SEND_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ROWS = 200;
/** A legal snapshot must always fit one stream write, so it is trimmed to well under the budget. */
const MAX_SNAPSHOT_BYTES = 192 * 1024;
const MAX_TITLE = 200;
const MAX_WORKSPACE_NAME = 80;
/** The NDJSON frame carries the event wrapper too; budgeting only the payload understates it. */
const FRAME_OVERHEAD = 64;
const DEFAULT_MAX_TEXT = 4_096;

/** A pairing code is single use and short lived; the comparison is exact, including case. */
export function pairingCodeValid(
  input: string | undefined,
  expected: string,
  at: number,
  issuedAt: number,
): boolean {
  if (!input || !PAIRING_CODE.test(input) || !PAIRING_CODE.test(expected)) return false;
  if (at - issuedAt > PAIRING_TTL_MS) return false;
  return input === expected;
}

/** `Authorization: Bearer <token>`, spelled exactly. A bare token is not a credential. */
export function authorize(header: string | undefined, token: string): boolean {
  if (!header || !token) return false;
  if (!header.startsWith("Bearer ")) return false;
  const presented = header.slice("Bearer ".length);
  return presented.length > 0 && presented === token;
}

/**
 * The three routes the phone may use. Anything absent here has no handler behind it, so a request for
 * settings, a terminal, a diff or a stop cannot reach code that would answer it.
 */
export function matchRoute(method: string, path: string): RouteMatch | null {
  const upper = method.toUpperCase();
  if (upper === "POST" && path === "/api/pair") return { name: "pair", params: {} };
  if (upper === "GET" && path === "/api/bootstrap") return { name: "bootstrap", params: {} };
  if (upper === "POST" && path === "/api/stream") return { name: "stream", params: {} };
  if (upper === "GET" && path === "/api/push/key") return { name: "push-key", params: {} };
  if (upper === "POST" && path === "/api/push/subscribe") return { name: "push-subscribe", params: {} };
  if (upper === "GET" && path === "/api/threads") return { name: "threads", params: {} };
  if (upper === "POST" && path === "/api/threads") return { name: "threads-new", params: {} };
  if (upper === "POST" && path === "/api/target") return { name: "target", params: {} };
  const image = /^\/api\/session\/([^/]+)\/image$/.exec(path);
  if (upper === "POST" && image) return { name: "image", params: { sessionId: image[1] } };
  const message = /^\/api\/session\/([^/]+)\/message$/.exec(path);
  if (upper === "POST" && message?.[1] && SESSION_ID.test(message[1])) {
    return { name: "message", params: { sessionId: message[1] } };
  }
  return null;
}

/**
 * `tailscale serve status --json`. Funnel and serve can share a hostname, so the app refuses to open
 * remote access whenever any funnel rule exists, and refuses when the status cannot be read at all.
 */
export function parseServeStatus(raw: string): { readonly funnel: boolean; readonly https: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { funnel: true, https: false };
  }
  if (!parsed || typeof parsed !== "object") return { funnel: true, https: false };
  const status = parsed as Record<string, unknown>;
  // Only "absent" or "an empty plain object" proves there is no funnel. Anything else — a rule, an
  // array, a bare string, a shape this code does not understand — is treated as exposed, because
  // guessing wrong here publishes an agent that can run commands.
  const funnelRules = status.AllowFunnel;
  const funnel = !(
    funnelRules === undefined ||
    funnelRules === null ||
    (typeof funnelRules === "object" &&
      !Array.isArray(funnelRules) &&
      Object.keys(funnelRules as Record<string, unknown>).length === 0)
  );
  const tcp = status.TCP;
  const https =
    Boolean(tcp) &&
    typeof tcp === "object" &&
    Object.values(tcp as Record<string, unknown>).some(
      (handler) => Boolean(handler) && typeof handler === "object" && "HTTPS" in (handler as object),
    );
  return { funnel, https };
}

/**
 * What the phone is allowed to see. The projection is an allowlist: a field that is not named here
 * never crosses the wire, so the draft, the workspace path and the provider configuration cannot leak
 * by accident. Long rows are clipped and the snapshot says it was clipped.
 */
export function projectSnapshot(
  input: {
    readonly generation: string;
    readonly workspaceName: string;
    readonly sessionId: string;
    readonly sessionTitle: string;
    readonly status: string;
    readonly runningSince?: string;
    readonly rows: readonly MobileRow[];
    readonly queued?: readonly MobileQueuedMessage[];
    readonly maxRows?: number;
    readonly maxTextLength?: number;
    readonly [key: string]: unknown;
  },
): MobileSnapshot {
  const maxRows = input.maxRows ?? DEFAULT_MAX_ROWS;
  const maxText = input.maxTextLength ?? DEFAULT_MAX_TEXT;
  const kept = input.rows.slice(-maxRows);
  let clipped = kept.length < input.rows.length;
  const rows = kept.map((row) => {
    if (typeof row.text !== "string" || row.text.length <= maxText) return row;
    clipped = true;
    return { ...row, text: row.text.slice(0, maxText) };
  });
  const title = input.sessionTitle ?? "";
  const workspaceName = input.workspaceName ?? "";
  clipped = clipped || title.length > MAX_TITLE || workspaceName.length > MAX_WORKSPACE_NAME;
  const session = {
    sessionId: input.sessionId,
    title: title.slice(0, MAX_TITLE),
    workspaceName: workspaceName.slice(0, MAX_WORKSPACE_NAME),
    status: input.status,
    ...(input.runningSince ? { runningSince: input.runningSince } : {}),
  };
  // Trim from the oldest row until the encoded snapshot fits: sending one that cannot be written is
  // worse than sending a shorter one that says it is shorter.
  const fits = (candidate: readonly MobileRow[]) =>
    Buffer.byteLength(JSON.stringify({ type: "snapshot", snapshot: { session, rows: candidate } })) +
      FRAME_OVERHEAD <=
    MAX_SNAPSHOT_BYTES;
  let fitted = rows;
  while (fitted.length > 0 && !fits(fitted)) {
    fitted = fitted.slice(1);
    clipped = true;
  }
  return {
    generation: input.generation,
    session,
    rows: fitted,
    ...(input.queued && input.queued.length > 0
      ? {
          queued: input.queued.slice(-10).map((message) => ({
            id: message.id,
            text: message.text.slice(0, maxText),
          })),
        }
      : {}),
    truncated: clipped,
  };
}

/** A row that already exists is replaced in place; a new one is inserted at its position. */
export function applyTranscriptEvent(
  rows: readonly MobileRow[],
  event: MobileTranscriptEvent,
): readonly MobileRow[] {
  if (event.type === "remove") return rows.filter((row) => row.id !== event.id);
  const existing = rows.findIndex((row) => row.id === event.row.id);
  if (existing >= 0) {
    const next = [...rows];
    next[existing] = event.row;
    return next;
  }
  return [...rows, event.row].sort((left, right) => left.position - right.position);
}

/** One audit line per write. Message text never appears, so the log cannot become a copy of it. */
export function auditLine(input: {
  readonly at: string;
  readonly peer: string;
  readonly action: string;
  readonly sessionId: string;
  readonly bytes: number;
}): string {
  return `${input.at} ${input.peer} ${input.action} ${input.sessionId} ${input.bytes}B`;
}

/**
 * A phone on a flaky network retries. The id is remembered for ten minutes and the repeat reports
 * what the first attempt did, so a lost response cannot become a second prompt. The ledger is scoped
 * to the grant and target, and a changed body under the same id is a conflict rather than a resend.
 */
export interface SendLedgerEntry {
  readonly scope: string;
  readonly body: string;
  readonly at: number;
  /** Set when the attempt finished; only settled entries may age out or be evicted. */
  settledAt?: number;
  /** The attempt itself, so a retry that arrives mid-flight waits for the real answer. */
  readonly result: Promise<SendOutcome>;
}

export const MAX_LEDGER_ENTRIES = 100;

/**
 * Registers an attempt before it runs, so retries and concurrent submissions converge on one send
 * and one answer. A different body under the same id is a conflict rather than a silent replay.
 */
export function beginSend(
  ledger: SendLedger,
  input: {
    readonly requestId: string;
    readonly scope: string;
    readonly body: string;
    readonly now: number;
    readonly run: () => Promise<SendOutcome>;
  },
): { readonly kind: "conflict" } | { readonly kind: "replay" | "fresh"; readonly result: Promise<SendOutcome> } {
  for (const [key, entry] of ledger) {
    if (entry.settledAt !== undefined && input.now - entry.settledAt > SEND_TTL_MS) {
      ledger.delete(key);
    }
  }
  const key = `${input.scope}:${input.requestId}`;
  const seen = ledger.get(key);
  if (seen) {
    if (seen.body !== input.body) return { kind: "conflict" };
    return { kind: "replay", result: seen.result };
  }

  // Bounded: only settled entries may leave, so an in-flight retry never loses its answer.
  while (ledger.size >= MAX_LEDGER_ENTRIES) {
    const oldest = [...ledger.entries()]
      .filter(([, entry]) => entry.settledAt !== undefined)
      .sort((left, right) => (left[1].settledAt ?? 0) - (right[1].settledAt ?? 0))[0];
    if (!oldest) return { kind: "conflict" };
    ledger.delete(oldest[0]);
  }
  const result = input.run();
  const entry: SendLedgerEntry = {
    scope: input.scope,
    body: input.body,
    at: input.now,
    result,
  };
  // Settlement is recorded on the entry itself, so an in-flight attempt is never aged out.
  void result.then(
    () => {
      (entry as { settledAt?: number }).settledAt = input.now;
    },
    () => {
      (entry as { settledAt?: number }).settledAt = input.now;
    },
  );
  ledger.set(key, entry);
  return { kind: "fresh", result };
}

/**
 * What the phone is allowed to see of one transcript item. The cache stores `kind: "message"` with
 * `text` and `kind: "tool"` with `toolName`; anything else (branch summaries, compaction notices,
 * tool input, tool output) is not projected at all.
 */
export interface ProjectableTranscriptItem {
  readonly kind: string;
  readonly role?: string;
  readonly text?: unknown;
  readonly toolName?: unknown;
}

const TOOL_LABELS: Record<string, { category: NonNullable<MobileRow["category"]>; label: string }> = {
  bash: { category: "command", label: "运行了命令" },
  shell: { category: "command", label: "运行了命令" },
  read: { category: "read", label: "读取了文件" },
  write: { category: "write", label: "写入了文件" },
  edit: { category: "write", label: "写入了文件" },
  grep: { category: "search", label: "搜索了内容" },
  glob: { category: "search", label: "搜索了文件" },
  bg_delegate: { category: "delegate", label: "委派了子任务" },
  fusion_investigate: { category: "delegate", label: "委派了子任务" },
  fusion_research: { category: "delegate", label: "委派了子任务" },
  fusion_reason: { category: "delegate", label: "委派了子任务" },
  fusion_validate: { category: "delegate", label: "委派了子任务" },
};

/**
 * The phone sees prose and categories, never tool input. A command line can name a path, a secret or
 * an exploit; a fixed label per category carries the shape of the work without carrying the text.
 */
export function toMobileRows(items: readonly ProjectableTranscriptItem[]): readonly MobileRow[] {
  const rows: MobileRow[] = [];
  const push = (row: Omit<MobileRow, "position">) => {
    rows.push({ ...row, position: rows.length + 1 });
  };

  // Consecutive tool calls are one line: a dozen file reads should not push the reply off screen.
  let pendingTools: { category: NonNullable<MobileRow["category"]>; label: string }[] = [];
  const flushTools = () => {
    if (pendingTools.length === 0) return;
    const first = pendingTools[0];
    push({
      id: `t${rows.length + 1}`,
      role: "tool",
      category: first?.category ?? "other",
      label:
        pendingTools.length === 1
          ? (first?.label ?? "使用了工具")
          : `${first?.label ?? "使用了工具"} 等 ${pendingTools.length} 步`,
    });
    pendingTools = [];
  };

  for (const item of items) {
    if (item.kind === "tool") {
      const known = typeof item.toolName === "string" ? TOOL_LABELS[item.toolName] : undefined;
      pendingTools.push({
        category: known?.category ?? "other",
        label: known?.label ?? "使用了工具",
      });
      continue;
    }
    flushTools();
    if (item.kind !== "message") continue;
    if (item.role !== "user" && item.role !== "assistant") continue;
    const text = typeof item.text === "string" ? item.text.trim() : "";
    if (text.length === 0) continue;
    push({ id: `m${rows.length + 1}`, role: item.role, text, html: renderPhoneMarkdown(text) });
  }
  flushTools();
  return rows;
}
