import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionRef } from "@pi-gui/session-driver";
import type {
  MobileAccessState,
  SubagentRunSummary,
  SubagentTranscriptResult,
} from "../../../contracts/ipc";

/**
 * What this thread still has running. The list comes from the task metadata on disk, not from the
 * transcript: a finished run no longer draws a line there, so receipt parsing kept every old task
 * marked running and the count only ever grew. One request runs when the thread mounts, which also
 * finds a delegate that outlived its parent's turn, and the popover refreshes only while it is open.
 */
export function RunningTasksBadge({ target }: { readonly target?: SessionRef }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [runs, setRuns] = useState<readonly SubagentRunSummary[]>([]);
  const [transcript, setTranscript] = useState<
    { readonly taskId: string; readonly name: string; readonly body: SubagentTranscriptResult } | null
  >(null);
  // Replies are tied to the popover's open cycle: one that lands after the user closed it, or after
  // the thread changed, would overwrite a newer list, so it is dropped instead.
  const cycle = useRef(0);
  const inFlight = useRef(false);
  const [mobile, setMobile] = useState<MobileAccessState | null>(null);
  // Asked once on mount so the switch is reachable in a thread that never ran a task.
  useEffect(() => {
    void window.piApp?.mobileAccess?.("status").then(setMobile).catch(() => undefined);
  }, []);
  // Only live work belongs here: a finished task already left its trace in the transcript, and a
  // list that keeps them turns the badge into a history nobody asked for.
  const running = runs.filter((run) => run.status === "running");
  const runningDelegates = running.filter((run) => run.kind === "delegate");
  const runningShell = running.filter((run) => run.kind === "shell");
  const runningCount = running.length;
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

  const openTranscript = useCallback(
    async (run: SubagentRunSummary) => {
      const api = window.piApp;
      if (!workspaceId || !sessionId || !api?.readSubagentTranscript) return;
      const mine = cycle.current;
      const body = await api
        .readSubagentTranscript({ workspaceId, sessionId, taskId: run.taskId })
        .catch(() => null);
      if (!body || mine !== cycle.current) return;
      setTranscript({ taskId: run.taskId, name: run.name, body });
    },
    [workspaceId, sessionId],
  );

  useEffect(() => {
    if (!open) return undefined;
    void load();
    void window.piApp?.mobileAccess?.("status").then(setMobile).catch(() => undefined);
    const refresh = window.setInterval(() => void load(), 1_500);
    const tick = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      window.clearInterval(refresh);
      window.clearInterval(tick);
    };
  }, [open, load]);

  // Always present. A switch that only exists after something ran cannot be found at the moment it is
  // needed, and the phone surface has to be openable from a thread that never launched a task.
  const label =
    runningCount === 0
      ? "No background work running"
      : runningCount === 1
        ? "1 task running"
        : `${runningCount} tasks running`;
  return (
    <div className="running-tasks">
      <button
        type="button"
        className={`running-tasks__badge${runningCount === 0 ? " running-tasks__badge--idle" : ""}`}
        aria-expanded={open}
        aria-label={label}
        title={label}
        data-testid="running-tasks-badge"
        onClick={() => setOpen((value) => !value)}
      >
        {runningCount > 0 ? <span className="running-tasks__dot" aria-hidden="true" /> : null}
        {/* An empty thread shows the phone entry by name: a lone "0" tells nobody what it opens. */}
        {runningCount === 0 && runs.length === 0 && !mobile?.enabled ? (
          <span className="running-tasks__count running-tasks__count--label">手机</span>
        ) : (
          <span className="running-tasks__count">{runningCount}</span>
        )}
      </button>
      {open && transcript ? (
        <section className="running-tasks__detail" data-testid="subagent-transcript">
          <header>
            <span className="running-tasks__detail-title">{transcript.name}</span>
            <button
              type="button"
              className="running-tasks__detail-close"
              aria-label="关闭转录"
              onClick={() => setTranscript(null)}
            >
              ×
            </button>
          </header>
          <pre className="running-tasks__detail-body">
            {transcript.body.text || "这个子代理还没有可以展示的文字。"}
          </pre>
          {transcript.body.truncated ? (
            <p className="running-tasks__detail-note">只显示结尾的一段。</p>
          ) : null}
        </section>
      ) : open ? (
        <ul className="running-tasks__list" data-testid="running-tasks-list">
          {runningCount === 0 ? (
            <li className="running-tasks__item running-tasks__item--idle">
              <span className="running-tasks__name">没有正在运行的任务</span>
            </li>
          ) : null}
          {runningShell.map((run) => (
            <li key={run.taskId} className="running-tasks__item running-tasks__item--running">
              <span className="running-tasks__name">{run.name}</span>
              <span className="running-tasks__meta">
                {run.startedAt ? elapsed(run.startedAt, now) : "running"}
              </span>
            </li>
          ))}
          {runningDelegates.length > 0 ? (
            <li className="running-tasks__section">Delegates</li>
          ) : null}
          <li className="running-tasks__section">手机访问</li>
          <li className="running-tasks__item running-tasks__item--idle">
            {mobile?.enabled ? (
              <button
                type="button"
                className="running-tasks__open"
                onClick={() => {
                  void window.piApp
                    ?.mobileAccess?.("disable")
                    .then((next) => setMobile(next))
                    .catch(() => undefined);
                }}
              >
                <span className="running-tasks__name">已开启 · 关闭</span>
                <span className="running-tasks__meta">:{mobile.port}</span>
                <span className="running-tasks__path">
                  配对码 {mobile.code ?? "（已配对）"}
                  {mobile.code ? (
                    <button
                      type="button"
                      className="running-tasks__reissue"
                      onClick={(event) => {
                        event.stopPropagation();
                        void window.piApp
                          ?.mobileAccess?.("reissue")
                          .then((next) => setMobile(next))
                          .catch(() => undefined);
                      }}
                    >
                      换码
                    </button>
                  ) : null}
                </span>
              </button>
            ) : (
              <button
                type="button"
                className="running-tasks__open"
                onClick={() => {
                  void window.piApp
                    ?.mobileAccess?.("enable")
                    .then((next) => setMobile(next))
                    .catch(() => undefined);
                }}
              >
                <span className="running-tasks__name">开启手机访问</span>
                <span className="running-tasks__path">仅 Tailscale 内网，默认关闭</span>
              </button>
            )}
          </li>
          {runningDelegates.map((run) => (
            <li key={run.taskId} className="running-tasks__item running-tasks__item--running">
              <button
                type="button"
                className="running-tasks__open"
                onClick={() => void openTranscript(run)}
              >
                <span className="running-tasks__name">{run.name}</span>
                <span className="running-tasks__meta">
                  {run.startedAt ? elapsed(run.startedAt, now) : "running"}
                </span>
                <span className="running-tasks__path">
                  {[run.model, run.childSessionId].filter(Boolean).join(" · ")}
                </span>
              </button>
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
