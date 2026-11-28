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
  /** The owning window's current selection, or null when nothing is selected. */
  readonly selection: () => { readonly workspaceId: string; readonly sessionId: string } | null;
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
  let unsubscribe: (() => void) | null = null;
  let generation = 0;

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

  async function enable(): Promise<MobileAccessStatus> {
    if (server) return currentStatus();

    // Funnel and serve can share a hostname, and a status we cannot read proves nothing, so both
    // cases refuse rather than expose an agent that can run commands to the open internet.
    let status: { funnel: boolean; https: boolean };
    try {
      status = parseServeStatus(await deps.serveStatus());
    } catch {
      throw new MobileAccessError("serve-unavailable");
    }
    if (status.funnel) throw new MobileAccessError("funnel-enabled");
    if (!deps.selection()) throw new MobileAccessError("no-selection");

    generation += 1;
    pairing = { code: randomCode(), issuedAt: now() };

    const app: MobileAppPort = {
      pairingCode: () => (pairing ? { ...pairing } : null),
      redeemPairing: (code) => {
        if (!pairing || pairing.code !== code) return null;
        pairing = null;
        const token = randomBytes(32).toString("hex");
        void deps.writeFile(tokenPath, createHash("sha256").update(token).digest("hex"), 0o600);
        return token;
      },
      tokenValid: () => server !== null,
      bootstrap: () => {
        const target = deps.selection();
        return target ? { ...target, generation: `g${generation}` } : null;
      },
      snapshot: (target) => {
        const facts = deps.snapshot(target);
        if (!facts) return null;
        return projectSnapshot({
          generation: `g${generation}`,
          sessionId: facts.session.sessionId,
          sessionTitle: facts.session.title,
          workspaceName: facts.session.workspaceName,
          status: facts.session.status,
          ...(facts.session.runningSince ? { runningSince: facts.session.runningSince } : {}),
          rows: facts.rows,
        });
      },
      send: (input) => deps.send(input),
      subscribe: (listener) => deps.subscribe(listener),
      audit: (line) => {
        void deps.appendFile(auditPath, `${line}\n`);
      },
    };

    // A stable port means the phone's URL does not change every time access is re-enabled; if it is
    // taken, fall back to an ephemeral one rather than refusing to start.
    const preferred = deps.port ?? 47615;
    server = await startMobileServer({ app, port: preferred, now }).catch(() =>
      startMobileServer({ app, port: 0, now }),
    );
    unsubscribe = deps.subscribe(() => server?.refresh());
    return currentStatus();
  }

  async function disable(): Promise<MobileAccessStatus> {
    if (!server) return { enabled: false };
    unsubscribe?.();
    unsubscribe = null;
    pairing = null;
    await server.close();
    server = null;
    return { enabled: false };
  }

  async function revoke(): Promise<MobileAccessStatus> {
    server?.revoke();
    await deps.removeFile(tokenPath).catch(() => undefined);
    pairing = null;
    return currentStatus();
  }

  return {
    enable,
    disable,
    status: currentStatus,
    revoke,
    close: async () => {
      await disable();
    },
  };
}

function randomCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
}

export { auditLine };
