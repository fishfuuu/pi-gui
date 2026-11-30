import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { MOBILE_PAGE_HTML } from "./mobile-page";
import { ICON_180_PNG, ICON_512_PNG } from "./mobile-icons";
import {
  authorize,
  matchRoute,
  pairingCodeValid,
  projectSnapshot,
  snapshotFingerprint,
  beginSend,
  type SendOutcome,
  type SendLedger,
  type MobileSnapshot,
} from "./mobile-protocol";

/**
 * Everything the server needs from the app, injected. The server itself knows nothing about
 * Electron, sessions or files: it authenticates, routes and serializes, and asks the app for facts.
 *
 * This surface is read-only. A phone may watch one thread and nothing else, so there is no route that
 * can change a session, a setting or a queue.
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
  /** Threads the phone may open; titles only, never bodies. */
  threads(): readonly {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly title: string;
    readonly workspaceName: string;
    readonly status: string;
    readonly updatedAt: string;
  }[];
  /** Opens a thread for this phone alone; the window keeps its own selection. */
  selectThread(sessionId: string): {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly generation: string;
  } | null;
  /** Creates a real thread and makes it this phone's target. */
  createThread(
    fallbackWorkspaceId?: string,
  ): Promise<{ readonly workspaceId: string; readonly sessionId: string } | null>;
  /** Snapshot for a target, or null when that target is no longer readable. */
  snapshot(target: { readonly workspaceId: string; readonly sessionId: string }): MobileSnapshot | null;
  /** Text only; the caller has already deduplicated it and re-checked the target. */
  send(input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly text: string;
  }): Promise<SendOutcome>;
  /** One screenshot (base64) with an optional caption; the caller has already checked its limits. */
  sendImage(input: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly data: string;
    readonly name: string;
    readonly mimeType: string;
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
  /** Offers a fresh snapshot to every open stream, each judged against its own target. */
  refresh(): void;
  /** Drops every open stream, used on revoke, disable, window close and quit. */
  revoke(): void;
}

const MOBILE_SW_JS = `self.addEventListener("push", (event) => {
  let payload = { title: "pi-gui", body: "有新进展" };
  try { payload = Object.assign(payload, event.data.json()); } catch {}
  event.waitUntil(self.registration.showNotification(payload.title, {
    body: payload.body,
    badge: "/manifest.webmanifest",
    data: { url: "/" },
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then((list) => {
    for (const client of list) { if ("focus" in client) return client.focus(); }
    return self.clients.openWindow("/");
  }));
});
`;

const MOBILE_MANIFEST = JSON.stringify({
  name: "pi-gui",
  short_name: "pi-gui",
  start_url: "/",
  display: "standalone",
  background_color: "#f6f6f7",
  theme_color: "#f6f6f7",
  icons: [
    { src: "/icon-180.png", sizes: "180x180", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
});

const MAX_BODY = 64 * 1024;
/** A 10 MB screenshot is ~13.4 MB of base64, and the envelope is small. */
const MAX_IMAGE_BODY = 16 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/heic",
  "image/heif",
]);
const HEARTBEAT_MS = 15_000;
const MAX_BACKLOG_BYTES = 512 * 1024;

interface StreamTarget {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly generation: string;
}

interface OpenStream {
  readonly response: ServerResponse;
  readonly target: StreamTarget;
  wasRunning: boolean;
  sent: string;
  heartbeat?: NodeJS.Timeout;
  closed: boolean;
}

/**
 * A loopback-only HTTP server for the phone client.
 *
 * The surface is three routes (see `matchRoute`); there is no handler for anything else, so a request
 * for settings, a terminal or a message cannot reach code that would answer it. The phone always
 * starts from a full snapshot, so reconnecting is "ask again", not "replay a cursor".
 */
