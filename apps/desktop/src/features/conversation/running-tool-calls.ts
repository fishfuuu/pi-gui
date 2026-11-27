import type { DisplayTimelineItem, TimelineToolCall } from "../../../contracts/timeline-types";

/**
 * Tools that hand work to another process and return long before it finishes. A running call is the
 * honest signal that something is still going in the background; the tool's own row is too easy to
 * scroll past, and a finished run leaves no trace at all.
 */
const BACKGROUND_TOOL_NAMES = new Set(["bg_run", "bg_delegate", "bg_run_pi_attested"]);
const BACKGROUND_TOOL_PREFIXES = ["fusion_"];

export function isBackgroundTool(name: string): boolean {
  return (
    BACKGROUND_TOOL_NAMES.has(name) || BACKGROUND_TOOL_PREFIXES.some((p) => name.startsWith(p))
  );
}

function collectToolCalls(items: readonly DisplayTimelineItem[], out: TimelineToolCall[]): void {
  for (const item of items) {
    if (item.kind === "tool") out.push(item);
    // A collapsed run hides its rows inside the group; the badge still has to see them.
    else if (item.kind === "work-group") out.push(...item.items.filter(isToolRow));
  }
}

function isToolRow(row: { kind: string }): row is TimelineToolCall {
  return row.kind === "tool";
}

/** Background calls the agent started and has not seen finish, newest last. */
export function runningBackgroundCalls(items: readonly DisplayTimelineItem[]): TimelineToolCall[] {
  const calls: TimelineToolCall[] = [];
  collectToolCalls(items, calls);
  return calls.filter((call) => call.status === "running" && isBackgroundTool(call.toolName));
}
