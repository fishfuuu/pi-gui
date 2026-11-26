import { app, net, Notification, shell } from "electron";
import { CUSTOM_BUILD, officialReleasesPage, upstreamCompareUrl } from "./custom-build";

// Official /releases/latest still matters, but a custom build must not treat
// it as an installer to download over our patches.
const RELEASES_URL = `https://api.github.com/repos/${CUSTOM_BUILD.upstreamOwner}/${CUSTOM_BUILD.upstreamRepo}/releases/latest`;
const RELEASES_PAGE = officialReleasesPage();
const COMPARE_URL = `https://api.github.com/repos/${CUSTOM_BUILD.upstreamOwner}/${CUSTOM_BUILD.upstreamRepo}/compare/${CUSTOM_BUILD.baseCommit}...${CUSTOM_BUILD.upstreamBranch}`;

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
const INITIAL_DELAY_MS = 15_000; // 15 seconds after launch
const FETCH_TIMEOUT_MS = 10_000; // give up on a hung request

export type OfficialReleaseInfo = {
  latestOfficialVersion: string;
  officialReleaseUrl: string;
  officialNewer: boolean;
};

export type UpstreamInfo = {
  upstreamHeadSha: string;
  aheadBy: number;
  compareUrl: string;
};

export type UpdateCheckResult =
  | {
      status: "up-to-date";
      currentVersion: string;
      latestOfficialVersion?: string;
      officialReleaseUrl?: string;
      officialNewer?: boolean;
      upstreamHeadSha?: string;
      aheadBy?: number;
      compareUrl?: string;
    }
  | {
      status: "update-available";
      currentVersion: string;
      latestOfficialVersion?: string;
      officialReleaseUrl?: string;
      officialNewer?: boolean;
      upstreamHeadSha: string;
      aheadBy: number;
      compareUrl: string;
    }
  | { status: "error"; message: string };

export type GitHubRelease = {
  tag_name?: string;
  html_url?: string;
};

type GitHubCompare = {
  ahead_by?: number;
  status?: string;
  html_url?: string;
  permalink_url?: string;
  commits?: readonly { sha?: string }[];
  base_commit?: { sha?: string };
};

export function openReleasesPage(releaseUrl = RELEASES_PAGE): Promise<void> {
  return shell.openExternal(releaseUrl);
}

export function openExternalUrl(url: string): Promise<void> {
  return shell.openExternal(url);
}

export function showUpdateNotification(
  result: Exclude<UpdateCheckResult, { status: "error" }>,
): void {
  if (!Notification.isSupported()) {
    return;
  }
  const isUpstream = result.status === "update-available";
  const title = isUpstream ? "pi-gui upstream has new commits" : "pi-gui is up to date";
  const body = isUpstream
    ? buildUpstreamNotice(result)
    : `This ${CUSTOM_BUILD.displayName} is current (${result.currentVersion}, ${CUSTOM_BUILD.shortBaseCommit}).`;
  const notification = new Notification({ title, body });
  const target =
    result.status === "update-available"
      ? result.compareUrl
      : (result.compareUrl ?? result.officialReleaseUrl ?? RELEASES_PAGE);
  notification.on("click", () => {
    void openExternalUrl(target).catch((error: unknown) => {
      console.error("[update-checker] openExternalUrl failed", error);
    });
  });
  if (isUpstream) {
    notification.show();
  }
}

export function buildUpstreamNotice(result: {
  currentVersion: string;
  aheadBy?: number;
  officialNewer?: boolean;
  latestOfficialVersion?: string;
}): string {
  const ahead = result.aheadBy ?? 0;
  const commits = ahead === 1 ? "1 new upstream commit" : `${ahead} new upstream commits`;
  const official = result.officialNewer
    ? ` Official ${result.latestOfficialVersion} is also out — do not install that package over this custom build.`
    : "";
  return `This ${CUSTOM_BUILD.displayName} (${result.currentVersion}, based on ${CUSTOM_BUILD.shortBaseCommit}) has ${commits} on ${CUSTOM_BUILD.upstreamBranch}.${official}`;
}

