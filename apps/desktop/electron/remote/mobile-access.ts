import { createHash, randomBytes } from "node:crypto";
import { startMobileServer, type MobileAppPort, type MobileServer } from "./mobile-server";
import type { WorkspaceSessionTarget } from "../../contracts/desktop-state";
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
   * Resolves the window that asked for access. The caller passes the IPC sender, so a change of focus
   * while the CLI runs cannot hand the phone a different window's transcript.
   */
  readonly claimWindow: (owner: MobileOwnerWindow) => {
    readonly selection: () => { readonly workspaceId: string; readonly sessionId: string } | null;
    readonly onClosed: (listener: () => void) => () => void;
  } | null;
  /** Session metadata and projected rows; the access layer adds the generation it owns. */
  /** Sends text for the bound session; the access layer has already re-checked it. */
  readonly send: (input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly text: string;
  }) => Promise<SendOutcome>;
  /** Threads the phone may open. */
  readonly threads: () => readonly {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly title: string;
    readonly workspaceName: string;
    readonly status: string;
    readonly updatedAt: string;
  }[];
  /** Creates a real thread, or null when no workspace is available. */
  readonly createThread: (fallbackWorkspaceId?: string) => Promise<WorkspaceSessionTarget | null>;
  /** Web Push, or absent when the platform cannot provide it. */
  readonly push?: {
    readonly publicKey: string;
    readonly add: (record: {
      readonly endpoint: string;
      readonly keys: { readonly p256dh: string; readonly auth: string };
    }) => Promise<void>;
    readonly send: (payload: { title: string; body: string }) => Promise<number>;
  };
  readonly sendImage: (input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly data: string;
    readonly name: string;
    readonly mimeType: string;
    readonly text: string;
  }) => Promise<SendOutcome>;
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
    readonly queued: MobileSnapshot["queued"];
  } | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly writeFile: (path: string, data: string, mode: number) => Promise<void>;
  readonly appendFile: (path: string, line: string) => Promise<void>;
  readonly removeFile: (path: string) => Promise<void>;
  readonly now?: () => number;
}

/** The IPC sender, opaque here: only the app knows how to turn it into a window. */
export type MobileOwnerWindow = unknown;

export interface MobileAccessStatus {
  readonly enabled: boolean;
  readonly port?: number;
  readonly code?: string;
  readonly expiresAt?: string;
}

export interface MobileAccess {
  enable(owner: MobileOwnerWindow): Promise<MobileAccessStatus>;
  disable(): Promise<MobileAccessStatus>;
  /** Scoped to the asking window: another window never sees this grant's code. */
  status(owner?: MobileOwnerWindow): MobileAccessStatus;
  revoke(owner?: MobileOwnerWindow): Promise<MobileAccessStatus>;
  /** Issues a fresh pairing code for the open grant, for when the old one expired unused. */
  reissue(owner: MobileOwnerWindow): Promise<MobileAccessStatus>;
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
  let ownerWindow: MobileOwnerWindow | null = null;
  /** Where the phone is looking. It starts at the window's selection and then moves only on request. */
  let phoneTarget: WorkspaceSessionTarget | null = null;

  const tokenPath = `${deps.configDir}/${TOKEN_FILE}`;
  const auditPath = `${deps.configDir}/${AUDIT_FILE}`;

  function currentStatus(owner?: MobileOwnerWindow): MobileAccessStatus {
    if (!server) return { enabled: false };
    const mine = owner === undefined || (ownerWindow !== null && owner === ownerWindow);
    return {
      enabled: true,
      port: server.port,
      // The code is a credential for this grant: only the window that opened it may read it.
      ...(mine && pairing ? { code: pairing.code } : {}),
      ...(mine && pairing ? { expiresAt: new Date(pairing.issuedAt + PAIRING_TTL_MS).toISOString() } : {}),
    };
  }

