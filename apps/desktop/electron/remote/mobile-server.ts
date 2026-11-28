import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { MOBILE_PAGE_HTML } from "./mobile-page";
import {
  authorize,
  matchRoute,
  pairingCodeValid,
  projectSnapshot,
  beginSend,
  type MobileRow,
  type MobileSnapshot,
  type SendLedger,
  type SendOutcome,
} from "./mobile-protocol";

/**
 * Everything the server needs from the app, injected. The server itself knows nothing about
 * Electron, sessions or files: it authenticates, routes and serializes, and asks the app for facts.
 */
export interface MobileAppPort {
  /** The pairing code currently shown in the desktop, and when it was issued. */
  pairingCode(): { readonly code: string; readonly issuedAt: number } | null;
  /** Consumes the code and mints the token the phone will keep. */
  redeemPairing(code: string): string | null;
  /** True while a token may still be used; revocation makes it false immediately. */
  tokenValid(token: string): boolean;
  /** The owning window's current selection, or null when nothing is selected. */
  bootstrap(): {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly generation: string;
  } | null;
  /** Snapshot for a target, or null when the target is no longer selected. */
  snapshot(target: { readonly workspaceId: string; readonly sessionId: string }): MobileSnapshot | null;
  /** Sends a text-only message; the caller has already deduplicated it. */
  send(input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly text: string;
  }): Promise<SendOutcome>;
  /** Transcript changes for the current target, as they happen. */
  subscribe(listener: () => void): () => void;
  audit(line: string): void;
}

export interface MobileServer {
  readonly port: number;
  readonly token: string;
  close(): Promise<void>;
  /** Broadcasts a fresh snapshot to every open stream. */
  refresh(): void;
  /** Drops every open stream, used on revoke, disable, window close and quit. */
  revoke(): void;
}

const MAX_BODY = 64 * 1024;
const HEARTBEAT_MS = 15_000;

/**
 * A loopback-only HTTP server for the phone client.
 *
 * The surface is four routes (see `matchRoute`); there is no handler for anything else, so a request
 * for settings or a terminal cannot reach code that would answer it. The phone always starts from a
 * full snapshot, so reconnecting is "ask again", not "replay a cursor".
 */
