import { expect, test } from "@playwright/test";
import type {
  DisplayTimelineItem,
  TimelineToolCall,
  TimelineTranscriptItem,
  TimelineWorkGroup,
} from "../../contracts/timeline-types";
import { runningBackgroundCalls } from "../../src/features/conversation/running-tool-calls";
import { buildDisplayTimelineItems } from "../../src/features/conversation/timeline-turns";

const user = (id: string, at: string): TimelineTranscriptItem => ({
  kind: "message",
  id,
  sourceMessageId: id,
  role: "user",
  text: id,
  createdAt: at,
});

const tool = (
  id: string,
  at: string,
  toolName: string,
  status: TimelineToolCall["status"],
): TimelineTranscriptItem => ({
  kind: "tool",
  id,
  callId: id,
  toolName,
  status,
  label: `${toolName}: ${id}`,
  createdAt: at,
});

test.describe("running background calls", () => {
  test("counts a running background tool even when it is collapsed into a group", () => {
    const items = buildDisplayTimelineItems([
      user("u1", "2026-11-26T00:00:00Z"),
      tool("t1", "2026-11-26T00:00:01Z", "bash", "success"),
      tool("t2", "2026-11-26T00:00:02Z", "bg_run", "running"),
      tool("t3", "2026-11-26T00:00:03Z", "bash", "success"),
    ]);

    const groups = items.filter((item): item is TimelineWorkGroup => item.kind === "work-group");
    expect(groups).toHaveLength(1);

    const running = runningBackgroundCalls(items);
    expect(running.map((call) => call.id)).toEqual(["t2"]);
  });

  test("ignores finished background calls and foreground tools", () => {
    const items: DisplayTimelineItem[] = [
      tool("a", "2026-11-26T00:00:00Z", "bg_run", "success"),
      tool("b", "2026-11-26T00:00:01Z", "bg_logs", "running"),
      tool("c", "2026-11-26T00:00:02Z", "bash", "running"),
      tool("d", "2026-11-26T00:00:03Z", "fusion_investigate", "running"),
    ];

    expect(runningBackgroundCalls(items).map((call) => call.id)).toEqual(["d"]);
  });
});
