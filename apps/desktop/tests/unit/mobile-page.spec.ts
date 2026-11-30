import { expect, test } from "@playwright/test";
import { MOBILE_PAGE_HTML } from "../../electron/remote/mobile-page";

const snapshot = {
  type: "snapshot",
  snapshot: {
    generation: "g1",
    session: { sessionId: "s1", title: "Phone target", workspaceName: "wealth-lab", status: "idle" },
    rows: [{ id: "r1", position: 1, role: "assistant", text: "hello" }],
    truncated: false,
  },
};

/**
 * The page is served over plain http inside the tailnet, where `crypto.randomUUID` does not exist.
 * This drives the real page in a browser with that function removed, which is how a phone sees it.
 */
test("the page sends from an insecure origin", async ({ page }) => {
  const posts: { url: string; body: string }[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));

  await page.addInitScript(() => {
    window.localStorage.setItem("pi-gui-token", "t".repeat(64));
    // Exactly what an http origin gives you: no randomUUID.
    delete (window.crypto as { randomUUID?: unknown }).randomUUID;
  });
  await page.route("**/api/stream", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
      body: `${JSON.stringify(snapshot)}\n`,
    }),
  );
  await page.route("**/api/session/**", async (route) => {
    posts.push({ url: route.request().url(), body: route.request().postData() ?? "" });
    await route.fulfill({ status: 200, body: JSON.stringify({ accepted: true, outcome: "accepted" }) });
  });

  // Serve the page from an insecure origin, the way the phone sees it, and let the browser run it.
  await page.route("http://127.0.0.1:8000/", (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: MOBILE_PAGE_HTML }),
  );
  await page.goto("http://127.0.0.1:8000/");

  await expect(page.getByText("hello")).toBeVisible({ timeout: 10_000 });
  // Component styles must not outrank the hidden attribute: these are gone until they mean something.
  await expect(page.locator("#preview")).toBeHidden();
  await expect(page.locator("#working")).toBeHidden();
  await page.locator("#input").fill("从手机发的一句话");
  const send = page.locator("#send");
  await expect(send).toBeEnabled({ timeout: 5_000 });
  await send.click();

  await expect.poll(() => posts.length, { timeout: 10_000 }).toBe(1);
  expect(posts[0]?.url).toContain("/api/session/s1/message");
  expect(posts[0]?.body).toContain("从手机发的一句话");
  expect(posts[0]?.body).toMatch(/"requestId":"[0-9a-f]{32}"/);
  expect(errors).toEqual([]);
});

test("the phone can open another thread without touching the desktop", async ({ page }) => {
  const targets: string[] = [];
  const created: number[] = [];
  await page.addInitScript(() => {
    window.localStorage.setItem("pi-gui-token", "t".repeat(64));
  });
  await page.route("http://127.0.0.1:8000/", (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: MOBILE_PAGE_HTML }),
  );
  await page.route("**/api/stream", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
      body: `${JSON.stringify(snapshot)}\n`,
    }),
  );
  await page.route("**/api/threads", async (route) => {
    if (route.request().method() === "POST") {
      created.push(1);
      await route.fulfill({ status: 200, body: JSON.stringify({ workspaceId: "w1", sessionId: "s9" }) });
      return;
    }
    await route.fulfill({
      status: 200,
      body: JSON.stringify({
        threads: [
          { workspaceId: "w1", sessionId: "s1", title: "Phone target", workspaceName: "wealth-lab", status: "idle", updatedAt: "" },
          { workspaceId: "w1", sessionId: "s2", title: "另一个线程", workspaceName: "wealth-lab", status: "running", updatedAt: "" },
        ],
      }),
    });
  });
  await page.route("**/api/target", async (route) => {
    targets.push(route.request().postData() ?? "");
    await route.fulfill({ status: 200, body: JSON.stringify({ workspaceId: "w1", sessionId: "s2", generation: "g2" }) });
  });

  await page.goto("http://127.0.0.1:8000/");
  await expect(page.getByText("hello")).toBeVisible({ timeout: 10_000 });

  await page.locator("#threads-btn").click();
  await expect(page.getByText("另一个线程")).toBeVisible();
  await page.getByText("另一个线程").click();
  await expect.poll(() => targets.length, { timeout: 10_000 }).toBe(1);
  expect(targets[0]).toContain('"s2"');

  await page.goto("http://127.0.0.1:8000/");
  await page.locator("#threads-btn").click();
  await page.locator("#sheet-new").click();
  await expect.poll(() => created.length, { timeout: 10_000 }).toBe(1);
});
