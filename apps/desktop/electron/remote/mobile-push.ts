import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

export interface PushSubscriptionRecord {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

export interface MobilePush {
  /** The key the page hands to pushManager.subscribe. */
  readonly publicKey: string;
  readonly subscriptions: () => readonly PushSubscriptionRecord[];
  readonly add: (record: PushSubscriptionRecord) => Promise<void>;
  readonly remove: (endpoint: string) => Promise<void>;
  /** A notification for every stored device; failures are counted, never thrown. */
  readonly send: (payload: { title: string; body: string; url?: string }) => Promise<number>;
}

const VAPID_FILE = "mobile-push-vapid.json";
const SUBS_FILE = "mobile-push-subscriptions.json";

/**
 * Web Push for the phone page.
 *
 * Keys and subscriptions live beside the token, `0600`, and are only created when the phone asks to
 * be notified. A send that fails is dropped: a stale subscription must never break the transcript.
 */
export async function createMobilePush(input: {
  readonly configDir: string;
  readonly readFile?: typeof readFile;
  readonly writeFile?: typeof writeFile;
  readonly requireModule?: (id: string) => unknown;
}): Promise<MobilePush> {
  const read = input.readFile ?? readFile;
  const write = input.writeFile ?? writeFile;
  const load = input.requireModule ?? createRequire(__filename);
  const vapidPath = `${input.configDir}/${VAPID_FILE}`;
  const subsPath = `${input.configDir}/${SUBS_FILE}`;

  const webpush = load("web-push") as {
    readonly generateVAPIDKeys: () => { publicKey: string; privateKey: string };
    readonly setVapidDetails: (subject: string, publicKey: string, privateKey: string) => void;
    readonly sendNotification: (
      subscription: PushSubscriptionRecord,
      payload: string,
    ) => Promise<{ statusCode: number }>;
  };

  let vapid: { publicKey: string; privateKey: string };
  try {
    vapid = JSON.parse(await read(vapidPath, "utf8")) as { publicKey: string; privateKey: string };
  } catch {
    vapid = webpush.generateVAPIDKeys();
    await write(vapidPath, JSON.stringify(vapid), { mode: 0o600 });
  }
  webpush.setVapidDetails("mailto:pi@localhost", vapid.publicKey, vapid.privateKey);

  let subs: PushSubscriptionRecord[] = [];
  try {
    subs = JSON.parse(await read(subsPath, "utf8")) as PushSubscriptionRecord[];
  } catch {
    subs = [];
  }
  const persist = () => write(subsPath, JSON.stringify(subs), { mode: 0o600 });

  return {
    publicKey: vapid.publicKey,
    subscriptions: () => [...subs],
    add: async (record) => {
      if (!record.endpoint || !record.keys?.p256dh || !record.keys?.auth) return;
      subs = [...subs.filter((item) => item.endpoint !== record.endpoint), record].slice(-10);
      await persist();
    },
    remove: async (endpoint) => {
      const next = subs.filter((item) => item.endpoint !== endpoint);
      if (next.length === subs.length) return;
      subs = next;
      await persist();
    },
    send: async (payload) => {
      let delivered = 0;
      for (const subscription of [...subs]) {
        try {
          await webpush.sendNotification(subscription, JSON.stringify(payload));
          delivered += 1;
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          // 404/410 mean the phone threw the subscription away; keeping it would only repeat that.
          if (status === 404 || status === 410) await persist().catch(() => undefined);
          if (status === 404 || status === 410) {
            subs = subs.filter((item) => item.endpoint !== subscription.endpoint);
            await persist().catch(() => undefined);
          }
        }
      }
      return delivered;
    },
  };
}
