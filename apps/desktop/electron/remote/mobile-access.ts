import { createHash, randomBytes } from "node:crypto";
import { startMobileServer, type MobileAppPort, type MobileServer } from "./mobile-server";
import {
  auditLine,
  parseServeStatus,
  projectSnapshot,
  type MobileSnapshot,
  type SendOutcome,
} from "./mobile-protocol";

/**
 * The one place that decides whether the phone may talk to this app at all.
 *
 * Access is off until the owner turns it on in a specific window, it never outlives that window, and
 * the pairing code is short lived. The token is stored as a hash, so a copy of the file is not a
 * credential; the audit log records what happened without recording what was said.
 */
export interface MobileAccessDeps {
  /** Preferred loopback port, so `tailscale serve` can point at a stable address. */
  readonly port?: number;
  /** Where the token hash and the audit log live. */
  readonly configDir: string;
  /** `tailscale serve status --json`, or a rejection when the CLI is unavailable. */
  readonly serveStatus: () => Promise<string>;
  /**
   * Claimed once per enable: the window that turned access on owns it, so switching the frontmost
   * window cannot widen what the phone may touch.
   */
  readonly claimWindow: () => {
    readonly selection: () => { readonly workspaceId: string; readonly sessionId: string } | null;
    readonly onClosed: (listener: () => void) => () => void;
  } | null;
  /** Session metadata and projected rows; the access layer adds the generation it owns. */
  readonly snapshot: (target: {
    readonly workspaceId: string;
    readonly sessionId: string;
  }) => {
    readonly session: {
      readonly sessionId: string;
      readonly title: string;
      readonly workspaceName: string;
      readonly status: string;
      readonly runningSince?: string;
    };
    readonly rows: MobileSnapshot["rows"];
  } | null;
  readonly send: (input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly text: string;
  }) => Promise<SendOutcome>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly writeFile: (path: string, data: string, mode: number) => Promise<void>;
  readonly appendFile: (path: string, line: string) => Promise<void>;
  readonly removeFile: (path: string) => Promise<void>;
  readonly now?: () => number;
}

export interface MobileAccessStatus {
  readonly enabled: boolean;
  readonly port?: number;
  readonly code?: string;
  readonly expiresAt?: string;
}

export interface MobileAccess {
  enable(): Promise<MobileAccessStatus>;
  disable(): Promise<MobileAccessStatus>;
  status(): MobileAccessStatus;
  revoke(): Promise<MobileAccessStatus>;
  /** Called by the window's teardown and by `before-quit`. */
  close(): Promise<void>;
}

export class MobileAccessError extends Error {
  constructor(readonly code: "funnel-enabled" | "serve-unavailable" | "no-selection") {
    super(code);
    this.name = "MobileAccessError";
  }
}

const PAIRING_TTL_MS = 5 * 60 * 1000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TOKEN_FILE = "mobile-token.sha256";
const AUDIT_FILE = "mobile-audit.log";

