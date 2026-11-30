# fubuji custom build

This tree is a fork of [minghinmatthewlam/pi-gui](https://github.com/minghinmatthewlam/pi-gui)
(MIT, © Matthew Lam) with local changes to how a long agent run reads on screen.
It is a personal build: it is not the upstream product, and upstream's installers
must never be applied over it.

- Fork: `fishfuuu/pi-gui`, branch `fubuji/pi-gui-custom`
- Upstream base: `faf8edd` (`origin/main` when the branch started)
- Remotes: `origin` = the fork, `upstream` = `minghinmatthewlam/pi-gui`
- Build: `pnpm --dir apps/desktop run package`; the app is installed by copying
  `apps/desktop/release/mac-arm64/pi-gui.app` to `/Applications/pi-gui.app`

## Rules this fork keeps

- `appId` (`com.pi-gui.desktop`) and `productName` (`pi-gui`) stay as upstream:
  the installed path, the single-instance lock and the update checker all key off
  them. A rename is a separate decision, not a side effect of a feature.
- `electron/platform/update-checker.ts` keeps tracking upstream **without**
  offering the official installer. It reports that upstream moved; it never
  downloads a build over ours.
- Every change lands with its failing-first test and passes
  `pnpm --dir apps/desktop run typecheck`, `npx playwright test tests/unit/`, and
  the Electron specs it touches (`tests/core/`).

## Divergence, newest last

| Commit | What it changes |
| --- | --- |
| `b886281` | Custom-build identity: update checker reads upstream but refuses the official installer; version label names the base commit. |
| `b37120d` | Sidebar keeps its plain project rows; the prominent badges and paths are reverted. |
| `7e0839c` | A finished background-task notice collapses to one row instead of a receipt block. |
| `1ea9bb8` | A turn's consecutive tool rows draw one scrollable group. |
| `8e468d2` | That group is collapsed behind one header. |
| `245b252` | Collapsed runs stop reporting elapsed seconds; Copy/Fork move to the closing reply. |
| `2a7af4f` | The Copy/Fork row keeps its height while a run streams, so the turn does not jump. |
| `35ec34b` | Every settled reply gets its Copy row; Fork stays on the reply that closes the turn. |
| `cc1cc0b` | Copy hands over the turn's whole answer, not one paragraph. |
| `0aa2482` | A badge reports how many background runs the thread is waiting on. |
| `537fa0f` | That badge reads launch receipts instead of tool status. |
| `25c726a` | A reply whose text is only punctuation never reaches the timeline, and no longer splits a group of tool rows. |
| `722c9d5` | The badge lists the delegates the thread launched, from `.pi/tasks`, and only the live ones. |
| `feb3ce6` | The composer can point at another thread: `@thread:<sessionId>`, resolved into one trailing block on submit. |
| `160364a` | The badge counts what is actually running, from each task record's own status. |
| `045b15a` | Electron coverage for a thread mention: the captured submit carries exactly one block. |
| `f9288a3` | The background badge stays reachable once a thread has run anything, instead of vanishing when nothing runs. |
| `b3dc891` | A delegate row opens that delegate's own transcript, read as a bounded, contained, assistant-text-only tail. |
| `a40df31` | A clickable phone-client preview under `docs/design/`, and the protocol rules it must obey pinned as a spec first. |

Two further commits (`5d0ff00`) only remove spec files that a later commit
replaced.

## Known baseline failures on this machine

The full `tests/core` suite is not green here, and the failures predate this
fork. Do not chase them as regressions; re-check them against a pristine
`faf8edd` worktree first.

Baseline evidence (2026-11-27): a detached worktree at upstream `faf8edd`, with
the same `node_modules`, the same build and the same commands, fails identically.

```sh
git worktree add --detach /tmp/pi-gui-base faf8edd
# reuse the installed dependencies instead of reinstalling
for d in node_modules apps/desktop/node_modules packages/*/node_modules; do
  [ -d "$d" ] && ln -sfn "$PWD/$d" "/tmp/pi-gui-base/$d"
done
cd /tmp/pi-gui-base/apps/desktop && pnpm run build
PI_APP_TEST_LANE=core PI_APP_REAL_AUTH=0 PI_APP_TEST_MODE=background \
  pnpm --dir ../.. exec playwright test -c apps/desktop/playwright.config.ts \
  apps/desktop/tests/core/settings-appearance.spec.ts --reporter=line
```

| Spec | Fails on `faf8edd` too | Where it stops |
| --- | --- | --- |
| `settings-appearance` (3) | yes, verified | `.view-header__title` never shows `Appearance` after clicking the section |
| `skills-settings` (2) | yes, verified | runtime-data surfaces never become visible |
| `custom-endpoints` (5) | yes, verified | model-entry flow never reaches its sticky actions |
| `settings-general`, `side-panel-tab-shortcuts`, `sidebar-toggle`, `window-controls`, `workbench-tabs` | not re-verified individually | same settings/navigation area |

Full run on the custom branch: `270 passed`, exit code 1, failures confined to the
rows above. Everything the fork changes is covered by specs that do pass:
`typecheck`, `tests/unit/` (471 passed, 1 skipped), and the Electron specs
`subagent-runs-badge`, `thread-mentions` and the `changed-files` control.

## Syncing upstream

```sh
scripts/sync-upstream.sh          # fetch, rebase onto upstream/main, then verify
```

The hot files are `src/features/conversation/{timeline-turns,timeline-item,
conversation-timeline,composer-surface}.tsx`, `src/app/App.tsx`,
`contracts/ipc.ts`, `electron/{preload.ts,ipc/register-desktop-ipc.ts}`. When a
rebase conflicts there, re-read the row above for that area before choosing a
side: the intent is "less noise per turn, and a truthful count of live work", not
"a different product".

## Phone access (read-only, off by default)

A phone can watch the thread that the desktop window it was paired from currently has
selected, over a private Tailscale tailnet. It cannot send messages, run commands,
change settings, open a terminal, see a diff, or follow you to another thread: the
server has exactly three routes (`POST /api/pair`, `GET /api/bootstrap`,
`POST /api/stream`), and nothing else has a handler.

How it works: the badge in the composer row opens the surface; it binds to the window
that asked for it, prints an eight character pairing code for five minutes, and closes
with that window or with the app. The token is kept as a SHA-256 hash; the audit log
(`~/Library/Application Support/pi-gui/mobile-audit.log`) records pairing and streams,
never message text, and rotates at 1 MiB keeping three files.

Serving on this machine uses plain HTTP over the tailnet because the tailnet has no
HTTPS certificate (`CertDomains: None`), and WireGuard already encrypts the hop:

```
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --http=80 47615
# then, with access enabled in the app:  http://<machine>.<tailnet>.ts.net/
/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --http=80 off
```

Enabling refuses when `tailscale serve status` reports any funnel rule (including
shapes it does not understand), and refuses when the status cannot be read. The
fixture used by tests is only honoured when `PI_APP_TEST_LANE` is set *and* the build
is not packaged.

Known limits, not fixed in this slice:

- The private-Serve mapping itself is checked once, at enable time. Reconfiguring
  `tailscale serve` afterwards is not noticed until the surface is closed and reopened.
- The phone page retries with backoff but does not yet show a "disconnected" state, and
  a stalled read has no deadline.
- Audit rotation keeps modes of an existing file but does not repair a permissive file
  it inherits.
- The Electron end-to-end tests drive IPC and HTTP directly; they do not click the
  desktop switch or run the phone script in a browser.
- Sending exists and goes through the driver's atomic queue, but the review of that slice
  is not closed: the desktop's queue-edit path can append the wrong entry, direct send and
  queueing do not share one driver acceptance point, and the phone cannot yet show a queued
  message before it starts. Until those are fixed, treat sending as beta: it works on the
  normal path (one message, one retry, 409 on a changed body) and the failure paths are the
  open part.
- A phone send that has to wait is shown on the phone as "排队中 · <text>" from the snapshot's
  `queued` list (text only; attachments never cross the wire).