/**
 * Pure update check — performs the network request and version comparison but
 * never shows UI. Callers decide how to surface the result (auto path shows a
 * deduped notification, the manual menu path shows a dialog).
 *
 * Custom builds track upstream main and mention official releases, but never
 * treat an official asset as something to install over this tree.
 */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion();
  const [officialResult, upstreamResult] = await Promise.allSettled([
    fetchOfficialRelease(),
    fetchUpstreamCompare(),
  ]);
  const official = officialResult.status === "fulfilled" ? officialResult.value : undefined;
  const upstream = upstreamResult.status === "fulfilled" ? upstreamResult.value : undefined;
  const officialError =
    officialResult.status === "rejected"
      ? officialResult.reason instanceof Error
        ? officialResult.reason.message
        : String(officialResult.reason)
      : undefined;
  const upstreamError =
    upstreamResult.status === "rejected"
      ? upstreamResult.reason instanceof Error
        ? upstreamResult.reason.message
        : String(upstreamResult.reason)
      : undefined;
  return interpretCustomUpdate({
    currentVersion,
    official,
    officialError,
    upstream,
    upstreamError,
  });
}

export function interpretCustomUpdate(input: {
  currentVersion: string;
  official?: OfficialReleaseInfo;
  officialError?: string;
  upstream?: UpstreamInfo;
  upstreamError?: string;
}): UpdateCheckResult {
  const { currentVersion, official, upstream, officialError, upstreamError } = input;
  if (!official && !upstream) {
    return {
      status: "error",
      message: officialError ?? upstreamError ?? "The update check could not reach GitHub.",
    };
  }

  if (upstream && upstream.aheadBy > 0) {
    return {
      status: "update-available",
      currentVersion,
      latestOfficialVersion: official?.latestOfficialVersion,
      officialReleaseUrl: official?.officialReleaseUrl,
      officialNewer: official?.officialNewer ?? false,
      upstreamHeadSha: upstream.upstreamHeadSha,
      aheadBy: upstream.aheadBy,
      compareUrl: upstream.compareUrl,
    };
  }

  return {
    status: "up-to-date",
    currentVersion,
    latestOfficialVersion: official?.latestOfficialVersion,
    officialReleaseUrl: official?.officialReleaseUrl,
    officialNewer: official?.officialNewer ?? false,
    upstreamHeadSha: upstream?.upstreamHeadSha,
    aheadBy: upstream?.aheadBy ?? 0,
    compareUrl: upstream?.compareUrl,
  };
}

async function fetchOfficialRelease(): Promise<OfficialReleaseInfo | undefined> {
  const release = await githubJson<GitHubRelease>(RELEASES_URL);
  if (!release?.tag_name) {
    return undefined;
  }
  const latestOfficialVersion = release.tag_name.replace(/^v/, "");
  return {
    latestOfficialVersion,
    officialReleaseUrl: releaseUrlFor(release),
    officialNewer: compareSemver(latestOfficialVersion, app.getVersion()) > 0,
  };
}

async function fetchUpstreamCompare(): Promise<UpstreamInfo | undefined> {
  const compare = await githubJson<GitHubCompare>(COMPARE_URL);
  if (!compare) {
    return undefined;
  }
  const lastCommit = compare.commits?.length
    ? compare.commits[compare.commits.length - 1]
    : undefined;
  const upstreamHeadSha = lastCommit?.sha ?? compare.base_commit?.sha;
  if (!upstreamHeadSha) {
    return undefined;
  }
  const aheadBy =
    typeof compare.ahead_by === "number"
      ? compare.ahead_by
      : compare.status === "identical" || compare.status === "behind"
        ? 0
        : (compare.commits?.length ?? 0);
  return {
    upstreamHeadSha,
    aheadBy,
    compareUrl: upstreamCompareUrl(upstreamHeadSha),
  };
}

