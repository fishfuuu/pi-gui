import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { AUDIT_MAX_BYTES, createAuditLog } from "../../electron/remote/mobile-audit";

test("writes privately, and rotates instead of growing without limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mobile-audit-"));
  const path = join(dir, "mobile-audit.log");

  const log = createAuditLog(path);
  log.append("2026-11-28T10:00:00.000Z loopback message s1 12B\n");
  await log.flush();
  expect(await readFile(path, "utf8")).toContain("message s1");
  expect((await stat(path)).mode & 0o777).toBe(0o600);

  // Pre-fill past the limit: the next line starts a fresh file and keeps the old one as .1
  await writeFile(path, "x".repeat(AUDIT_MAX_BYTES));
  log.append("after rotation\n");
  await log.flush();

  expect(await readFile(path, "utf8")).toBe("after rotation\n");
  expect((await stat(`${path}.1`)).size).toBe(AUDIT_MAX_BYTES);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});

test("keeps writing after a failure rather than going silent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mobile-audit-"));
  const path = join(dir, "nested", "mobile-audit.log");
  const log = createAuditLog(path);
  log.append("first\n");
  await log.flush();
  // The directory does not exist, so nothing is written; the queue must still accept more work.
  log.append("second\n");
  await expect(log.flush()).resolves.toBeUndefined();
  expect(log.failures().count).toBe(2);
  expect(log.failures().lastError).toBeTruthy();
});
