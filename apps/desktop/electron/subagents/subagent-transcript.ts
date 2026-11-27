import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** What a delegate actually wrote back, as plain text. Nothing is rendered as markdown. */
export interface SubagentTranscript {
  readonly text: string;
  readonly truncated: boolean;
}

export interface ReadSubagentTranscriptInput {
  readonly piDir: string;
  readonly sessionId: string;
  readonly taskId: string;
  readonly maxBytes?: number;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TASK_ID = /^[A-Za-z0-9]{6,64}$/;
const DEFAULT_MAX_BYTES = 262_144;
const READ_CHUNK = 64 * 1024;
const EMPTY: SubagentTranscript = { text: "", truncated: false };

/**
 * The assistant text a delegate produced, read from its child session transcript.
 *
 * Everything here is untrusted: the pi directory, the run directory and the transcript are all
 * located from identifiers, then proven to sit inside the pi directory with no symlink in the path
 * before a single byte is read. The read is a bounded tail that starts on a record boundary, so a
 * 200 MB session does not become a 200 MB response and a split multi-byte character cannot appear.
 */
export async function readSubagentTranscript(
  input: ReadSubagentTranscriptInput,
): Promise<SubagentTranscript> {
  const { piDir, sessionId, taskId, maxBytes = DEFAULT_MAX_BYTES } = input;
  if (!SAFE_ID.test(sessionId) || sessionId.includes("..") || !TASK_ID.test(taskId)) {
    return EMPTY;
  }

  const root = await safeRealpath(piDir);
  if (!root) return EMPTY;

  const childSessionId = await expectedChildSessionId(piDir, sessionId, taskId);
  const file = await locateTranscript(piDir, sessionId, taskId, childSessionId);
  if (!file) return EMPTY;

  const realDir = await safeRealpath(file.directory);
  if (!realDir || !isInside(root, realDir)) return EMPTY;

  const entries = await readTail(join(realDir, file.name), maxBytes);
  if (!entries) return EMPTY;

  return { text: projectAssistantText(entries.lines), truncated: entries.truncated };
}

/** The child session id the task record claims, so a foreign transcript is never opened. */
async function expectedChildSessionId(
  piDir: string,
  sessionId: string,
  taskId: string,
): Promise<string | undefined> {
  const runDir = await findRunDirectory(join(piDir, "tasks"), sessionId);
  if (!runDir) return undefined;
  try {
    const raw = await readSmall(join(piDir, "tasks", runDir, `${taskId}.json`));
    const meta: unknown = JSON.parse(raw);
    if (!meta || typeof meta !== "object") return undefined;
    const delegate = (meta as Record<string, unknown>).delegate;
    if (!delegate || typeof delegate !== "object") return undefined;
    const id = (delegate as Record<string, unknown>).childSessionId;
    return typeof id === "string" && SAFE_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

async function locateTranscript(
  piDir: string,
  sessionId: string,
  taskId: string,
  childSessionId: string | undefined,
): Promise<{ directory: string; name: string } | null> {
  const delegateDir = join(piDir, "delegate");
  const runDir = await findRunDirectory(delegateDir, sessionId);
  if (!runDir) return null;
  const directory = join(delegateDir, runDir, taskId, "child-session");
  try {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    const files = await readdir(directory);
    const candidate = files.find(
      (name) =>
        name.endsWith(".jsonl") &&
        (childSessionId ? name.includes(`_${childSessionId}.jsonl`) : true),
    );
    return candidate ? { directory, name: candidate } : null;
  } catch {
    return null;
  }
}

async function findRunDirectory(parent: string, sessionId: string): Promise<string | null> {
  const pattern = new RegExp(`^${sessionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+$`);
  try {
    const entries = await readdir(parent);
    return entries.find((entry) => pattern.test(entry)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads the last `maxBytes` of a regular file through a checked open, then keeps only whole lines.
 * A partial first line is dropped with the bytes before it, and an unfinished last line is ignored.
 */
async function readTail(
  path: string,
  maxBytes: number,
): Promise<{ lines: string[]; truncated: boolean } | null> {
  let before;
  try {
    before = await lstat(path);
  } catch {
    return null;
  }
  if (!before.isFile() || before.isSymbolicLink()) return null;

  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) return null;

  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) return null;

    const limit = Math.min(opened.size, maxBytes);
    const start = opened.size - limit;
    const buffer = Buffer.alloc(limit);
    let offset = 0;
    while (offset < limit) {
      const read = await handle.read(buffer, offset, Math.min(READ_CHUNK, limit - offset), start + offset);
      if (read.bytesRead === 0) break;
      offset += read.bytesRead;
    }
    const decoded = buffer.subarray(0, offset).toString("utf8");
    // A tail can begin mid-record and can end mid-write; both ends are cut back to whole lines.
    const firstBreak = start === 0 ? 0 : decoded.indexOf("\n") + 1;
    const body = decoded.slice(firstBreak);
    const lastBreak = body.lastIndexOf("\n");
    const complete = lastBreak < 0 ? "" : body.slice(0, lastBreak);
    return { lines: complete.split("\n").filter((line) => line.trim().length > 0), truncated: start > 0 };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function projectAssistantText(lines: readonly string[]): string {
  const parts: string[] = [];
  for (const line of lines) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record || typeof record !== "object") continue;
    const message = (record as Record<string, unknown>).message;
    if (!message || typeof message !== "object") continue;
    const typed = message as Record<string, unknown>;
    if (typed.role !== "assistant" || !Array.isArray(typed.content)) continue;
    const text = typed.content
      .filter(
        (part): part is { type: string; text: string } =>
          Boolean(part) &&
          typeof part === "object" &&
          (part as Record<string, unknown>).type === "text" &&
          typeof (part as Record<string, unknown>).text === "string",
      )
      .map((part) => part.text)
      .join("")
      .trim();
    if (text.length > 0) parts.push(text);
  }
  return parts.join("\n\n");
}

async function readSmall(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 64 * 1024) throw new Error("record too large");
    const buffer = Buffer.alloc(stat.size);
    const read = await handle.read(buffer, 0, stat.size, 0);
    return buffer.subarray(0, read.bytesRead).toString("utf8");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function safeRealpath(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel.length > 0 ? !rel.startsWith(`..${sep}`) && rel !== ".." : true;
}
