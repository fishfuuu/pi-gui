/**
 * Pointers to other pi-gui threads, written into the draft as `@thread:<sessionId>`.
 *
 * The token carries the whole session id, not a title and not a prefix: pi creates UUIDv7 ids, so
 * the leading characters are shared by every session started in the same minute, and a title-based
 * token would collide with a file mention and break whenever a thread is renamed. The draft is the
 * only record of a reference — deleting the token drops it, and nothing has to be kept in sync.
 */

/** One thread a prompt may point at. `qualified` writes `workspaceId:sessionId`, required across projects. */
export interface ThreadReference {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly title: string;
  readonly running: boolean;
  readonly qualified: boolean;
}

export const THREAD_BLOCK_BEGIN = "<!-- pi-gui:threads:begin -->";
export const THREAD_BLOCK_END = "<!-- pi-gui:threads:end -->";

const TOKEN_PATTERN = /(?:^|[\s(])@thread:([0-9A-Za-z-]{16,64})(?=$|[\s).,;:])/g;
const MAX_TITLE = 160;
const MAX_BLOCK_SCAN = 8_192;

/** What the mention menu inserts; the menu adds the `@` itself. */
export function threadMentionToken(reference: ThreadReference): string {
  return `thread:${reference.sessionId}`;
}

export function isSlashDraft(text: string): boolean {
  return text.trimStart().startsWith("/");
}

/** References still present in the draft, in the order they appear. Unknown ids are ignored. */
export function mentionedThreads(
  draft: string,
  candidates: readonly ThreadReference[],
  currentSessionId: string | undefined,
): readonly ThreadReference[] {
  const byId = new Map(candidates.map((candidate) => [candidate.sessionId, candidate]));
  const found: ThreadReference[] = [];
  const seen = new Set<string>();
  for (const match of draft.matchAll(TOKEN_PATTERN)) {
    const sessionId = match[1];
    if (!sessionId || seen.has(sessionId) || sessionId === currentSessionId) continue;
    const candidate = byId.get(sessionId);
    if (!candidate) continue;
    seen.add(sessionId);
    found.push(candidate);
  }
  return found;
}

/**
 * The block that travels with the prompt. Both markers are required, so stripping can prove the span
 * belongs to us; metadata is collapsed to one line, which keeps a title from adding rows of its own.
 */
export function threadReferenceBlock(references: readonly ThreadReference[]): string {
  const rows = references.map((reference) => {
    const id = reference.qualified
      ? `${singleLine(reference.workspaceId)}:${reference.sessionId}`
      : reference.sessionId;
    const state = reference.running ? "running" : "idle";
    return `- ${singleLine(reference.workspaceName)} / "${quoted(reference.title)}" — ${id} (${state})`;
  });
  return [THREAD_BLOCK_BEGIN, "Referenced threads:", ...rows, THREAD_BLOCK_END].join("\n");
}

/** Removes only a complete block of ours; a lone marker the user typed is left alone. */
export function stripThreadReferenceBlock(text: string): string {
  const searchFrom = Math.max(0, text.length - MAX_BLOCK_SCAN);
  const begin = text.lastIndexOf(THREAD_BLOCK_BEGIN, text.length);
  if (begin < searchFrom) return text;
  const endAt = text.indexOf(THREAD_BLOCK_END, begin);
  if (endAt < 0) return text;
  const before = text.slice(0, begin);
  const after = text.slice(endAt + THREAD_BLOCK_END.length);
  return `${before.replace(/\s+$/, "")}${after}`.replace(/\n{3,}/g, "\n\n");
}

/**
 * The prompt as the model receives it. A typed slash command never carries a block, and a draft with
 * no live token loses any block it arrived with — the queue hands a stored message back for editing,
 * so a token deleted there must not leave a stale pointer behind.
 */
export function decorateSubmitPrompt(
  text: string,
  candidates: readonly ThreadReference[],
  currentSessionId: string | undefined,
): string {
  if (isSlashDraft(text)) return text;
  const references = mentionedThreads(text, candidates, currentSessionId);
  const stripped = stripThreadReferenceBlock(text);
  if (references.length === 0) return stripped;
  const body = stripped.trimEnd();
  return `${body}\n\n${threadReferenceBlock(references)}`;
}

function singleLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim() || "thread";
}

function quoted(value: string): string {
  const flat = singleLine(value);
  const clipped = flat.length > MAX_TITLE ? `${flat.slice(0, MAX_TITLE - 1)}…` : flat;
  return clipped.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
