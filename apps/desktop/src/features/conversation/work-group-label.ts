import type { TimelineActivity, TimelineToolCall } from "../../../contracts/timeline-types";

type WorkRow = TimelineToolCall | TimelineActivity;

/** A group's header copy: the running line while it works, otherwise a count plus its span. */
export interface WorkGroupHeader {
  readonly label: string;
  readonly detail?: string;
}

export function workGroupHeader(
  rows: readonly WorkRow[],
  options: { readonly runningLabel?: string } = {},
): WorkGroupHeader {
  const count = rows.length;
  if (options.runningLabel !== undefined) {
    // While the turn runs, name the action that is happening now instead of counting past ones.
    const current = rows.at(-1);
    return { label: options.runningLabel, detail: current ? describeRow(current) : undefined };
  }
  const spanMs = workGroupSpanMs(rows);
  return {
    label: count === 1 ? "1 action" : `${count} actions`,
    detail: spanMs >= 1_000 ? formatWorkedDuration(spanMs) : undefined,
  };
}

/** Wall-clock span the rows cover, from the first row's timestamp to the last one's. */
export function workGroupSpanMs(rows: readonly WorkRow[]): number {
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return 0;
  const start = Date.parse(first.createdAt);
  const end = Date.parse(last.createdAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return 0;
  return end - start;
}

function describeRow(row: WorkRow): string {
  return row.kind === "tool" ? row.label : row.detail ? `${row.label} ${row.detail}` : row.label;
}

export function formatWorkedDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}
