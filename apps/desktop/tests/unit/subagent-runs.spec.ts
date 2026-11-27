import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  defaultSubagentIo,
  listSubagentRuns,
  type SubagentIo,
} from "../../electron/subagents/subagent-runs";

const SESSION = "01a1fc0b-bdb3-7112-9e52-1a7069443d37";
const OTHER_SESSION = "01a211c3-d9fd-7102-8c34-4012a75ae8c7";
const RUN_DIR = `${SESSION}-47386`;
const TASK = "d5c53942ebd62ac453c35ebd6d028faf8";
const NOW = 1_795_770_000_000;

/** A delegate record exactly as the plugin writes it: id, delegate.taskId and filename agree. */
function delegateMeta(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: "plan review",
    status: "completed",
    isAgent: true,
    startTime: 1_795_763_815_892,
    endTime: 1_795_763_958_749,
    pid: 1234,
    cwd: "/Users/fishfu/wealth-lab",
    model: "codex/gpt-6.2-sol",
    delegate: {
      taskId: id,
      launchNonce: "b8b68dc75dfe169103829172f92f212c",
      artifactDir: `.pi/delegate/${RUN_DIR}/${id}`,
      artifactDirAbs: `/Users/fishfu/wealth-lab/.pi/delegate/${RUN_DIR}/${id}`,
      seedSha256: "bcc0a478",
      childSessionId: "delegate-97c059e6766e52ad63047e2c5a0b3495",
      route: {
        provider: "magpie",
        model: "codex/gpt-6.2-sol",
        qualifiedId: "magpie/codex/gpt-6.2-sol",
      },
    },
    ...over,
  };
}

/** A shell record: a background task that is not a delegate. */
function shellMeta(id: string, isAgent = false): Record<string, unknown> {
  return {
    id,
    name: "probe",
    status: "completed",
    isAgent,
    startTime: 1_795_763_900_000,
    endTime: 1_795_763_960_000,
    command: "sleep 0.2; echo ok",
    outputPath: `.pi/tasks/${RUN_DIR}/${id}.output`,
  };
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "subagent-runs-"));
  const pi = join(root, ".pi");
  await mkdir(join(pi, "tasks", RUN_DIR), { recursive: true });
  return pi;
}

async function seed(
  pi: string,
  id: string,
  meta: unknown,
  runDir = RUN_DIR,
): Promise<void> {
  await mkdir(join(pi, "tasks", runDir), { recursive: true });
  await writeFile(join(pi, "tasks", runDir, `${id}.json`), JSON.stringify(meta));
}

/** Counts every filesystem touch so a rejected request can prove it read nothing. */
function instrumented(): { io: SubagentIo; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    io: {
      readdir: async (path) => {
        calls.push("readdir");
        return defaultSubagentIo.readdir(path);
      },
      lstat: async (path) => {
        calls.push("lstat");
        return defaultSubagentIo.lstat(path);
      },
      openReadOnly: async (path) => {
        calls.push("open");
        return defaultSubagentIo.openReadOnly(path);
      },
    },
  };
}

