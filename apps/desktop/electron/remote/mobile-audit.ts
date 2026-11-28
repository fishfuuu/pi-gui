import { appendFile, chmod, rename, rm, stat } from "node:fs/promises";

/**
 * The audit log says what the phone did, never what it said, and it cannot grow without limit.
 *
 * Rotation is size based rather than time based: a phone left connected all day should not produce a
 * file nobody can read. The newest file is always the plain name.
 */
export interface AuditLog {
  append(line: string): void;
  /** Resolves once queued lines are attempted; a failed write never wedges the queue. */
  flush(): Promise<void>;
  /** How many lines could not be written; the last error's message is kept for the caller. */
  failures(): { readonly count: number; readonly lastError?: string };
}

export const AUDIT_MAX_BYTES = 1024 * 1024;
export const AUDIT_KEEP = 3;

export function createAuditLog(path: string): AuditLog {
  let queued: Promise<void> = Promise.resolve();
  let failureCount = 0;
  let lastError: string | undefined;

  async function rotateIfNeeded(): Promise<void> {
    const size = await stat(path).then(
      (info) => info.size,
      () => 0,
    );
    if (size < AUDIT_MAX_BYTES) return;
    // Drop the oldest, shift the rest, then start a fresh file.
    await rm(`${path}.${AUDIT_KEEP}`, { force: true });
    for (let index = AUDIT_KEEP - 1; index >= 1; index -= 1) {
      await rename(`${path}.${index}`, `${path}.${index + 1}`).catch(() => undefined);
    }
    await rename(path, `${path}.1`).catch(() => undefined);
  }

  async function write(line: string): Promise<void> {
    await rotateIfNeeded();
    // 0600 from the first byte: the log names sessions and times, so it stays private.
    await appendFile(path, line, { mode: 0o600 });
    await chmod(path, 0o600).catch(() => undefined);
  }

  function attempt(line: string): Promise<void> {
    return write(line).catch((error: unknown) => {
      failureCount += 1;
      lastError = error instanceof Error ? error.message : String(error);
    });
  }

  return {
    append(line) {
      queued = queued.then(
        () => attempt(line),
        () => attempt(line),
      );
    },
    flush: () => queued,
    failures: () => ({ count: failureCount, ...(lastError ? { lastError } : {}) }),
  };
}
