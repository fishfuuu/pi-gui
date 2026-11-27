import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionRef } from "@pi-gui/session-driver";
import type { SubagentRunSummary } from "../../../contracts/ipc";
import type { BackgroundTaskState } from "./background-tasks";

/**
 * What this thread has launched in the background: the shell tasks the transcript announced, and the
 * delegate runs read from the task directory. Both are collapsed elsewhere, so without this badge a
 * reader cannot tell that work is still going. It stays reachable at zero because a delegate can
 * outlive its parent's turn: one list request runs when the thread mounts, and the popover refreshes
 * only while it is open.
 */
export function RunningTasksBadge({
  tasks,
  target,
}: {
  readonly tasks: readonly BackgroundTaskState[];
  readonly target?: SessionRef;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [runs, setRuns] = useState<readonly SubagentRunSummary[]>([]);
  // Replies are tied to the popover's open cycle: one that lands after the user closed it, or after
  // the thread changed, would overwrite a newer list, so it is dropped instead.
  const cycle = useRef(0);
  const inFlight = useRef(false);
  // Only live work belongs here: a finished task already left its trace in the transcript, and a
  // list that keeps them turns the badge into a history nobody asked for.
  const running = tasks.filter((task) => task.phase === "running");
  const runningSubagents = runs.filter((run) => run.status === "running");
  const runningCount = running.length + runningSubagents.length;
  const workspaceId = target?.workspaceId;
  const sessionId = target?.sessionId;

  const load = useCallback(async () => {
    const api = window.piApp;
    if (!workspaceId || !sessionId || !api?.listSubagentRuns || inFlight.current) return;
    inFlight.current = true;
    const mine = cycle.current;
    try {
      const list = await api.listSubagentRuns({ workspaceId, sessionId });
      if (mine === cycle.current) setRuns(list.runs);
    } catch {
      // A refused or stale request leaves the last list in place: silence beats a stale claim.
    } finally {
      inFlight.current = false;
    }
  }, [workspaceId, sessionId]);

  useEffect(() => {
    cycle.current += 1;
    setRuns([]);
    void load();
    return () => {
      cycle.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!open) return undefined;
    void load();
    const refresh = window.setInterval(() => void load(), 1_500);
    const tick = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      window.clearInterval(refresh);
      window.clearInterval(tick);
    };
  }, [open, load]);

  if (runningCount === 0 && !open) {
    return null;
  }
  const label =
    runningCount === 0
      ? "No background work"
      : runningCount === 1
        ? "1 task running"
        : `${runningCount} tasks running`;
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
        <span className="running-tasks__count">{runningCount}</span>
      </button>
      {open ? (
        <ul className="running-tasks__list" data-testid="running-tasks-list">
          {running.map((task) => (
            <li key={task.id} className={`running-tasks__item running-tasks__item--${task.phase}`}>
              <span className="running-tasks__name">{task.name}</span>
              <span className="running-tasks__meta">
                {elapsed(task.startedAt, now)}
                {` · ${task.toolName}`}
              </span>
              {task.outputPath ? (
                <span className="running-tasks__path">{task.outputPath}</span>
              ) : null}
            </li>
          ))}
          {runningSubagents.length > 0 ? (
            <li className="running-tasks__section">Delegates</li>
          ) : null}
          {runningSubagents.map((run) => (
            <li
              key={run.taskId}
              className="running-tasks__item running-tasks__item--running"
            >
              <span className="running-tasks__name">{run.name}</span>
              <span className="running-tasks__meta">
                {run.startedAt ? elapsed(run.startedAt, now) : "running"}
              </span>
              <span className="running-tasks__path">
                {[run.model, run.childSessionId].filter(Boolean).join(" · ")}
              </span>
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
