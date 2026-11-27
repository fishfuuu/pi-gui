import type { TurnChangeSummary } from "../../../contracts/review";
import {
  isBackgroundTaskNotification,
  summarizeBackgroundTaskNotification,
} from "./background-task-notification";
import type {
  DisplayTimelineItem,
  TimelineActivity,
  TimelineToolCall,
  TimelineTranscriptItem,
  TimelineTurnMarker,
  TimelineWorkGroup,
} from "../../../contracts/timeline-types";

const MIN_WORKED_DURATION_MS = 1_000;

/**
 * A model can emit a lone period between tool calls as a filler message. Rendered as a row it
 * becomes a stray dot; worse, it splits the run of work rows, so a turn that polled five times
 * draws five groups instead of one. A text block holding nothing but punctuation and whitespace
 * carries no meaning a reader can use, so it never reaches the timeline.
 */
const FILLER_ASSISTANT_TEXT = /^[\s.,，。·•…⋯;；:：!！?？_=*~'"`^|/\\—-]+$/u;

export function isFillerAssistantText(text: string): boolean {
  return text.length > 0 && FILLER_ASSISTANT_TEXT.test(text);
}

function keepsTranscriptItem(item: TimelineTranscriptItem): boolean {
  return !(
    item.kind === "message" &&
    item.role === "assistant" &&
    isFillerAssistantText(item.text)
  );
}

function isUserMessage(item: TimelineTranscriptItem | undefined): boolean {
  return item?.kind === "message" && item.role === "user";
}

/**
 * Insert "Worked for Ns" turn markers, derived purely from real message/tool
 * timestamps. A turn begins at a user message and runs until the next user
 * message; the marker sits directly above the turn's final assistant reply
 * (Codex-style), or at the end of the turn when it has no assistant reply, and
 * reports the elapsed time from the prompt to the last item of that turn.
 *
 * Durations are never fabricated: a marker is emitted only when the turn has
 * downstream work and both endpoints carry parseable timestamps spanning at
 * least one second. The turn still in progress gets no marker, since its final
 * reply is not known yet.
 *
 * Each captured turn that changed files gets a changes card at the end of that turn: after
 * the last transcript item of the turn and any rows that follow it, before the next user
 * message or extension message.
 *
 * While the last turn runs, a "Working" line is appended after everything else so it sits
 * where the newest output appears.
 */
export function buildDisplayTimelineItems(
  transcript: readonly TimelineTranscriptItem[],
  options: {
    readonly lastTurnRunning?: boolean;
    /** When the running turn started; shown as elapsed time on the "Working" line. */
    readonly runningSince?: string;
    readonly turnChanges?: readonly TurnChangeSummary[];
  } = {},
): readonly DisplayTimelineItem[] {
  return buildVisibleTimelineItems(transcript.filter(keepsTranscriptItem), options);
}

function buildVisibleTimelineItems(
  transcript: readonly TimelineTranscriptItem[],
  options: {
    readonly lastTurnRunning?: boolean;
    /** When the running turn started; shown as elapsed time on the "Working" line. */
    readonly runningSince?: string;
    readonly turnChanges?: readonly TurnChangeSummary[];
  } = {},
): readonly DisplayTimelineItem[] {
  // Marker to emit immediately before the transcript item at that index.
  // Index `transcript.length` means "after the last item".
  const markersBefore = new Map<number, TimelineTurnMarker>();

  for (let start = 0; start < transcript.length; start += 1) {
    const prompt = transcript[start];
    if (!prompt || !isUserMessage(prompt)) {
      continue;
    }

    let end = start + 1;
    while (end < transcript.length && !isUserMessage(transcript[end])) {
      end += 1;
    }
    if (end === transcript.length && options.lastTurnRunning) {
      break;
    }

    const startMs = Date.parse(prompt.createdAt);
    if (Number.isNaN(startMs)) {
      continue;
    }

    let endMs: number | null = null;
    let finalReplyIndex: number | null = null;
    for (let index = start + 1; index < end; index += 1) {
      const item = transcript[index];
      if (!item) {
        continue;
      }
      if (item.kind === "message" && item.role === "assistant") {
        finalReplyIndex = index;
      }
      // An extension can post into the thread long after the run settled, and a keyed card
      // carries its latest write's time; a message steered into the run is already covered
      // by the reply that follows it.
      if (item.kind === "custom" || item.kind === "card") {
        continue;
      }
      const itemMs = Date.parse(item.createdAt);
      if (!Number.isNaN(itemMs)) {
        endMs = endMs == null ? itemMs : Math.max(endMs, itemMs);
      }
    }

    if (endMs == null || endMs - startMs < MIN_WORKED_DURATION_MS) {
      continue;
    }

    markersBefore.set(finalReplyIndex ?? end, {
      kind: "turn-marker",
      id: `turn-marker:${prompt.id}`,
      durationMs: endMs - startMs,
    });
  }

  const cardsAfter = turnChangeCardPositions(transcript, options.turnChanges ?? []);
  if (markersBefore.size === 0 && cardsAfter.size === 0 && !options.lastTurnRunning) {
    return transcript;
  }

  const result: DisplayTimelineItem[] = [];
  for (let index = 0; index <= transcript.length; index += 1) {
    const marker = markersBefore.get(index);
    if (marker) {
      result.push(marker);
    }
    const item = transcript[index];
    if (item && keepsReportedRow(item)) {
      result.push(item);
    }
    for (const turn of cardsAfter.get(index) ?? []) {
      result.push({ kind: "turn-changes", id: `turn-changes:${turn.checkpointId}`, turn });
    }
  }
  const grouped = groupWorkRows(result, options.lastTurnRunning === true);
  if (options.lastTurnRunning) {
    grouped.push({ kind: "working", id: "working-indicator", startedAt: options.runningSince });
  }
  return grouped;
}

/**
 * One entry per turn, keyed by the reply that closes it, holding the turn's whole answer: every
 * assistant message in order, joined the way a reader would paste it. Only that reply shows the
 * action row, so it is the one place that can hand over the full answer instead of one paragraph.
 */
export function turnCopies(
  transcript: readonly TimelineTranscriptItem[],
): ReadonlyMap<string, string> {
  const copies = new Map<string, string>();
  let turnStart = 0;
  for (let index = 0; index <= transcript.length; index += 1) {
    const item = transcript[index];
    if (index < transcript.length && !isUserMessage(item)) continue;
    const texts: string[] = [];
    let lastReply: string | undefined;
    for (let cursor = turnStart; cursor < index; cursor += 1) {
      const entry = transcript[cursor];
      if (entry?.kind !== "message" || entry.role !== "assistant") continue;
      lastReply = entry.id;
      if (entry.text.trim().length > 0 && !isFillerAssistantText(entry.text))
        texts.push(entry.text);
    }
    if (lastReply !== undefined && texts.length > 0) copies.set(lastReply, texts.join("\n\n"));
    turnStart = index + 1;
  }
  return copies;
}

/**
 * A finished background run no longer enters the transcript: the running-task badge covers "still
 * going" and the tool row already records the call, so the notice only re-announced it. A failure
 * still gets its one row, because that is the part a reader must not miss.
 */
function keepsReportedRow(item: DisplayTimelineItem): boolean {
  if (item.kind !== "custom" || !isBackgroundTaskNotification(item.customType)) return true;
  return summarizeBackgroundTaskNotification(item.text).tone === "failed";
}

function isWorkRow(item: DisplayTimelineItem): item is TimelineToolCall | TimelineActivity {
  return item.kind === "tool" || item.kind === "activity";
}

/**
 * Collapse each run of consecutive tool and activity rows into one group, so a turn that ran ten
 * commands draws one block instead of ten full-width lines. A lone row keeps its own kind: wrapping
 * it would add a frame without hiding anything. The run that ends the settled transcript while its
 * turn still runs carries `running`, which is what the group's live elapsed header reads.
 */
function groupWorkRows(
  items: readonly DisplayTimelineItem[],
  lastTurnRunning: boolean,
): DisplayTimelineItem[] {
  let lastWorkIndex = -1;
  items.forEach((item, index) => {
    if (isWorkRow(item)) lastWorkIndex = index;
  });

  const grouped: DisplayTimelineItem[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item || !isWorkRow(item)) {
      if (item) grouped.push(item);
      continue;
    }

    let end = index + 1;
    while (end < items.length && isWorkRow(items[end] as DisplayTimelineItem)) end += 1;
    const rows = items.slice(index, end).filter(isWorkRow);
    const last = end - 1;

    if (rows.length < 2) {
      grouped.push(item);
      index = last;
      continue;
    }

    const running = lastTurnRunning && last === lastWorkIndex;
    const group: TimelineWorkGroup = {
      kind: "work-group",
      id: `work-group:${rows[0]?.id ?? String(index)}`,
      startedAt: rows[0]?.createdAt ?? "",
      ...(running ? { running: true } : {}),
      items: rows,
    };
    grouped.push(group);
    index = last;
  }
  return grouped;
}

