import { expect, test } from "@playwright/test";
import type { TimelineToolCall } from "../../contracts/timeline-types";
import {
  formatWorkedDuration,
  workGroupHeader,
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
  test("counts settled rows and reports no elapsed time", () => {
    const rows = [
      tool("t1", "2026-11-26T00:00:00Z"),
      tool("t2", "2026-11-26T00:00:05Z"),
      tool("t3", "2026-11-26T00:00:12Z"),
    ];

    // The turn marker owns the duration; a collapsed run only says how much work it hides.
    expect(workGroupHeader(rows)).toEqual({ label: "3 actions" });
    expect(workGroupHeader([rows[0]!])).toEqual({ label: "1 action" });
  });

  test("while running, names the state and the current action without a ticking clock", () => {
    const rows = [
      tool("t1", "2026-11-26T00:00:00Z", "Background Run: pytest"),
      tool("t2", "2026-11-26T00:00:05Z", "Background Logs: pytest"),
    ];

    expect(workGroupHeader(rows, { runningLabel: "Working" })).toEqual({
      label: "Working",
      detail: "Background Logs: pytest",
    });
  });
});

test("durations read the way the turn marker reads them", () => {
  expect(formatWorkedDuration(1_000)).toBe("1s");
  expect(formatWorkedDuration(45_000)).toBe("45s");
  expect(formatWorkedDuration(125_000)).toBe("2m 5s");
  expect(formatWorkedDuration(120_000)).toBe("2m");
  expect(formatWorkedDuration(3_780_000)).toBe("1h 3m");
});