  /**
   * The only way access ends. The credential is dropped before anything is awaited, so a request that
   * is already queued cannot slip through while the listener is being closed.
   */
  async function teardown(): Promise<void> {
    generation += 1;
    // A pending enable must finish (and then refuse) before teardown reports completion.
    await enabling?.catch(() => undefined);
    token = null;
    pairing = null;
    const listening = server;
    server = null;
    unsubscribe?.();
    unsubscribe = null;
    releaseWindow?.();
    releaseWindow = null;
    ownerWindow = null;
    phoneTarget = null;
    await listening?.close().catch(() => undefined);
  }

  async function enable(owner: MobileOwnerWindow): Promise<MobileAccessStatus> {
    if (server) {
      // An already-open grant is reported without its code to any other window.
      return currentStatus(owner);
    }
    if (!enabling) {
      enabling = open(owner).finally(() => {
        enabling = null;
      });
    }
    // The shared attempt says "opening finished"; the answer is built per caller, so a window that
    // merely raced the first one never receives the code.
    await enabling;
    return currentStatus(owner);
  }

  async function open(owner: MobileOwnerWindow): Promise<MobileAccessStatus> {
    // Allocated before the first await: a disable() that lands while the CLI is running must win.
    const mine = generation + 1;
    generation = mine;
    pairing = { code: randomCode(), issuedAt: now() };
    // Funnel and serve can share a hostname, and a status we cannot read proves nothing, so both
    // cases refuse rather than expose an agent that can run commands to the open internet.
    let status: { funnel: boolean; https: boolean };
    try {
      status = parseServeStatus(await deps.serveStatus());
    } catch {
      throw new MobileAccessError("serve-unavailable");
    }
    if (status.funnel) throw new MobileAccessError("funnel-enabled");

    ownerWindow = owner;
    const claimed = deps.claimWindow(owner);
    if (!claimed || !claimed.selection()) {
      pairing = null;
      throw new MobileAccessError("no-selection");
    }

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
        void deps
          .writeFile(tokenPath, createHash("sha256").update(issued).digest("hex"), 0o600)
          .catch(() => undefined);
        return issued;
      },
      tokenValid: (candidate) => generation === mine && token !== null && candidate === token,
      threads: () => deps.threads(),
      selectThread: (sessionId) => {
        const found = deps.threads().find((thread) => thread.sessionId === sessionId);
        if (!found) return null;
        phoneTarget = { workspaceId: found.workspaceId, sessionId: found.sessionId };
        return { ...phoneTarget, generation: `g${mine}` };
      },
      createThread: async (fallbackWorkspaceId) => {
        const created = await deps.createThread(fallbackWorkspaceId);
        if (created) phoneTarget = created;
        return created;
      },
      bootstrap: () => {
        const target = phoneTarget ?? claimed.selection();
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
          ...(facts.queued ? { queued: facts.queued } : {}),
        });
      },
      send: async (input) => {
        // Refused rather than redirected: a revoked or switched grant must not deliver anything.
        if (generation !== mine) return { accepted: false, outcome: "failed", code: "revoked" };
        const still = claimed.selection();
        if (!still || still.sessionId !== input.sessionId) {
          return { accepted: false, outcome: "failed", code: "stale-selection" };
        }
        return deps.send(input);
      },
      sendImage: (input) => deps.sendImage(input),
      subscribe: (listener) => deps.subscribe(listener),
      ...(deps.push ? { push: deps.push } : {}),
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
      releaseWindow?.();
      releaseWindow = null;
      ownerWindow = null;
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

  async function reissue(owner: MobileOwnerWindow): Promise<MobileAccessStatus> {
    // The code belongs to whoever owns the grant; anyone else gets the bare status.
    if (!server || owner !== ownerWindow) return currentStatus(owner);
    pairing = { code: randomCode(), issuedAt: now() };
    return currentStatus(owner);
  }

  async function revoke(owner?: MobileOwnerWindow): Promise<MobileAccessStatus> {
    // Dropped synchronously: from here on the old token is worthless and any send that already
    // passed the gate sees a different generation and refuses.
    generation += 1;
    token = null;
    pairing = null;
    server?.revoke();
    await deps.removeFile(tokenPath).catch(() => undefined);
    return currentStatus(owner);
  }

  return {
    enable,
    disable,
    status: currentStatus,
    revoke,
    reissue,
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