export async function startMobileServer(input: {
  readonly app: MobileAppPort;
  readonly port?: number;
  readonly now?: () => number;
}): Promise<MobileServer> {
  const { app } = input;
  const now = input.now ?? Date.now;
  const ledger: SendLedger = new Map();
  const streams = new Set<ServerResponse>();
  // The token does not exist until a phone proves it has the code: the server must not consume the
  // pairing code itself, or the only device that could ever pair would be the server.
  let token = "";

  const server: Server = createServer((request, response) => {
    void handle(request, response);
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    // The page and nothing else is public: it is the screen a phone shows before it has a token.
    if ((request.method ?? "GET") === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      respondHtml(response, MOBILE_PAGE_HTML);
      return;
    }
    const route = matchRoute(request.method ?? "GET", url.pathname);
    if (!route) {
      respond(response, 404, { error: "not-found" });
      return;
    }

    if (route.name === "pair") {
      const body = await readJson(request);
      const current = app.pairingCode();
      const code = typeof body?.code === "string" ? body.code : undefined;
      if (!current || !pairingCodeValid(code, current.code, now(), current.issuedAt)) {
        respond(response, 401, { error: "pairing-refused" });
        return;
      }
      const minted = app.redeemPairing(code as string);
      if (minted) token = minted;
      respond(response, minted ? 200 : 401, minted ? { token: minted } : { error: "pairing-refused" });
      return;
    }

    const presented = token.length > 0 && authorize(request.headers.authorization, token);
    if (!presented || !app.tokenValid(token)) {
      respond(response, 401, { error: "unauthorized" });
      return;
    }

    if (route.name === "bootstrap") {
      const target = app.bootstrap();
      respond(response, target ? 200 : 409, target ? { ...target } : { error: "no-selection" });
      return;
    }

    if (route.name === "stream") {
      const target = app.bootstrap();
      const snapshot = target ? app.snapshot(target) : null;
      if (!target || !snapshot) {
        respond(response, 409, { error: "no-selection" });
        return;
      }
      openStream(response, target, snapshot);
      return;
    }

    // message
    const target = app.bootstrap();
    if (!target || target.sessionId !== route.params.sessionId) {
      respond(response, 409, { error: "stale-selection" });
      return;
    }
    const body = await readJson(request);
    // Re-read after the body arrived: the owner may have switched threads while it was in flight.
    const current = app.bootstrap();
    if (!current || current.sessionId !== target.sessionId) {
      respond(response, 409, { error: "stale-selection" });
      return;
    }
    const text = typeof body?.text === "string" ? body.text : "";
    const requestId = typeof body?.requestId === "string" ? body.requestId : "";
    if (text.trim().length === 0 || requestId.length === 0) {
      respond(response, 400, { error: "bad-request" });
      return;
    }
    if (text.trimStart().startsWith("/")) {
      // The phone cannot drive extension commands; sending one as text would be a silent surprise.
      respond(response, 400, { error: "command-not-supported" });
      return;
    }
    const begun = beginSend(ledger, {
      requestId,
      scope: `${target.workspaceId}:${target.sessionId}`,
      body: text,
      now: now(),
      run: () =>
        app
          .send({ ...target, text })
          .catch((): SendOutcome => ({ accepted: false, outcome: "failed", code: "send-failed" })),
    });
    if (begun.kind === "conflict") {
      respond(response, 409, { error: "request-id-reused" });
      return;
    }
    // A retry waits for the first attempt's real answer instead of being told "accepted" early.
    const outcome = await begun.result;
    app.audit(`${now()} loopback message ${target.sessionId} ${Buffer.byteLength(text)}B`);
    respond(response, outcome.accepted ? 200 : 400, { ...outcome });
  }

  function openStream(
    response: ServerResponse,
    target: { readonly workspaceId: string; readonly sessionId: string },
    snapshot: MobileSnapshot,
  ): void {
    response.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    const write = (event: unknown) => response.write(`${JSON.stringify(event)}\n`);
    write({ type: "snapshot", snapshot });
    streams.add(response);

    const heartbeat = setInterval(() => {
      if (!app.tokenValid(token)) {
        stop("revoked");
        return;
      }
      // A stream belongs to the thread it started on; a switch ends it and the page re-subscribes.
      const current = app.bootstrap();
      if (!current || current.sessionId !== target.sessionId) {
        stop("reconnect");
        return;
      }
      const next = app.snapshot(target);
      if (!next) {
        stop("reconnect");
        return;
      }
      write({ type: "session", session: next.session, generation: next.generation });
      if (next.rows.length !== snapshot.rows.length) {
        write({ type: "snapshot", snapshot: next });
      }
      write({ type: "heartbeat" });
    }, HEARTBEAT_MS);

    function stop(reason?: string): void {
      clearInterval(heartbeat);
      if (reason) write({ type: "end", reason });
      streams.delete(response);
      response.end();
    }

    response.on("close", () => {
      clearInterval(heartbeat);
      streams.delete(response);
    });
  }

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port ?? 0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });

  return {
    port,
    get token() {
      return token;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const stream of streams) stream.end();
        streams.clear();
        server.close(() => resolve());
      }),
    refresh: () => {
      for (const stream of streams) {
        const target = app.bootstrap();
        const snapshot = target ? app.snapshot(target) : null;
        if (snapshot) stream.write(`${JSON.stringify({ type: "snapshot", snapshot })}\n`);
      }
    },
    revoke: () => {
      for (const stream of streams) stream.end();
      streams.clear();
    },
  };
}

function respondHtml(response: ServerResponse, html: string): void {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
    "cache-control": "no-store",
  });
  response.end(html);
}

function respond(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
