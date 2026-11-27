import { expect, test } from "@playwright/test";
import type {
  DisplayTimelineItem,
  TimelineTranscriptItem,
  TimelineWorkGroup,
} from "../../contracts/timeline-types";
import {
  buildDisplayTimelineItems,
  turnCopies,
} from "../../src/features/conversation/timeline-turns";

const user = (id: string, at: string): TimelineTranscriptItem => ({
  kind: "message",
  id,
  sourceMessageId: id,
  role: "user",
  text: id,
  createdAt: at,
});

const reply = (id: string, at: string): TimelineTranscriptItem => ({
  kind: "message",
  id,
  sourceMessageId: id,
  role: "assistant",
  text: id,
  createdAt: at,
});

const tool = (id: string, at: string): TimelineTranscriptItem => ({
  kind: "tool",
  id,
  callId: id,
  toolName: "bash",
  status: "success",
  label: id,
  createdAt: at,
});

function workGroups(items: readonly DisplayTimelineItem[]): TimelineWorkGroup[] {
  return items.filter((item): item is TimelineWorkGroup => item.kind === "work-group");
}

test.describe("timeline work groups", () => {
  test("collapses a run of tool rows into one group", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z"),
      tool("t2", "2026-11-26T00:00:02Z"),
      tool("t3", "2026-11-26T00:00:03Z"),
      reply("a1", "2026-11-26T00:00:09Z"),
    ]);

    const groups = workGroups(items);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items.map((row) => row.id)).toEqual(["t1", "t2", "t3"]);
    expect(groups[0]?.startedAt).toBe("2026-11-26T00:00:01Z");
    // The individual rows are gone from the top level; the settled group carries no live header.
    expect(items.filter((item) => item.kind === "tool")).toHaveLength(0);
    expect(groups[0]?.running).toBeUndefined();
  });

  test("leaves a single tool row on its own", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z"),
      reply("a1", "2026-11-26T00:00:05Z"),
    ]);

    expect(workGroups(items)).toHaveLength(0);
    expect(items.filter((item) => item.kind === "tool")).toHaveLength(1);
  });

  test("does not group across a reply", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z"),
      tool("t2", "2026-11-26T00:00:02Z"),
      reply("a1", "2026-11-26T00:00:03Z"),
      tool("t3", "2026-11-26T00:00:04Z"),
      tool("t4", "2026-11-26T00:00:05Z"),
    ]);

    const groups = workGroups(items);
    expect(groups.map((group) => group.items.map((row) => row.id))).toEqual([
      ["t1", "t2"],
      ["t3", "t4"],
    ]);
  });

  test("marks only the trailing group as running", () => {
    const items = buildDisplayTimelineItems(
      [
        user("u1", "2026-11-26T00:00:00Z"),
        tool("t1", "2026-11-26T00:00:01Z"),
        tool("t2", "2026-11-26T00:00:02Z"),
        reply("a1", "2026-11-26T00:00:03Z"),
        tool("t3", "2026-11-26T00:00:04Z"),
        tool("t4", "2026-11-26T00:00:05Z"),
      ],
      { lastTurnRunning: true, runningSince: "2026-11-26T00:00:04Z" },
    );

    const groups = workGroups(items);
    expect(groups[0]?.running).toBeUndefined();
    expect(groups[1]?.running).toBe(true);
    // The working line still closes the timeline under the group it belongs to.
    expect(items.at(-1)?.kind).toBe("working");
  });
});

test.describe("turn copies", () => {
  test("the closing reply carries the turn's whole answer, in order", () => {
    const copies = turnCopies([
      user("u1", "2026-11-26T00:00:00Z"),
      reply("a1", "2026-11-26T00:00:02Z"),
      tool("t1", "2026-11-26T00:00:03Z"),
      reply("a2", "2026-11-26T00:00:05Z"),
      user("u2", "2026-11-26T00:00:09Z"),
      reply("a3", "2026-11-26T00:00:11Z"),
    ]);

    // `reply()` uses the id as its text, so the join is visible.
    expect([...copies.keys()].sort()).toEqual(["a2", "a3"]);
    expect(copies.get("a2")).toBe("a1\n\na2");
    expect(copies.get("a3")).toBe("a3");
  });

  test("a turn with no reply has nothing to copy and the trailing turn still counts", () => {
    const copies = turnCopies([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z"),
      user("u2", "2026-11-26T00:00:02Z"),
      reply("a2", "2026-11-26T00:00:03Z"),
    ]);

    expect([...copies.keys()]).toEqual(["a2"]);
  });

  test("blank assistant text never lands in the copy", () => {
    const blank = { ...reply("a1", "2026-11-26T00:00:02Z"), text: "   " };
    const copies = turnCopies([
      user("u1", "2026-11-26T00:00:00Z"),
      blank,
      reply("a2", "2026-11-26T00:00:05Z"),
    ]);

    expect(copies.get("a2")).toBe("a2");
  });
});

const notification = (id: string, status: string): TimelineTranscriptItem => ({
  kind: "custom",
  id,
  customType: "background-task-notification",
  text: `<background-task-notification>\n  <task-id>${id}</task-id>\n  <task-name>${id}</task-name>\n  <status>${status}</status>\n</background-task-notification>`,
  createdAt: "2026-11-26T00:00:04Z",
});

test.describe("background task notices", () => {
  test("a finished run never reaches the transcript", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      notification("n1", "completed"),
      reply("a1", "2026-11-26T00:00:05Z"),
    ]);

    expect(items.some((item) => item.kind === "custom")).toBe(false);
  });

  test("a failed run keeps its one row", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      notification("n1", "failed"),
      reply("a1", "2026-11-26T00:00:05Z"),
    ]);

    expect(items.filter((item) => item.kind === "custom").map((item) => item.id)).toEqual(["n1"]);
  });
});

const filler = (id: string, at: string, text = "。"): TimelineTranscriptItem => ({
  kind: "message",
  id,
  sourceMessageId: id,
  role: "assistant",
  text,
  createdAt: at,
});

test.describe("filler replies", () => {
  test("a lone period neither renders nor splits the work rows", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z"),
      filler("f1", "2026-11-26T00:00:02Z"),
      tool("t2", "2026-11-26T00:00:03Z"),
      filler("f2", "2026-11-26T00:00:04Z", "."),
      tool("t3", "2026-11-26T00:00:05Z"),
      reply("a1", "2026-11-26T00:00:09Z"),
    ]);

    const groups = workGroups(items);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items.map((row) => row.id)).toEqual(["t1", "t2", "t3"]);
    expect(items.some((item) => item.kind === "message" && item.id.startsWith("f"))).toBe(false);
  });

  test("a short real reply is not mistaken for filler", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z"),
      filler("ok", "2026-11-26T00:00:02Z", "OK"),
      reply("a1", "2026-11-26T00:00:09Z"),
    ]);

    expect(items.some((item) => item.kind === "message" && item.id === "ok")).toBe(true);
    expect(workGroups(items)).toHaveLength(0);
  });

  test("copying a turn leaves the filler out", () => {
    const copies = turnCopies([
      user("u1", "2026-11-26T00:00:00Z"),
      filler("f1", "2026-11-26T00:00:01Z"),
      reply("a1", "2026-11-26T00:00:02Z"),
      reply("a2", "2026-11-26T00:00:03Z"),
    ]);

    expect(copies.get("a2")).toBe("a1\n\na2");
  });
});
