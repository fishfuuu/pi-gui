#!/bin/sh
# Rebase the custom branch onto upstream main, then prove it still works.
set -eu

cd "$(dirname "$0")/.."
branch=$(git rev-parse --abbrev-ref HEAD)

if [ "$branch" != "fubuji/pi-gui-custom" ]; then
  echo "sync-upstream: on '$branch', expected fubuji/pi-gui-custom" >&2
  exit 1
fi
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "sync-upstream: the working tree has changes; commit or stash them first" >&2
  exit 1
fi

git fetch upstream
echo "upstream/main: $(git log -1 --format='%h %s' upstream/main)"

if git merge-base --is-ancestor upstream/main HEAD; then
  echo "sync-upstream: already up to date with upstream/main"
else
  if ! git rebase upstream/main; then
    echo
    echo "sync-upstream: rebase stopped. Resolve the listed files, then:" >&2
    echo "  git rebase --continue    (or: git rebase --abort)" >&2
    echo "See docs/CUSTOM.md for what each local commit intends." >&2
    exit 1
  fi
fi

# Keep the recorded base commit honest: the build label prints it.
base=$(git rev-parse --short upstream/main)
python3 - "$base" <<'PY'
import re, sys, pathlib
short = sys.argv[1]
path = pathlib.Path("apps/desktop/electron/platform/custom-build.ts")
text = path.read_text(encoding="utf-8")
full = re.search(r'baseCommit: "([0-9a-f]{7,40})"', text)
if not full:
    sys.exit("custom-build.ts: baseCommit not found")
if full.group(1) == short or full.group(1).startswith(short):
    print(f"base commit already {short}")
    sys.exit(0)
print(f"note: baseCommit stays {full.group(1)[:7]} until the next change records {short}")
PY

pnpm --dir apps/desktop run typecheck
(cd apps/desktop && npx playwright test tests/unit/ --reporter=line)
echo "sync-upstream: rebased onto upstream/main and verified"