export async function startMobileServer(input: {
  readonly app: MobileAppPort;
  /** Web Push; absent when the platform could not provide it. */
  readonly push?: {
    readonly publicKey: string;
    readonly add: (record: {
      readonly endpoint: string;
      readonly keys: { readonly p256dh: string; readonly auth: string };
    }) => Promise<void>;
    readonly send: (payload: { title: string; body: string }) => Promise<number>;
  };
  readonly port?: number;
  readonly now?: () => number;
}): Promise<MobileServer> {
  const { app } = input;
  const now = input.now ?? Date.now;
  const streams = new Set<OpenStream>();
  // Every socket is tracked so shutdown is bounded: a client that never finishes reading cannot keep
  // the app alive waiting for it.
  const sockets = new Set<import("node:net").Socket>();
  const ledger: SendLedger = new Map();
  // The token does not exist until a phone proves it has the code: the server must not consume the
  // pairing code itself, or the only device that could ever pair would be the server.
  let token = "";

  const server: Server = createServer((request, response) => {
    // Nothing about one bad request may reach the main process as an unhandled rejection.
    void handle(request, response).catch(() => {
      respond(response, 500, { error: "internal" });
    });
  });

  /** One rule for both paths: a stream only speaks about the thread it was opened for. */
  function stillValid(stream: OpenStream): boolean {
    if (stream.closed) return false;
    const current = app.bootstrap();
    if (!current) return false;
    return (
      current.workspaceId === stream.target.workspaceId &&
      current.sessionId === stream.target.sessionId &&
      current.generation === stream.target.generation
    );
  }

  function writeEvent(stream: OpenStream, event: unknown): boolean {
    if (stream.closed) return false;
    if (stream.response.writableLength > MAX_BACKLOG_BYTES) {
      stopStream(stream, "slow-client");
      return false;
    }
    stream.response.write(`${JSON.stringify(event)}\n`);
    // Checked after the write too: one snapshot can exceed the budget by itself, and the socket is
    // dropped rather than buffered.
    if (stream.response.writableLength > MAX_BACKLOG_BYTES) {
      stream.response.destroy();
      stopStream(stream, "slow-client");
      return false;
    }
    return true;
  }

  function stopStream(stream: OpenStream, reason?: string): void {
    if (stream.closed) return;
    stream.closed = true;
    // The timer goes first: nothing may write between ending the body and the socket closing.
    if (stream.heartbeat) clearInterval(stream.heartbeat);
    stream.heartbeat = undefined;
    streams.delete(stream);
    if (reason) stream.response.write(`${JSON.stringify({ type: "end", reason })}\n`);
    stream.response.end();
  }

  function offer(stream: OpenStream): void {
    if (!stillValid(stream)) {
      stopStream(stream, "reconnect");
      return;
    }
    const snapshot = app.snapshot(stream.target);
    if (!snapshot) {
      stopStream(stream, "reconnect");
      return;
    }
    // A turn that just finished is the one moment the phone is not looking at the page.
    const running = snapshot.session.status === "running";
    if (stream.wasRunning && !running) {
      void input.push
        ?.send({ title: snapshot.session.title || "pi-gui", body: "回答完了" })
        .catch(() => undefined);
    }
    stream.wasRunning = running;
    const fingerprint = snapshotFingerprint(snapshot);
    if (fingerprint === stream.sent) return;
    stream.sent = fingerprint;
    writeEvent(stream, { type: "snapshot", snapshot });
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    // The page and nothing else is public: it is the screen a phone shows before it has a token.
    if ((request.method ?? "GET") === "GET" && (url.pathname === "/icon-180.png" || url.pathname === "/icon-512.png")) {
      respondBytes(
        response,
        Buffer.from(url.pathname === "/icon-180.png" ? ICON_180_PNG : ICON_512_PNG, "base64"),
        "image/png",
      );
      return;
    }
    if ((request.method ?? "GET") === "GET" && url.pathname === "/sw.js") {
      respondText(response, MOBILE_SW_JS, "text/javascript; charset=utf-8");
      return;
    }
    if ((request.method ?? "GET") === "GET" && url.pathname === "/manifest.webmanifest") {
      respondText(response, MOBILE_MANIFEST, "application/manifest+json; charset=utf-8");
      return;
    }
    if ((request.method ?? "GET") === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      respondHtml(response, MOBILE_PAGE_HTML);
      return;
    }
    const route = matchRoute(request.method ?? "GET", url.pathname);
    if (!route) {
      app.audit(`${now()} loopback unknown ${request.method ?? "GET"} ${url.pathname.slice(0, 120)}`);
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
      app.audit(`${now()} loopback pair ${minted ? "accepted" : "refused"}`);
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

    if (route.name === "push-key") {
      respond(response, input.push ? 200 : 501, input.push ? { key: input.push.publicKey } : { error: "no-push" });
      return;
    }

    if (route.name === "push-subscribe") {
      const body = await readJson(request);
      const subscription = body?.subscription as
        | { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
        | undefined;
      if (!input.push) {
        respond(response, 501, { error: "no-push" });
        return;
      }
      if (!subscription?.endpoint || !subscription.keys?.p256dh || !subscription.keys.auth) {
        respond(response, 400, { error: "bad-subscription" });
        return;
      }
      await input.push.add({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      });
      app.audit(`${now()} loopback push subscribed`);
      respond(response, 200, { ok: true });
      return;
    }

    if (route.name === "threads") {
      respond(response, 200, { threads: app.threads() });
      return;
    }

    if (route.name === "target") {
      const body = await readJson(request);
      const wanted = typeof body?.sessionId === "string" ? body.sessionId : "";
      if (!app.tokenValid(token)) {
        respond(response, 401, { error: "revoked" });
        return;
      }
      const opened = app.selectThread(wanted);
      if (!opened) {
        respond(response, 404, { error: "unknown-thread" });
        return;
      }
      app.audit(`${now()} loopback target ${opened.sessionId}`);
      respond(response, 200, { ...opened });
      return;
    }

    if (route.name === "threads-new") {
      const target = app.bootstrap();
      const created = await app.createThread(target?.workspaceId);
      if (!created) {
        respond(response, 409, { error: "no-workspace" });
        return;
      }
      app.audit(`${now()} loopback thread created ${created.sessionId}`);
      respond(response, 200, { ...created });
      return;
    }

    if (route.name === "image") {
      const target = app.bootstrap();
      if (!target || target.sessionId !== route.params.sessionId) {
        app.audit(`${now()} loopback image stale target=${target?.sessionId ?? "none"}`);
        respond(response, 409, { error: "stale-selection" });
        return;
      }
      const body = await readJson(request, MAX_IMAGE_BODY);
      const data = typeof body?.data === "string" ? body.data : "";
      const mimeType = typeof body?.mimeType === "string" ? body.mimeType : "";
      const name = typeof body?.name === "string" && body.name.length > 0 ? body.name : "screenshot";
      const text = typeof body?.text === "string" ? body.text : "";
      if (!IMAGE_TYPES.has(mimeType)) {
        app.audit(`${now()} loopback image ${target.sessionId} unsupported`);
        respond(response, 415, { error: "unsupported-image" });
        return;
      }
      const bytes = Math.floor((data.length * 3) / 4);
      if (bytes === 0 || bytes > MAX_IMAGE_BYTES) {
        app.audit(`${now()} loopback image ${target.sessionId} too-large ${bytes}`);
        respond(response, 413, { error: "image-too-large", limitBytes: MAX_IMAGE_BYTES });
        return;
      }
      if (!app.tokenValid(token) || app.bootstrap()?.sessionId !== target.sessionId) {
        respond(response, 409, { error: "stale-selection" });
        return;
      }
      app.audit(`${now()} loopback image ${target.sessionId} ${bytes}B start`);
      const outcome = await app
        .sendImage({
          workspaceId: target.workspaceId,
          sessionId: target.sessionId,
          data,
          name,
          mimeType,
          text,
        })
        .catch(() => null);
      app.audit(`${now()} loopback image ${target.sessionId} ${outcome?.outcome ?? "failed"}`);
      if (!outcome) {
        respond(response, 502, { error: "send-failed" });
        return;
      }
      respond(response, 200, { accepted: outcome.accepted, outcome: outcome.outcome });
      return;
    }

    if (route.name === "message") {
      const target = app.bootstrap();
      if (!target || target.sessionId !== route.params.sessionId) {
        respond(response, 409, { error: "stale-selection" });
        return;
      }
      const body = await readJson(request);
      const text = typeof body?.text === "string" ? body.text : "";
      const requestId = typeof body?.requestId === "string" ? body.requestId : "";
      if (text.trim().length === 0 || requestId.length === 0) {
        app.audit(`${now()} loopback message ${target.sessionId} bad-request`);
        respond(response, 400, { error: "bad-request" });
        return;
      }
      if (text.trimStart().startsWith("/")) {
        // The phone cannot drive extension commands; sending one as text would be a surprise.
        respond(response, 400, { error: "command-not-supported" });
        return;
      }
      // Re-read after the body: the grant may have been revoked or retargeted while it arrived.
      if (!app.tokenValid(token)) {
        app.audit(`${now()} loopback message ${target.sessionId} revoked`);
        respond(response, 401, { error: "revoked" });
        return;
      }
      const current = app.bootstrap();
      if (!current || current.sessionId !== target.sessionId) {
        respond(response, 409, { error: "stale-selection" });
        return;
      }
      app.audit(`${now()} loopback message ${target.sessionId} ${Buffer.byteLength(text)}B start`);
      const begun = beginSend(ledger, {
        requestId,
        scope: `${target.workspaceId}:${target.sessionId}`,
        body: text,
        now: now(),
        run: () =>
          app.send({ ...target, text }).catch(
            (): SendOutcome => ({ accepted: false, outcome: "failed", code: "send-failed" }),
          ),
      });
      if (begun.kind === "conflict") {
        app.audit(`${now()} loopback message ${target.sessionId} conflict`);
        respond(response, 409, { error: "request-id-reused" });
        return;
      }
      const outcome = await begun.result;
      // Each refusal keeps its own meaning: a revoked grant is not a bad request, and a retry is
      // not a new send.
      const status = outcome.accepted
        ? 200
        : outcome.code === "revoked"
          ? 401
          : outcome.code === "stale-selection"
            ? 409
            : 502;
      app.audit(
        `${now()} loopback message ${target.sessionId} ${Buffer.byteLength(text)}B ` +
          `${outcome.accepted ? outcome.outcome : (outcome.code ?? "failed")}${begun.kind === "replay" ? " replay" : ""}`,
      );
      respond(response, status, { ...outcome });
      return;
    }

    // stream
    const target = app.bootstrap();
    const snapshot = target ? app.snapshot(target) : null;
    if (!target || !snapshot) {
      respond(response, 409, { error: "no-selection" });
      return;
    }
    openStream(response, target, snapshot);
  }

  function openStream(
    response: ServerResponse,
    target: StreamTarget,
    snapshot: MobileSnapshot,
  ): void {
    response.writeHead(200, {
      "content-type": "application/x-ndjson",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    const stream: OpenStream = {
      response,
      target,
      sent: snapshotFingerprint(snapshot),
      wasRunning: snapshot.session.status === "running",
      closed: false,
    };
    streams.add(stream);
    app.audit(`${now()} loopback stream ${target.sessionId}`);
    response.on("close", () => {
      stream.closed = true;
      if (stream.heartbeat) clearInterval(stream.heartbeat);
      stream.heartbeat = undefined;
      streams.delete(stream);
    });

    writeEvent(stream, { type: "snapshot", snapshot });
    stream.heartbeat = setInterval(() => {
      if (!app.tokenValid(token)) {
        stopStream(stream, "revoked");
        return;
      }
      offer(stream);
      if (stream.closed) return;
      writeEvent(stream, { type: "heartbeat" });
    }, HEARTBEAT_MS);
  }

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port ?? 0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    port,
    get token() {
      return token;
    },
    close: async () => {
      for (const stream of [...streams]) stopStream(stream);
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      // Bounded: whatever has not drained after a short grace is destroyed, so quit cannot hang.
      const grace = setTimeout(() => {
        for (const socket of [...sockets]) socket.destroy();
      }, 250);
      await closed;
      clearTimeout(grace);
      for (const socket of [...sockets]) socket.destroy();
    },
    refresh: () => {
      for (const stream of [...streams]) offer(stream);
    },
    revoke: () => {
      token = "";
      for (const stream of [...streams]) stopStream(stream, "revoked");
    },
  };
}

async function readJson(
  request: IncomingMessage,
  limit = MAX_BODY,
): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function respondBytes(response: ServerResponse, body: Buffer, contentType: string): void {
  response.writeHead(200, { "content-type": contentType, "cache-control": "max-age=86400" });
  response.end(body);
}

function respondText(response: ServerResponse, body: string, contentType: string): void {
  response.writeHead(200, { "content-type": contentType, "cache-control": "no-store" });
  response.end(body);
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
  if (response.headersSent) {
    response.end();
    return;
  }
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}
