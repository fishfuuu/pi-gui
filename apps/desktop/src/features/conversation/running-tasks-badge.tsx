import { useEffect, useState } from "react";
import type { BackgroundTaskState } from "./background-tasks";

/**
 * What this thread has running in the background. The rows themselves are collapsed and a finished
 * task no longer draws a line, so without this the reader cannot tell that work is still going.
 */
export function RunningTasksBadge({ tasks }: { readonly tasks: readonly BackgroundTaskState[] }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const running = tasks.filter((task) => task.phase === "running");

  useEffect(() => {
    if (running.length === 0) return undefined;
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [running.length]);

  if (running.length === 0) {
    return null;
  }
  const label = running.length === 1 ? "1 task running" : `${running.length} tasks running`;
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
        <span className="running-tasks__count">{running.length}</span>
      </button>
      {open ? (
        <ul className="running-tasks__list" data-testid="running-tasks-list">
          {tasks.map((task) => (
            <li key={task.id} className={`running-tasks__item running-tasks__item--${task.phase}`}>
              <span className="running-tasks__name">{task.name}</span>
              <span className="running-tasks__meta">
                {task.phase === "running" ? elapsed(task.startedAt, now) : task.phase}
                {` · ${task.toolName}`}
              </span>
              {task.outputPath ? (
                <span className="running-tasks__path">{task.outputPath}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function elapsed(startedAt: string, now: number): string {
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return "running";
  const seconds = Math.max(0, Math.round((now - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}
