import { expect, test } from "@playwright/test";
import type { TimelineToolCall } from "../../contracts/timeline-types";
import {
  formatWorkedDuration,
  workGroupHeader,
  workGroupSpanMs,
} from "../../src/features/conversation/work-group-label";

const tool = (id: string, at: string, label = id): TimelineToolCall => ({
  kind: "tool",
  id,
  callId: id,
  toolName: "bash",
  status: "success",
  label,
  createdAt: at,
});

test.describe("work group header", () => {
  test("counts settled rows and reports the span they cover", () => {
    const rows = [
      tool("t1", "2026-11-26T00:00:00Z"),
      tool("t2", "2026-11-26T00:00:05Z"),
      tool("t3", "2026-11-26T00:00:12Z"),
    ];

    expect(workGroupSpanMs(rows)).toBe(12_000);
    expect(workGroupHeader(rows)).toEqual({ label: "3 actions", detail: "12s" });
  });

  test("a single row still reads as one action and hides a sub-second span", () => {
    const rows = [tool("t1", "2026-11-26T00:00:00Z"), tool("t2", "2026-11-26T00:00:00.400Z")];

    expect(workGroupHeader([rows[0]!])).toEqual({ label: "1 action", detail: undefined });
    expect(workGroupHeader(rows)).toEqual({ label: "2 actions", detail: undefined });
  });

  test("while running, names the live elapsed time and the current action", () => {
    const rows = [
      tool("t1", "2026-11-26T00:00:00Z", "Background Run: pytest"),
      tool("t2", "2026-11-26T00:00:05Z", "Background Logs: pytest"),
    ];

    expect(workGroupHeader(rows, { runningLabel: "Working for 1m 4s" })).toEqual({
      label: "Working for 1m 4s",
      detail: "Background Logs: pytest",
    });
  });

  test("unparsable timestamps never fabricate a span", () => {
    const rows = [tool("t1", "not-a-date"), tool("t2", "also-not-a-date")];

    expect(workGroupSpanMs(rows)).toBe(0);
    expect(workGroupHeader(rows).detail).toBeUndefined();
  });
});

test("durations read the way the turn marker reads them", () => {
  expect(formatWorkedDuration(1_000)).toBe("1s");
  expect(formatWorkedDuration(45_000)).toBe("45s");
  expect(formatWorkedDuration(125_000)).toBe("2m 5s");
  expect(formatWorkedDuration(120_000)).toBe("2m");
  expect(formatWorkedDuration(3_780_000)).toBe("1h 3m");
});