test.describe("subagent run listing", () => {
  test("projects name, status, model and child session from the delegate record", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta(TASK));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, now: NOW });

    expect(listing.runs).toHaveLength(1);
    expect(listing.runs[0]).toEqual({
      taskId: TASK,
      kind: "delegate",
      name: "plan review",
      status: "completed",
      model: "magpie/codex/gpt-6.2-sol",
      childSessionId: "delegate-97c059e6766e52ad63047e2c5a0b3495",
      startedAt: new Date(1_795_763_815_892).toISOString(),
      endedAt: new Date(1_795_763_958_749).toISOString(),
    });
    expect(listing.scanTruncated).toBe(false);
  });

  test("separates shell runs from delegates and drops what it cannot classify", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta(TASK));
    // A real delegate of another session, with a self-consistent id and delegate.taskId.
    await seed(pi, "aa11bb", delegateMeta("aa11bb"), `${OTHER_SESSION}-99`);
    // A shell task in this session, with isAgent true: classification cannot lean on that flag.
    await seed(pi, "bb22cc", shellMeta("bb22cc", true));
    // A record whose delegate points at a different task.
    await seed(pi, "cc33dd", delegateMeta("cc33dd", { delegate: { taskId: "dd44ee" } }));
    // A directory that only looks like this session's run directory.
    await seed(pi, "ee55ff", delegateMeta("ee55ff"), `${SESSION}x-47386`);
    await writeFile(join(pi, "tasks", RUN_DIR, "ff66aa.json"), "{not json");

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, now: NOW });

    // Newest first: the shell run started after the delegate.
    expect(listing.runs.map((run) => [run.taskId, run.kind])).toEqual([
      ["bb22cc", "shell"],
      [TASK, "delegate"],
    ]);
    // A record that is neither a delegate nor a shell task carries no usable meaning.
    expect(listing.runs.some((run) => run.taskId === "cc33dd")).toBe(false);
  });

  test("orders newest first, caps the list and reports the cut", async () => {
    const pi = await fixture();
    await seed(pi, "old111", delegateMeta("old111", { startTime: 1_795_760_000_000 }));
    await seed(pi, "new111", delegateMeta("new111", { startTime: 1_795_769_000_000 }));
    await seed(pi, "mid111", delegateMeta("mid111", { startTime: 1_795_765_000_000 }));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, maxRuns: 2, now: NOW });

    expect(listing.runs.map((run) => run.taskId)).toEqual(["new111", "mid111"]);
    expect(listing.scanTruncated).toBe(true);
  });

  test("a running delegate goes unknown only once its record is old, with a fresh control", async () => {
    const pi = await fixture();
    await seed(pi, "stale11", delegateMeta("stale11", { status: "running", endTime: undefined, startTime: 1 }));
    await seed(
      pi,
      "fresh11",
      delegateMeta("fresh11", { status: "running", endTime: undefined, startTime: NOW - 60_000 }),
    );
    await seed(pi, "weird11", delegateMeta("weird11", { status: "exploded", startTime: 1_795_760_000_000 }));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, now: NOW });
    const byId = new Map(listing.runs.map((run) => [run.taskId, run.status]));

    expect(byId.get("stale11")).toBe("unknown");
    expect(byId.get("fresh11")).toBe("running");
    expect(byId.get("weird11")).toBe("unknown");
  });

  test("a malformed session id touches no filesystem at all", async () => {
    const pi = await fixture();
    const { io, calls } = instrumented();

    for (const sessionId of ["", "..", "../x", "a/b", "a\\b", "/etc", "  "]) {
      const listing = await listSubagentRuns({ piDir: pi, sessionId, io, now: NOW });
      expect(listing).toEqual({ runs: [], scanTruncated: false });
    }
    expect(calls).toEqual([]);
  });

  test("an unknown but well-formed session id reads its own scope and finds nothing", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta(TASK));
    const { io, calls } = instrumented();

    const listing = await listSubagentRuns({
      piDir: pi,
      sessionId: "ffffffff-ffff-ffff-ffff-ffffffffffff",
      io,
      now: NOW,
    });

    expect(listing).toEqual({ runs: [], scanTruncated: false });
    // Discovery is scoped to this session: it reads the task index, never another session's record.
    expect(calls).toEqual(["readdir"]);
  });

  test("an oversize record is cut at the budget, and its neighbours still list", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta(TASK));
    const padding = "x".repeat(400_000);
    await seed(pi, "big111", delegateMeta("big111", { name: padding }));

    const { io, calls } = instrumented();
    const listing = await listSubagentRuns({
      piDir: pi,
      sessionId: SESSION,
      maxMetadataBytes: 65_536,
      io,
      now: NOW,
    });

    expect(listing.runs.map((run) => run.taskId)).toEqual([TASK]);
    expect(calls.filter((call) => call === "open")).toHaveLength(2);
    // No absolute path may reach the renderer.
    expect(JSON.stringify(listing)).not.toContain(pi);
    expect(JSON.stringify(listing)).not.toContain("/Users/");
  });

  test("a symlinked run directory is refused before its records are read", async () => {
    const pi = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "outside-run-"));
    await writeFile(
      join(outside, `${TASK}.json`),
      JSON.stringify(delegateMeta(TASK)),
    );
    await symlink(outside, join(pi, "tasks", "01a1fc0b-bdb3-7112-9e52-1a7069443d37-999"));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, now: NOW });

    expect(listing.runs).toEqual([]);
  });

  test("a symlinked record is refused even when the target is a valid delegate", async () => {
    const pi = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "outside-"));
    const target = join(outside, "record.json");
    await writeFile(target, JSON.stringify(delegateMeta("ab12cd")));
    await symlink(target, join(pi, "tasks", RUN_DIR, "ab12cd.json"));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, now: NOW });

    expect(listing.runs).toEqual([]);
  });
});
