import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { listSubagentRuns, type SubagentIo } from "../../electron/subagents/subagent-runs";

const SESSION = "01a1fc0b-bdb3-7112-9e52-1a7069443d37";
const RUN_DIR = `${SESSION}-47386`;
const TASK = "d5c53942ebd62ac453c35ebd6d028faf8";

/** Producer-shaped delegate task meta, copied from a real `.pi/tasks/<run>/<id>.json`. */
function delegateMeta(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: TASK,
    name: "plan review",
    status: "completed",
    isAgent: true,
    startTime: 1_795_763_815_892,
    endTime: 1_795_763_958_749,
    pid: 1234,
    notifyOnCompletion: true,
    triggerOnCompletion: false,
    surviveReload: false,
    cwd: "/Users/fishfu/wealth-lab",
    delegate: {
      taskId: TASK,
      launchNonce: "b8b68dc75dfe169103829172f92f212c",
      artifactDir: `.pi/delegate/${RUN_DIR}/${TASK}`,
      artifactDirAbs: `/Users/fishfu/wealth-lab/.pi/delegate/${RUN_DIR}/${TASK}`,
      seedSha256: "bcc0a478",
      childSessionId: "delegate-97c059e6766e52ad63047e2c5a0b3495",
      route: { provider: "magpie", model: "codex/gpt-6.2-sol", qualifiedId: "magpie/codex/gpt-6.2-sol" },
    },
    ...over,
  };
}

/** Producer-shaped shell task meta: an agent-ish task that is not a delegate. */
function shellMeta(id: string): Record<string, unknown> {
  return {
    id,
    name: "probe",
    status: "completed",
    isAgent: false,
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
  await mkdir(join(pi, "tasks", "othersession-1"), { recursive: true });
  return pi;
}

async function seed(pi: string, id: string, meta: unknown, runDir = RUN_DIR): Promise<void> {
  await writeFile(join(pi, "tasks", runDir, `${id}.json`), JSON.stringify(meta));
}

test.describe("subagent run listing", () => {
  test("reads name, status, model and child session from the task metadata", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta());

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION });

    expect(listing.runs).toHaveLength(1);
    expect(listing.runs[0]).toEqual({
      taskId: TASK,
      name: "plan review",
      status: "completed",
      model: "magpie/codex/gpt-6.2-sol",
      childSessionId: "delegate-97c059e6766e52ad63047e2c5a0b3495",
      startedAt: new Date(1_795_763_815_892).toISOString(),
      endedAt: new Date(1_795_763_958_749).toISOString(),
    });
  });

  test("only delegate tasks count: shell tasks, mismatched and corrupt metadata are skipped", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta());
    await seed(pi, "aaa111", shellMeta("aaa111"));
    await seed(pi, "bbb222", delegateMeta({ id: "bbb222", delegate: { taskId: "different" } }));
    await writeFile(join(pi, "tasks", RUN_DIR, "ccc333.json"), "{not json");
    await seed(pi, "ddd444", delegateMeta({ id: "ddd444" }), "othersession-1");

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION });

    expect(listing.runs.map((run) => run.taskId)).toEqual([TASK]);
  });

  test("sorts newest first, caps the list and reports that the scan stopped early", async () => {
    const pi = await fixture();
    await seed(pi, "old1", delegateMeta({ id: "old1", startTime: 1_795_760_000_000 }));
    await seed(pi, "new1", delegateMeta({ id: "new1", startTime: 1_795_769_000_000 }));
    await seed(pi, "mid1", delegateMeta({ id: "mid1", startTime: 1_795_765_000_000 }));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, maxRuns: 2 });

    expect(listing.runs.map((run) => run.taskId)).toEqual(["new1", "mid1"]);
    expect(listing.scanTruncated).toBe(true);
  });

  test("a running delegate whose metadata has gone quiet is reported as unknown", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta({ status: "running", endTime: undefined, startTime: 1 }));

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION });

    expect(listing.runs[0]?.status).toBe("unknown");
  });

  test("a malformed session id performs no filesystem operation", async () => {
    const pi = await fixture();
    const calls: string[] = [];
    const io: SubagentIo = {
      readFile: async (...args) => {
        calls.push("readFile");
        return (await import("node:fs/promises")).readFile(...args);
      },
      readdir: async (...args) => {
        calls.push("readdir");
        return (await import("node:fs/promises")).readdir(...args);
      },
      stat: async (...args) => {
        calls.push("stat");
        return (await import("node:fs/promises")).stat(...args);
      },
    };

    for (const sessionId of ["", "..", "../x", "a/b", "a\\b", "/etc", "  "]) {
      const listing = await listSubagentRuns({ piDir: pi, sessionId, io });
      expect(listing).toEqual({ runs: [], scanTruncated: false });
    }
    expect(calls).toEqual([]);
  });

  test("an oversized metadata file is skipped and exposes no absolute path", async () => {
    const pi = await fixture();
    await seed(pi, TASK, delegateMeta());
    const huge = delegateMeta({ id: "huge1", name: "x".repeat(400_000) });
    await seed(pi, "huge1", huge);

    const listing = await listSubagentRuns({ piDir: pi, sessionId: SESSION, maxMetadataBytes: 262_144 });

    expect(listing.runs.map((run) => run.taskId)).toEqual([TASK]);
    expect(JSON.stringify(listing)).not.toContain("/Users/");
  });
});