async function githubJson<T>(url: string): Promise<T | undefined> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await net.fetch(url, {
      headers: { Accept: "application/vnd.github.v3+json" },
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("The update check timed out.");
    }
    throw error instanceof Error ? error : new Error("The update check could not reach GitHub.");
  } finally {
    clearTimeout(timeout);
  }

  if (res.status === 404) {
    return undefined;
  }
  if (!res.ok) {
    throw new Error(`GitHub returned ${res.status}.`);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error("GitHub returned an unreadable response.");
  }
}

export function initUpdateChecker(): () => void {
  // Dedupe notifications per upstream head so a still-unactioned update doesn't
  // re-notify on every 4-hour poll.
  let lastNotifiedKey: string | undefined;
  const runAutoCheck = async () => {
    const result = await checkForUpdate();
    if (result.status === "error") {
      console.warn("Update check failed:", result.message);
      return;
    }
    if (result.status === "update-available") {
      const key = `${result.upstreamHeadSha}:${result.aheadBy}`;
      if (key !== lastNotifiedKey) {
        lastNotifiedKey = key;
        showUpdateNotification(result);
      }
    }
  };

  const timeout = setTimeout(
    () =>
      void runAutoCheck().catch((error: unknown) => {
        console.error("[update-checker] runAutoCheck failed", error);
      }),
    INITIAL_DELAY_MS,
  );
  const interval = setInterval(
    () =>
      void runAutoCheck().catch((error: unknown) => {
        console.error("[update-checker] runAutoCheck failed", error);
      }),
    CHECK_INTERVAL_MS,
  );

  return () => {
    clearTimeout(timeout);
    clearInterval(interval);
  };
}

export function releaseUrlFor(release: GitHubRelease): string {
  const tag = release.tag_name;
  if (!tag) {
    return RELEASES_PAGE;
  }

  const canonicalUrl = `${RELEASES_PAGE}/tag/${encodeURIComponent(tag)}`;
  if (!release.html_url) {
    return canonicalUrl;
  }

  try {
    const candidate = new URL(release.html_url);
    const canonical = new URL(canonicalUrl);
    if (
      candidate.protocol === canonical.protocol &&
      candidate.host === canonical.host &&
      candidate.pathname === canonical.pathname &&
      candidate.username === "" &&
      candidate.password === "" &&
      candidate.search === "" &&
      candidate.hash === ""
    ) {
      return candidate.toString();
    }
  } catch {
    // Fall through to the repository's canonical URL for this exact tag.
  }
  return canonicalUrl;
}

/**
 * Compare two semver strings. Returns a negative number when `a < b`, zero when
 * equal, positive when `a > b`. Handles prerelease precedence per semver
 * (a release outranks its own prereleases); unparseable inputs compare equal so
 * we never claim an update we can't verify.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return 0;
  }
  if (pa.nums[0] !== pb.nums[0]) {
    return pa.nums[0] < pb.nums[0] ? -1 : 1;
  }
  if (pa.nums[1] !== pb.nums[1]) {
    return pa.nums[1] < pb.nums[1] ? -1 : 1;
  }
  if (pa.nums[2] !== pb.nums[2]) {
    return pa.nums[2] < pb.nums[2] ? -1 : 1;
  }
  return comparePrerelease(pa.pre, pb.pre);
}

function parseSemver(
  version: string,
): { nums: [number, number, number]; pre: string[] } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version.trim());
  if (!match) {
    return undefined;
  }
  return {
    nums: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) {
    return 0;
  }
  // A version without a prerelease tag has higher precedence than one with it.
  if (a.length === 0) {
    return 1;
  }
  if (b.length === 0) {
    return -1;
  }
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? "";
    const right = b[index] ?? "";
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const delta = Number(left) - Number(right);
      if (delta !== 0) {
        return delta < 0 ? -1 : 1;
      }
    } else if (leftNumeric) {
      return -1; // numeric identifiers rank lower than alphanumeric
    } else if (rightNumeric) {
      return 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  if (a.length === b.length) {
    return 0;
  }
  return a.length < b.length ? -1 : 1;
}
