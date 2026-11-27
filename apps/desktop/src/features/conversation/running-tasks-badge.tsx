import { useState } from "react";
import type { TimelineToolCall } from "../../../contracts/timeline-types";

/**
 * How many background runs the current thread is waiting on. The rows themselves are collapsed and
 * the completion notices no longer enter the transcript, so without this the reader cannot tell
 * that work is still going.
 */
export function RunningTasksBadge({ calls }: { readonly calls: readonly TimelineToolCall[] }) {
  const [open, setOpen] = useState(false);
  if (calls.length === 0) {
    return null;
  }
  const label = calls.length === 1 ? "1 task running" : `${calls.length} tasks running`;
  return (
    <div className="running-tasks">
      <button
        type="button"
        className="running-tasks__badge"
        aria-expanded={open}
        aria-label={label}
        data-testid="running-tasks-badge"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="running-tasks__dot" aria-hidden="true" />
        <span className="running-tasks__count">{calls.length}</span>
      </button>
      {open ? (
        <ul className="running-tasks__list" data-testid="running-tasks-list">
          {calls.map((call) => (
            <li key={call.id} className="running-tasks__item">
              <span className="running-tasks__name">{call.label}</span>
              <span className="running-tasks__tool">{call.toolName}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
