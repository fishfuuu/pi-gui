import { mkdir, mkdtemp, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { readSubagentTranscript } from "../../electron/subagents/subagent-transcript";

const SESSION = "01a1fc0b-bdb3-7112-9e52-1a7069443d37";
const RUN = `${SESSION}-47386`;
const TASK = "d5c53942ebd62ac453c35ebd6d028faf8";
const CHILD = "delegate-97c059e6766e52ad63047e2c5a0b3495";

function record(role: string, text: string): string {
  return JSON.stringify({ type: "message", message: { role, content: [{ type: "text", text }] } });
}

async function seed(pi: string, lines: string[], child = CHILD): Promise<void> {
  const dir = join(pi, "delegate", RUN, TASK, "child-session");
  await mkdir(dir, { recursive: true });
  await writeFile(join(pi, "tasks", RUN, `${TASK}.json`), "{}").catch(() => undefined);
  await mkdir(join(pi, "tasks", RUN), { recursive: true });
  await writeFile(
    join(pi, "tasks", RUN, `${TASK}.json`),
    JSON.stringify({ id: TASK, delegate: { taskId: TASK, childSessionId: child } }),
  );
  await writeFile(join(dir, `2026-11-27T07-22-47-866Z_${child}.jsonl`), lines.join("\n") + "\n");
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "subagent-transcript-"));
  const pi = join(root, ".pi");
  await mkdir(pi, { recursive: true });
  return pi;
}

test.describe("subagent transcript", () => {
  test("reads the child's assistant text and leaves tool traffic out", async () => {
    const pi = await fixture();
    await seed(pi, [
      record("user", "review this"),
      JSON.stringify({ type: "tool", name: "bash", input: { command: "rm -rf /" } }),
      record("assistant", "第一条结论"),
      record("assistant", "第二条结论"),
    ]);

    const read = await readSubagentTranscript({ piDir: pi, sessionId: SESSION, taskId: TASK });

    expect(read.text).toBe("第一条结论\n\n第二条结论");
    expect(read.truncated).toBe(false);
    expect(read.text).not.toContain("rm -rf");
  });

  test("a tail read starts on a record boundary and keeps UTF-8 intact", async () => {
    const pi = await fixture();
    const filler = Array.from({ length: 4_000 }, (_, index) => record("assistant", `旧内容 ${index}`));
    await seed(pi, [...filler, record("assistant", "最后一条：评审通过 ✓")]);

    const read = await readSubagentTranscript({
      piDir: pi,
      sessionId: SESSION,
      taskId: TASK,
      maxBytes: 4_096,
    });

    expect(read.truncated).toBe(true);
    expect(read.text).not.toContain("\uFFFD");
    expect(read.text.endsWith("最后一条：评审通过 ✓")).toBe(true);
    expect(read.text.length).toBeLessThan(4_096);
  });

  test("an unfinished final record is not rendered as text", async () => {
    const pi = await fixture();
    const dir = join(pi, "delegate", RUN, TASK, "child-session");
    await mkdir(dir, { recursive: true });
    await mkdir(join(pi, "tasks", RUN), { recursive: true });
    await writeFile(
      join(pi, "tasks", RUN, `${TASK}.json`),
      JSON.stringify({ id: TASK, delegate: { taskId: TASK, childSessionId: CHILD } }),
    );
    const complete = record("assistant", "完整的一条");
    const half = JSON.stringify({
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "写到一半" }] },
    }).slice(0, -5);
    await writeFile(join(dir, `x_${CHILD}.jsonl`), complete + "\n" + half);

    const read = await readSubagentTranscript({ piDir: pi, sessionId: SESSION, taskId: TASK });

    expect(read.text).toBe("完整的一条");
  });

  test("refuses unknown, foreign and escaping identifiers without reading", async () => {
    const pi = await fixture();
    await seed(pi, [record("assistant", "hello")]);

    for (const taskId of ["", "..", "../../../../etc/passwd", "/etc/passwd", "a/../../b"]) {
      const read = await readSubagentTranscript({ piDir: pi, sessionId: SESSION, taskId });
      expect(read).toEqual({ text: "", truncated: false });
    }
    const other = await readSubagentTranscript({
      piDir: pi,
      sessionId: "01a211c3-d9fd-7102-8c34-4012a75ae8c7",
      taskId: TASK,
    });
    expect(other.text).toBe("");
  });

  test("a symlinked child session that leaves the pi dir is refused", async () => {
    const pi = await fixture();
    await seed(pi, [record("assistant", "inside")]);
    const outside = await mkdtemp(join(tmpdir(), "outside-"));
    await writeFile(join(outside, `x_${CHILD}.jsonl`), record("assistant", "secret") + "\n");
    const dir = join(pi, "delegate", RUN, TASK, "child-session");
    await rename(dir, `${dir}-real`);
    await symlink(outside, dir);

    const read = await readSubagentTranscript({ piDir: pi, sessionId: SESSION, taskId: TASK });

    expect(read.text).not.toContain("secret");
    expect(read.text).toBe("");
  });
});