function turnChangeCardPositions(
  transcript: readonly TimelineTranscriptItem[],
  turnChanges: readonly TurnChangeSummary[],
): ReadonlyMap<number, TurnChangeSummary[]> {
  const positions = new Map<number, TurnChangeSummary[]>();
  if (turnChanges.length === 0) return positions;
  const turnByEntry = new Map<string, TurnChangeSummary>();
  for (const turn of turnChanges)
    for (const entryId of turn.entryIds) turnByEntry.set(entryId, turn);
  const lastIndex = new Map<TurnChangeSummary, number>();
  transcript.forEach((item, index) => {
    if (item.kind !== "message") return;
    const turn = turnByEntry.get(item.sourceMessageId ?? item.id);
    if (turn) lastIndex.set(turn, index);
  });
  // Cards keep the capture order when several turns end at the same row.
  for (const turn of turnChanges) {
    let index = lastIndex.get(turn);
    if (index === undefined) continue;
    while (index + 1 < transcript.length && !startsAnotherTurn(transcript[index + 1], turn)) {
      index += 1;
    }
    positions.set(index, [...(positions.get(index) ?? []), turn]);
  }
  return positions;

  function startsAnotherTurn(item: TimelineTranscriptItem | undefined, turn: TurnChangeSummary) {
    // A later extension message or card is not part of the turn's work, so the card stays above it.
    if (item?.kind === "custom" || item?.kind === "card") return true;
    if (item?.kind !== "message") return false;
    const owner = turnByEntry.get(item.sourceMessageId ?? item.id);
    return item.role === "user" || (owner !== undefined && owner !== turn);
  }
}
