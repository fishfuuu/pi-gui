import type { ExtensionCard } from "@pi-gui/session-driver";
import type { DisplayTimelineItem, TimelineWorkGroup } from "../../../contracts/timeline-types";

export interface ReadingAnchor {
  readonly rowId: string;
  readonly offsetWithinRow: number;
}
export type TimelinePosition =
  { readonly kind: "following" } | { readonly kind: "reading"; readonly anchor: ReadingAnchor };
export interface TimelineRow {
  readonly item: DisplayTimelineItem;
  readonly top: number;
  readonly height: number;
}
export const TIMELINE_GAP = 16;
export const TIMELINE_OVERSCAN = 720;

export function estimateRowHeight(item: DisplayTimelineItem, width: number): number {
  switch (item.kind) {
    case "turn-marker":
    case "working":
      return 32;
    case "turn-changes":
      return 74 + Math.min(item.turn.files.length, 6) * 36;
    case "message":
      return 48 + textLines(item.text, width) * 24 + (item.attachments?.length ? 160 : 0);
    case "custom":
      return 66 + textLines(item.text, width) * 24;
    case "card": {
      const bodyRows = item.card.rows.length + item.card.actions.length;
      return 50 + (bodyRows ? 12 + bodyRows * 34 : 0);
    }
    case "tool":
      return 52;
    case "summary":
      return item.presentation === "divider" ? 44 : 38;
    case "activity":
      return 38;
    // A group is a bounded window: the header when it runs live, and at most the scroll cap.
    case "work-group":
      return (item.running ? 20 : 0) + Math.min(item.items.length * 44, 320) + 4;
    default:
      return unhandledKind(item, 38);
  }
}

function textLines(text: string, width: number): number {
  const charactersPerLine = Math.max(20, Math.floor((width || 700) / 8));
  return text
    .split("\n")
    .reduce((count, line) => count + Math.max(1, Math.ceil(line.length / charactersPerLine)), 0);
}

function unhandledKind<T>(_item: never, fallback: T): T {
  return fallback;
}

export interface RowEstimate {
  readonly item: DisplayTimelineItem;
  readonly width: number;
  readonly height: number;
}
export function sameRowContent(a: DisplayTimelineItem, b: DisplayTimelineItem): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "message":
      return b.kind === a.kind && a.text === b.text && a.attachments === b.attachments;
    case "tool":
      return (
        b.kind === a.kind &&
        a.status === b.status &&
        a.detail === b.detail &&
        a.label === b.label &&
        a.metadata === b.metadata
      );
    case "summary":
      return b.kind === a.kind && a.label === b.label && a.presentation === b.presentation;
    case "activity":
      return b.kind === a.kind && a.label === b.label && a.detail === b.detail;
    case "custom":
      return b.kind === a.kind && a.customType === b.customType && a.text === b.text;
    case "card":
      return b.kind === a.kind && sameCard(a.card, b.card);
    // A captured turn's marker and file list never change once drawn.
    case "turn-marker":
    case "turn-changes":
      return true;
    // The elapsed time ticks but never changes the line's height.
    case "working":
      return true;
    case "work-group":
      return b.kind === a.kind && sameWorkGroup(a, b);
    default:
      return unhandledKind(a, false);
  }
}

/**
 * Two renderings of the same collapsed group. Grouping rebuilds the rows array on every transcript
 * update, so identity says nothing; what changes a drawn row is its status and its derived strings.
 */
export function sameWorkGroup(a: TimelineWorkGroup, b: TimelineWorkGroup): boolean {
  if (a.running !== b.running || a.items.length !== b.items.length) return false;
  return a.items.every((row, index) => {
    const other = b.items[index];
    if (!other || row.kind !== other.kind) return false;
    if (row.kind === "tool" && other.kind === "tool") {
      return (
        row.status === other.status &&
        row.label === other.label &&
        row.detail === other.detail &&
        row.metadata === other.metadata
      );
    }
    if (row.kind === "activity" && other.kind === "activity") {
      return row.label === other.label && row.detail === other.detail;
    }
    return true;
  });
}

function sameCard(a: ExtensionCard, b: ExtensionCard): boolean {
  // Cards are small plain data parsed in one fixed field order, so this compares every field.
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function layoutRows(
  items: readonly DisplayTimelineItem[],
  heights: ReadonlyMap<string, number>,
  width: number,
  estimates: Map<string, RowEstimate> = new Map(),
): readonly TimelineRow[] {
  let top = 0;
  return items.map((item) => {
    const cached = estimates.get(item.id);
    const estimate =
      cached && cached.width === width && sameRowContent(cached.item, item)
        ? cached.height
        : estimateRowHeight(item, width);
    estimates.set(item.id, { item, width, height: estimate });
    const height = heights.get(item.id) ?? estimate;
    const row = { item, top, height };
    top += height + TIMELINE_GAP;
    return row;
  });
}
export function totalRowHeight(rows: readonly TimelineRow[]): number {
  const last = rows.at(-1);
  return last ? last.top + last.height : 0;
}
export function anchorAt(rows: readonly TimelineRow[], top: number): ReadingAnchor | null {
  const row = rows.find((candidate) => candidate.top + candidate.height > top) ?? rows.at(-1);
  return row ? { rowId: row.item.id, offsetWithinRow: top - row.top } : null;
}
export function resolveAnchor(rows: readonly TimelineRow[], anchor: ReadingAnchor): number | null {
  const row = rows.find((candidate) => candidate.item.id === anchor.rowId);
  return row ? Math.max(0, row.top + Math.min(anchor.offsetWithinRow, row.height)) : null;
}
export function recoverAnchor(
  rows: readonly TimelineRow[],
  previous: readonly TimelineRow[],
  anchor: ReadingAnchor,
): ReadingAnchor | null {
  if (rows.some((row) => row.item.id === anchor.rowId)) return anchor;
  const ids = new Set(rows.map((row) => row.item.id));
  const index = previous.findIndex((row) => row.item.id === anchor.rowId);
  const neighbor =
    previous
      .slice(0, index)
      .reverse()
      .find((row) => ids.has(row.item.id)) ??
    previous.slice(index + 1).find((row) => ids.has(row.item.id)) ??
    rows[0];
  return neighbor ? { rowId: neighbor.item.id, offsetWithinRow: 0 } : null;
}
export function visibleRows(
  rows: readonly TimelineRow[],
  top: number,
  height: number,
): readonly TimelineRow[] {
  return rows.filter(
    (row) =>
      row.top + row.height >= top - TIMELINE_OVERSCAN &&
      row.top <= top + height + TIMELINE_OVERSCAN,
  );
}

/** Preserve native motion that arrived before its scroll event reached React. */
export function compensateAnchorShift(
  actualTop: number,
  previousAnchorTop: number,
  nextAnchorTop: number,
  maximum: number,
): number {
  const clamp = (top: number) => Math.max(0, Math.min(maximum, top));
  const pendingNativeDelta = actualTop - clamp(previousAnchorTop);
  return clamp(nextAnchorTop + pendingNativeDelta);
}
