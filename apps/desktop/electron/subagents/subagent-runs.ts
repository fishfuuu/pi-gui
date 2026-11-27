import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { SubagentRunList, SubagentRunSummary } from "../../contracts/ipc";

/** File access, injected so the zero-IO rule and the read budget are testable. */
export interface SubagentIo {
  readdir(path: string): Promise<string[]>;
  lstat(path: string): Promise<SubagentStat>;
  openReadOnly(path: string): Promise<SubagentFile>;
}

export interface SubagentStat {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  readonly size: number;
  readonly ino: number;
  readonly dev: number;
}

export interface SubagentFile {
  stat(): Promise<SubagentStat>;
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

export const defaultSubagentIo: SubagentIo = {
  readdir: (path) => readdir(path),
  lstat: (path) => lstat(path),
  openReadOnly: async (path) => {
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    return handle;
  },
};

export interface ListSubagentRunsInput {
  readonly piDir: string;
  readonly sessionId: string;
  readonly maxRuns?: number;
  readonly maxMetadataBytes?: number;
  readonly maxDirectories?: number;
  readonly maxFiles?: number;
  readonly maxTotalMetadataBytes?: number;
  readonly io?: SubagentIo;
  /** Injected so the stale-run rule is deterministic in tests. */
  readonly now?: number;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TASK_FILE = /^([A-Za-z0-9]{6,64})\.json$/;
const KNOWN_STATUS = new Set(["running", "completed", "failed", "killed"]);
const STALE_RUNNING_MS = 6 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 200;
const READ_CHUNK = 64 * 1024;

/**
 * The producer names a session's task directory `<sessionId>-<pid>`, so a prefix match alone would
 * also accept a lookalike session whose id merely starts the same way. Only that exact shape counts.
 */
function runDirectoryPattern(sessionId: string): RegExp {
  return new RegExp(`^${sessionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+$`);
}

export function isListableSessionId(sessionId: string): boolean {
  return SAFE_ID.test(sessionId) && !sessionId.includes("..");
}

/**
 * Reads the runs a session launched from `.pi/tasks/<sessionId>-<pid>/<taskId>.json`, the record the
 * plugin writes for every background task. A run is a delegate only when the record carries a
 * `delegate` object naming its own task: `isAgent` also marks shell and fusion tasks, so it cannot
 * classify anything. Every record is untrusted input — oversize, unparsable, or foreign-schema files
 * are skipped without failing the others, reads stay inside the pi directory, and no path is
 * projected into the result.
 */
export async function listSubagentRuns(input: ListSubagentRunsInput): Promise<SubagentRunList> {
  const {
    piDir,
    sessionId,
    maxRuns = 50,
    maxMetadataBytes = 262_144,
    maxDirectories = 64,
    maxFiles = 512,
    maxTotalMetadataBytes = 4 * 1024 * 1024,
    io = defaultSubagentIo,
    now = Date.now(),
  } = input;

  if (!isListableSessionId(sessionId)) return { runs: [], scanTruncated: false };

  const rootReal = await realpath(piDir).catch(() => null);
  if (!rootReal) return { runs: [], scanTruncated: false };
  const tasksDir = join(piDir, "tasks");
  // The leaf file is checked when it is opened; the directories above it have to be proven too,
  // otherwise a symlinked `tasks` or run directory would carry the read out of the pi dir.
  const tasksReal = await containedDirectory(rootReal, tasksDir);
  if (!tasksReal) return { runs: [], scanTruncated: false };
  const pattern = runDirectoryPattern(sessionId);
  let entries: string[];
  try {
    entries = await io.readdir(tasksDir);
  } catch {
    return { runs: [], scanTruncated: false };
  }

  const runDirs = entries.filter((entry) => pattern.test(entry)).sort();
  let scanTruncated = runDirs.length > maxDirectories;
  let filesSeen = 0;
  let bytesSeen = 0;
  const runs: SubagentRunSummary[] = [];

  for (const runDir of runDirs.slice(0, maxDirectories)) {
    const runPath = join(tasksReal, runDir);
    if (!(await containedDirectory(rootReal, runPath))) {
      scanTruncated = true;
      continue;
    }
    let files: string[];
    try {
      files = await io.readdir(runPath);
    } catch {
      continue;
    }
    for (const file of files.sort()) {
      const match = TASK_FILE.exec(file);
      if (!match?.[1]) continue;
      const taskId = match[1];
      if (filesSeen >= maxFiles || bytesSeen >= maxTotalMetadataBytes) {
        scanTruncated = true;
        break;
      }
      filesSeen += 1;
      const read = await readBounded(io, join(runPath, file), maxMetadataBytes);
      if (read === null) continue;
      bytesSeen += read.bytes;
      const run = projectRun(taskId, read.text, now);
      if (run) runs.push(run);
    }
  }

  runs.sort((left, right) => timeOf(right) - timeOf(left));
  if (runs.length > maxRuns) {
    runs.length = maxRuns;
    scanTruncated = true;
  }
  return { runs, scanTruncated };
}

function timeOf(run: SubagentRunSummary): number {
  const ms = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Reads a contained regular file through a checked open: the descriptor is opened with O_NOFOLLOW,
 * its identity is compared against the lstat taken first, and the byte count is capped on the handle
 * so a growing or replaced file cannot be read past the budget.
 */
/** A directory that is really inside the pi directory: no symlink in the path, realpath included. */
async function containedDirectory(rootReal: string, path: string): Promise<string | null> {
  const direct = await lstat(path).catch(() => null);
  if (!direct || !direct.isDirectory() || direct.isSymbolicLink()) return null;
  const real = await realpath(path).catch(() => null);
  if (!real) return null;
  const relative = real.startsWith(`${rootReal}/`) ? real.slice(rootReal.length + 1) : "";
  if (!relative || relative.startsWith("..")) return null;
  return real;
}

async function readBounded(
  io: SubagentIo,
  path: string,
  maxBytes: number,
): Promise<{ text: string; bytes: number } | null> {
  let before: SubagentStat;
  try {
    before = await io.lstat(path);
  } catch {
    return null;
  }
  if (before.isSymbolicLink() || !before.isFile()) return null;

  let handle: SubagentFile | null = null;
  try {
    handle = await io.openReadOnly(path);
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) return null;
    const limit = Math.min(opened.size, maxBytes);
    const buffer = Buffer.alloc(limit);
    let offset = 0;
    while (offset < limit) {
      const read = await handle.read(
        buffer,
        offset,
        Math.min(READ_CHUNK, limit - offset),
        offset,
      );
      if (read.bytesRead === 0) break;
      offset += read.bytesRead;
    }
    return { text: buffer.subarray(0, offset).toString("utf8"), bytes: offset };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** Projection only: strings are validated and truncated, timestamps are checked before conversion. */
function projectRun(taskId: string, raw: string, now: number): SubagentRunSummary | null {
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record || typeof record !== "object") return null;
  const meta = record as Record<string, unknown>;
  if (typeof meta.id !== "string" || meta.id !== taskId) return null;

  const delegate = meta.delegate;
  if (delegate === undefined) {
    // A shell task: the plugin records its command and output path, and nothing else.
    const isShell = typeof meta.command === "string" || typeof meta.outputPath === "string";
    if (!isShell) return null;
    const status = typeof meta.status === "string" && KNOWN_STATUS.has(meta.status)
      ? meta.status
      : "unknown";
    const startedAt = isoTime(meta.startTime);
    return {
      taskId,
      kind: "shell",
      name: displayName(meta.name, taskId),
      status: status === "running" && isUnverifiable(startedAt, now) ? "unknown" : status,
      ...(startedAt ? { startedAt } : {}),
      ...(isoTime(meta.endTime) ? { endedAt: isoTime(meta.endTime)! } : {}),
    };
  }
  if (typeof delegate !== "object" || delegate === null) return null;
  const facts = delegate as Record<string, unknown>;
  if (typeof facts.taskId !== "string" || facts.taskId !== taskId) return null;

  const route = typeof facts.route === "object" && facts.route ? (facts.route as Record<string, unknown>) : {};
  const model = firstString(route.qualifiedId, route.model, meta.model);
  const childSessionId = safeString(facts.childSessionId);
  const status = typeof meta.status === "string" && KNOWN_STATUS.has(meta.status)
    ? meta.status
    : "unknown";
  const startedAt = isoTime(meta.startTime);
  const endedAt = isoTime(meta.endTime);

  return {
    taskId,
    kind: "delegate",
    name: displayName(meta.name, taskId),
    status: status === "running" && isUnverifiable(startedAt, now) ? "unknown" : status,
    ...(model ? { model } : {}),
    ...(childSessionId ? { childSessionId } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(endedAt ? { endedAt } : {}),
  };
}

/**
 * A run is still "running" only while its own start explains it. With no usable timestamp, or with
 * one older than any plausible run, the plugin that would clear it may be gone, so the row says
 * unknown rather than claiming live work.
 */
function isUnverifiable(startedAt: string | undefined, now: number): boolean {
  if (!startedAt) return true;
  return now - Date.parse(startedAt) > STALE_RUNNING_MS;
}

function firstString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    const text = safeString(value);
    if (text) return text;
  }
  return undefined;
}

function safeString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_NAME_LENGTH ? trimmed : undefined;
}

function displayName(value: unknown, fallback: string): string {
  const text = safeString(value);
  return text ?? fallback;
}

function isoTime(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const date = new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms) || ms < 1_000_000_000_000 || ms > 4_102_444_800_000) return undefined;
  return date.toISOString();
}
