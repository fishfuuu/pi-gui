/**
 * Identifies this local fubuji build so update checks can track upstream
 * without offering the official installer, which would overwrite our patches.
 */
export const CUSTOM_BUILD = {
  name: "fubuji",
  displayName: "fubuji custom build",
  /** Upstream `main` commit this tree started from. */
  baseCommit: "faf8edd6d7a7e3bf3c508d6f600a22d3821ac108",
  shortBaseCommit: "faf8edd",
  upstreamOwner: "minghinmatthewlam",
  upstreamRepo: "pi-gui",
  upstreamBranch: "main",
} as const;

export function customBuildVersionLabel(appVersion: string): string {
  return `${appVersion} (${CUSTOM_BUILD.displayName} · ${CUSTOM_BUILD.shortBaseCommit})`;
}

export function upstreamCompareUrl(headSha?: string): string {
  const base = `https://github.com/${CUSTOM_BUILD.upstreamOwner}/${CUSTOM_BUILD.upstreamRepo}`;
  if (!headSha) {
    return `${base}/commits/${CUSTOM_BUILD.upstreamBranch}`;
  }
  return `${base}/compare/${CUSTOM_BUILD.baseCommit}...${headSha}`;
}

export function officialReleasesPage(): string {
  return `https://github.com/${CUSTOM_BUILD.upstreamOwner}/${CUSTOM_BUILD.upstreamRepo}/releases`;
}