export function createMobileAccess(deps: MobileAccessDeps): MobileAccess {
  const now = deps.now ?? Date.now;
  let server: MobileServer | null = null;
  let pairing: { code: string; issuedAt: number } | null = null;
  let token: string | null = null;
  let unsubscribe: (() => void) | null = null;
  let releaseWindow: (() => void) | null = null;
  let generation = 0;
  let enabling: Promise<MobileAccessStatus> | null = null;
  let closed = false;

  const tokenPath = `${deps.configDir}/${TOKEN_FILE}`;
  const auditPath = `${deps.configDir}/${AUDIT_FILE}`;

  function currentStatus(): MobileAccessStatus {
    if (!server) return { enabled: false };
    return {
      enabled: true,
      port: server.port,
      ...(pairing ? { code: pairing.code } : {}),
      ...(pairing ? { expiresAt: new Date(pairing.issuedAt + PAIRING_TTL_MS).toISOString() } : {}),
    };
  }

  /**
   * The only way access ends. The credential is dropped before anything is awaited, so a request that
   * is already queued cannot slip through while the listener is being closed.
   */
  async function teardown(): Promise<void> {
    generation += 1;
    token = null;
    pairing = null;
    const listening = server;
    server = null;
    unsubscribe?.();
    unsubscribe = null;
    releaseWindow?.();
    releaseWindow = null;
    await listening?.close().catch(() => undefined);
  }

  async function enable(): Promise<MobileAccessStatus> {
    if (server) return currentStatus();
    if (enabling) return enabling;
    enabling = open().finally(() => {
      enabling = null;
    });
    return enabling;
  }

  async function open(): Promise<MobileAccessStatus> {
    // Funnel and serve can share a hostname, and a status we cannot read proves nothing, so both
    // cases refuse rather than expose an agent that can run commands to the open internet.
    let status: { funnel: boolean; https: boolean };
    try {
      status = parseServeStatus(await deps.serveStatus());
    } catch {
      throw new MobileAccessError("serve-unavailable");
    }
    if (status.funnel) throw new MobileAccessError("funnel-enabled");

    const claimed = deps.claimWindow();
    if (!claimed || !claimed.selection()) throw new MobileAccessError("no-selection");

    const mine = generation + 1;
    generation = mine;
    pairing = { code: randomCode(), issuedAt: now() };
    releaseWindow = claimed.onClosed(() => {
      void teardown();
    });

    const app: MobileAppPort = {
      pairingCode: () => (generation === mine && pairing ? { ...pairing } : null),
      redeemPairing: (code) => {
        if (generation !== mine || !pairing || pairing.code !== code) return null;
        pairing = null;
        const issued = randomBytes(32).toString("hex");
        token = issued;
        void deps.writeFile(tokenPath, createHash("sha256").update(issued).digest("hex"), 0o600);
        return issued;
      },
      tokenValid: (candidate) => generation === mine && token !== null && candidate === token,
      bootstrap: () => {
        const target = claimed.selection();
        return target ? { ...target, generation: `g${mine}` } : null;
      },
      snapshot: (target) => {
        if (generation !== mine) return null;
        const facts = deps.snapshot(target);
        if (!facts) return null;
        return projectSnapshot({
          generation: `g${mine}`,
          sessionId: facts.session.sessionId,
          sessionTitle: facts.session.title,
          workspaceName: facts.session.workspaceName,
          status: facts.session.status,
          ...(facts.session.runningSince ? { runningSince: facts.session.runningSince } : {}),
          rows: facts.rows,
        });
      },
      send: async (input) => {
        // Checked again here because the caller may have waited on a request body in between.
        if (generation !== mine) return { accepted: false, outcome: "failed", code: "revoked" };
        const still = claimed.selection();
        if (!still || still.sessionId !== input.sessionId) {
          return { accepted: false, outcome: "failed", code: "stale-selection" };
        }
        return deps.send(input);
      },
      subscribe: (listener) => deps.subscribe(listener),
      audit: (line) => {
        void deps.appendFile(auditPath, `${line}\n`);
      },
    };

    // A stable port means the phone's URL does not change every time access is re-enabled; if it is
    // taken, fall back to an ephemeral one rather than refusing to start.
    const preferred = deps.port ?? 47615;
    const started = await startMobileServer({ app, port: preferred, now }).catch(() =>
      startMobileServer({ app, port: 0, now }),
    );
    if (generation !== mine || closed) {
      await started.close().catch(() => undefined);
      throw new MobileAccessError("serve-unavailable");
    }
    server = started;
    unsubscribe = deps.subscribe(() => server?.refresh());
    return currentStatus();
  }

  async function disable(): Promise<MobileAccessStatus> {
    await teardown();
    return { enabled: false };
  }

  async function revoke(): Promise<MobileAccessStatus> {
    // Dropped synchronously: from here on the old token is worthless even if a request is in flight.
    token = null;
    pairing = null;
    server?.revoke();
    await deps.removeFile(tokenPath).catch(() => undefined);
    return currentStatus();
  }

  return {
    enable,
    disable,
    status: currentStatus,
    revoke,
    close: async () => {
      closed = true;
      await teardown();
      await deps.removeFile(tokenPath).catch(() => undefined);
    },
  };
}

function randomCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
}

export { auditLine };
