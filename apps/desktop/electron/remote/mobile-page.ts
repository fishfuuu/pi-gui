/**
 * The phone page, as one string so it ships inside the packaged app without an extra build step.
 *
 * It is deliberately small and inert: no framework, no remote assets, no markdown. Text from the
 * agent is inserted with `textContent`, so a transcript line cannot become markup or a network call.
 */
export const MOBILE_PAGE_HTML = `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="color-scheme" content="dark light" />
<title>pi-gui</title>
<link rel="manifest" href="/manifest.webmanifest" />
<link rel="apple-touch-icon" href="/icon-180.png" />
<style>
  :root {
    --bg:#f6f6f7; --card:#fff; --ink:#141517; --ink2:#5b6068; --ink3:#9aa0a8;
    --hair:rgb(20 21 23 / 9%); --chip:rgb(20 21 23 / 5%); --accent:#2f6fed; --accent-ink:#fff;
    --live:#3fa870; --shadow:0 1px 2px rgb(20 21 23 / 6%), 0 8px 24px rgb(20 21 23 / 6%);
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0c0d0f; --card:#16181b; --ink:#f2f3f5; --ink2:#a9aeb6; --ink3:#6f757d;
      --hair:rgb(255 255 255 / 9%); --chip:rgb(255 255 255 / 7%); --accent:#5b8dff; --live:#4fb47c;
      --shadow:0 1px 2px rgb(0 0 0 / 40%), 0 10px 28px rgb(0 0 0 / 35%); }
  }
  * { box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  /* Component rules below set display, which outranks the browser's [hidden] default. */
  [hidden] { display:none !important; }
  html,body { margin:0; height:100%; }
  body { background:var(--bg); color:var(--ink); height:100dvh; display:flex; flex-direction:column;
    font:16.5px/1.6 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;
    letter-spacing:.005em; }

  header { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:10px;
    padding:calc(10px + env(safe-area-inset-top)) 16px 10px;
    /* A distinct surface: the header must read as chrome, not as the first bubble. */
    background:var(--card); backdrop-filter:saturate(180%) blur(18px);
    border-bottom:.5px solid var(--hair); box-shadow:0 1px 3px rgb(20 21 23 / 5%); }
  header h1 { margin:0; font-size:16px; font-weight:600; letter-spacing:-.01em;
    overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  header p { margin:3px 0 0; font-size:12.5px; color:var(--ink3); overflow:hidden; white-space:nowrap;
    text-overflow:ellipsis; }
  .pill { display:inline-flex; align-items:center; gap:7px; height:30px; padding:0 12px; border-radius:999px;
    background:var(--chip); color:var(--ink2); font-size:12.5px; font-variant-numeric:tabular-nums; }
  .dot { width:6px; height:6px; border-radius:50%; background:var(--live); animation:breathe 1.8s ease-in-out infinite; }
  @keyframes breathe { 0%,100% { opacity:1; transform:scale(1) } 50% { opacity:.35; transform:scale(.82) } }

  main { flex:1; overflow-y:auto; -webkit-overflow-scrolling:touch; overscroll-behavior:contain;
    padding:16px 16px 8px; display:flex; flex-direction:column; gap:12px; }
  #rows { display:flex; flex-direction:column; gap:12px; }
  .row--user { align-self:flex-end; max-width:82%; padding:10px 15px; background:var(--accent);
    color:var(--accent-ink); border-radius:20px 20px 6px 20px; box-shadow:var(--shadow); }
  .row--user .prose, .row--user p { margin:0; }

  .prose { font-size:16.5px; line-height:1.62; word-break:break-word; }
  .prose p, .prose h3 { margin:0 0 10px; }
  .prose p:last-child, .prose ul:last-child, .prose pre:last-child { margin-bottom:0; }
  .prose h3 { font-size:16px; font-weight:650; letter-spacing:-.01em; }
  .prose ul { margin:0 0 10px; padding-left:20px; }
  .prose li { margin:2px 0; }
  .prose code { font:.88em/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; padding:2px 6px;
    border-radius:7px; background:var(--chip); }
  .prose pre { margin:0 0 10px; padding:13px 15px; border-radius:14px; background:var(--card);
    border:.5px solid var(--hair); box-shadow:var(--shadow); overflow-x:auto;
    font:.82em/1.55 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .prose pre code { padding:0; background:none; font-size:1em; }
  .prose .md-table { color:var(--ink2); }

  .act { align-self:flex-start; display:inline-flex; align-items:center; gap:7px; padding:6px 12px;
    background:var(--chip); color:var(--ink2); font-size:13px; border-radius:999px; }
  .act b { color:var(--ink3); font-weight:500; }
  .act::before { content:""; width:5px; height:5px; border-radius:50%; background:var(--ink3); opacity:.8; }

  .working { display:flex; padding:2px 0 6px; }
  .working .pill { background:transparent; padding:0 4px; color:var(--ink3); font-size:13px; }
  .working .pill::before { content:""; width:6px; height:6px; border-radius:50%; background:var(--live);
    animation:breathe 1.4s ease-in-out infinite; }

  .queued { list-style:none; margin:0 0 8px; padding:0; display:flex; flex-direction:column; gap:6px; }
  .queued li { font-size:13.5px; color:var(--ink2); background:var(--chip); border-radius:14px;
    padding:9px 13px; }
  .queued li b { color:var(--ink3); font-weight:500; margin-right:7px; }

  footer { position:sticky; bottom:0; padding:8px 12px calc(10px + env(safe-area-inset-bottom));
    background:var(--bg); }
  form { display:flex; align-items:flex-end; gap:8px; padding:7px 8px 7px 16px; background:var(--card);
    border:.5px solid var(--hair); border-radius:24px; box-shadow:var(--shadow); }
  textarea { flex:1; border:0; outline:0; resize:none; background:transparent; color:var(--ink);
    font:inherit; font-size:16.5px; max-height:132px; padding:7px 0; }
  textarea::placeholder { color:var(--ink3); }
  button { width:36px; height:36px; border:0; border-radius:999px; background:var(--accent);
    color:var(--accent-ink); font-size:16px; display:grid; place-items:center; }
  button[disabled] { background:var(--chip); color:var(--ink3); }
  .ghost { width:auto; height:30px; padding:0 12px; background:var(--chip); color:var(--ink2);
    font-size:13px; }
  .attach { width:34px; height:34px; padding:0; font-size:19px; line-height:1; background:var(--chip);
    color:var(--ink2); flex:none; }
  .attach-preview { display:flex; align-items:center; gap:10px; margin:0 4px 8px; padding:8px;
    background:var(--card); border:.5px solid var(--hair); border-radius:16px; box-shadow:var(--shadow); }
  .attach-preview img { width:56px; height:56px; object-fit:cover; border-radius:10px; }
  .note { margin:8px 6px 0; font-size:12.5px; color:var(--ink3); min-height:16px; }

  .sheet { position:fixed; inset:0; z-index:20; display:none; align-items:flex-end;
    background:rgb(0 0 0 / 34%); backdrop-filter:blur(2px); }
  .sheet.on { display:flex; }
  .sheet__panel { width:100%; max-height:78dvh; display:flex; flex-direction:column; gap:10px;
    padding:16px 14px calc(16px + env(safe-area-inset-bottom)); background:var(--bg);
    border-radius:24px 24px 0 0; box-shadow:0 -8px 40px rgb(0 0 0 / 22%); }
  .sheet__head { display:flex; align-items:center; gap:8px; }
  .sheet__head strong { flex:1; font-size:17px; font-weight:650; letter-spacing:-.01em; }
  .sheet__list { list-style:none; margin:0; padding:0; overflow-y:auto; display:flex; flex-direction:column; gap:7px; }
  .sheet__list li { padding:13px 15px; border-radius:16px; background:var(--card);
    border:.5px solid var(--hair); box-shadow:var(--shadow); }
  .sheet__list li span { font-size:15px; }
  .sheet__list li small { display:block; margin-top:3px; font-size:12.5px; color:var(--ink3); }
  .sheet__list li.on { border-color:var(--accent); box-shadow:0 0 0 1.5px var(--accent) inset; }

  .pair { position:fixed; inset:0; z-index:30; display:none; flex-direction:column;
    align-items:center; justify-content:center; overflow-y:auto;
    padding:calc(24px + env(safe-area-inset-top)) 20px calc(24px + env(safe-area-inset-bottom));
    background:var(--bg); }
  .pair.on { display:flex; }
  .pair > div { width:100%; max-width:360px; display:flex; flex-direction:column; gap:12px; }
  .pair h2 { font-size:18px; line-height:1.4; margin:0; }
  .pair input { width:100%; height:58px; text-align:center; font-size:26px; letter-spacing:.3em;
    border:.5px solid var(--hair); border-radius:16px; background:var(--card); color:var(--ink); }
  .pair button { width:100%; height:48px; border-radius:14px; font-size:16px; }
  .pair small { color:var(--ink3); font-size:13px; }
</style>
</head>
<body>
<header>
  <div style="flex:1;min-width:0"><h1 id="title">正在连接…</h1><p id="sub"></p></div>
  <div class="pill" id="run" hidden><i class="dot"></i><span id="elapsed">运行中</span></div>
  <button class="ghost" id="threads-btn" type="button">线程</button>
</header>
<main id="rows"></main>
<div class="working" id="working" hidden><div class="pill"><span id="workingText">Working</span></div></div>
<footer>
  <ul class="queued" id="queued" hidden></ul>
  <div class="attach-preview" id="preview" hidden>
  <img id="preview-img" alt="" />
  <button class="ghost" id="preview-clear" type="button">移除</button>
</div>
<form id="composer">
    <button class="ghost attach" id="attach" type="button" aria-label="添加图片">＋</button>
    <input id="file" type="file" accept="image/*" hidden />
    <textarea id="input" rows="1" placeholder="Ask anything"></textarea>
    <button id="send" type="submit" aria-label="发送" disabled>↑</button>
  </form>
  <p class="note" id="note"></p>
</footer>
<div class="pair" id="pair">
  <div>
    <h2 style="font-size:18px;margin:0">输入电脑上显示的配对码</h2>
    <input id="code" inputmode="text" autocapitalize="characters" autocomplete="one-time-code" maxlength="8" placeholder="8 位" />
    <button id="pairGo" type="button">配对</button>
    <small id="pairError"></small>
  </div>
</div>
<div class="sheet" id="sheet">
  <div class="sheet__panel">
    <div class="sheet__head">
      <strong>线程</strong>
      <button class="ghost" id="sheet-push" type="button">通知</button>
      <button class="ghost" id="sheet-new" type="button">新建</button>
      <button class="ghost" id="sheet-close" type="button">关闭</button>
    </div>
    <ul class="sheet__list" id="thread-list"></ul>
  </div>
</div>
<script>

(() => {
  const $ = (id) => document.getElementById(id);
  const rowsEl = $("rows");
  const rendered = new Map();
  const NEWLINE = String.fromCharCode(10);
  const state = {
    token: localStorage.getItem("pi-gui-token") || "",
    sessionId: "",
    generation: "",
    running: false,
    startedAt: 0,
    streaming: false,
    lastEventAt: 0,
    retryTimer: 0,
    backoff: 1200,
    pending: null,
    attachment: null,
  };

  const showPair = (on) => $("pair").classList.toggle("on", on);

  // crypto.randomUUID only exists in a secure context, and this page is served over plain http
  // inside the tailnet. getRandomValues works there, so the id is built from it instead.
  function newRequestId() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  const note = (text) => {
    $("note").textContent = text;
  };

  function forgetToken() {
    state.token = "";
    localStorage.removeItem("pi-gui-token");
    clearTimeout(state.retryTimer);
    state.retryTimer = 0;
    state.streaming = false;
    showPair(true);
  }

  async function api(path, init) {
    const response = await fetch(path, {
      ...(init || {}),
      headers: {
        ...((init && init.headers) || {}),
        authorization: "Bearer " + state.token,
        "content-type": "application/json",
      },
    });
    if (response.status === 401) {
      forgetToken();
      throw new Error("unauthorized");
    }
    return response;
  }

  function nodeFor(id) {
    let node = rendered.get(id);
    if (!node) {
      node = document.createElement("div");
      rendered.set(id, node);
      rowsEl.appendChild(node);
    }
    return node;
  }

  function applyEvent(event) {
    if (event.type === "remove") {
      const node = rendered.get(event.id);
      if (node) node.remove();
      rendered.delete(event.id);
      return;
    }
    const item = event.row;
    const node = nodeFor(item.id);
    node.className = item.role === "user" ? "row--user" : item.role === "tool" ? "act" : "prose";
    if (item.role === "tool") node.textContent = item.label || "使用了工具";
    else if (typeof item.html === "string") node.innerHTML = item.html;
    else node.textContent = item.text || "";
  }

  function renderQueued(snapshot) {
    const list = snapshot.queued || [];
    const element = $("queued");
    element.textContent = "";
    element.hidden = list.length === 0;
    for (const message of list) {
      const item = document.createElement("li");
      const label = document.createElement("b");
      label.textContent = "排队中";
      item.append(label, document.createTextNode(message.text));
      element.appendChild(item);
    }
  }

  function keepLatest(force) {
    if (force || rowsEl.scrollHeight - rowsEl.scrollTop - rowsEl.clientHeight < 80) {
      rowsEl.scrollTop = rowsEl.scrollHeight;
    }
  }

  function render(snapshot) {
    state.sessionId = snapshot.session.sessionId;
    state.generation = snapshot.generation;
    state.running = snapshot.session.status === "running" && Boolean(snapshot.session.runningSince);
    state.startedAt = snapshot.session.runningSince ? Date.parse(snapshot.session.runningSince) : 0;
    state.lastEventAt = Date.now();
    $("title").textContent = snapshot.session.title || "未命名线程";
    $("sub").textContent = [snapshot.session.workspaceName, snapshot.truncated ? "仅显示最近部分" : ""]
      .filter(Boolean)
      .join(" · ");
    $("run").hidden = !state.running;
    $("working").hidden = !state.running;
    rowsEl.textContent = "";
    rendered.clear();
    for (const item of snapshot.rows) applyEvent({ type: "upsert", row: item });
    renderQueued(snapshot);
    keepLatest(true);
  }

  function updateSession(session) {
    state.running = session.status === "running" && Boolean(session.runningSince);
    state.startedAt = session.runningSince ? Date.parse(session.runningSince) : 0;
    state.lastEventAt = Date.now();
    $("title").textContent = session.title || "未命名线程";
    $("run").hidden = !state.running;
    $("working").hidden = !state.running;
  }

  function scheduleReconnect() {
    if (!state.token || state.retryTimer) return;
    state.retryTimer = setTimeout(() => {
      state.retryTimer = 0;
      void connect();
    }, state.backoff);
    state.backoff = Math.min(state.backoff * 2, 10_000);
  }

  // The phone keeps its own target: opening a thread here never moves the desktop's selection.
  async function openSheet() {
    $("sheet").classList.add("on");
    const list = $("thread-list");
    list.textContent = "";
    let threads = [];
    try {
      const response = await api("/api/threads");
      threads = (await response.json()).threads || [];
    } catch (error) {
      note("线程列表没有取到");
      return;
    }
    for (const thread of threads) {
      const item = document.createElement("li");
      if (thread.sessionId === state.sessionId) item.className = "on";
      const title = document.createElement("span");
      title.textContent = thread.title || "未命名";
      const meta = document.createElement("small");
      meta.textContent = (thread.workspaceName || "") + (thread.status === "running" ? " · 运行中" : "");
      item.append(title, meta);
      item.addEventListener("click", async () => {
        try {
          const opened = await api("/api/target", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: thread.sessionId }),
          });
          if (!opened.ok) {
            note("打不开这个线程");
            return;
          }
          location.reload();
        } catch (error) {
          note("打不开这个线程");
        }
      });
      list.append(item);
    }
  }

  // Push needs a secure origin and a home-screen app; both are the user's to grant.
  function bytesFromBase64Url(value) {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
    const raw = atob(padded);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
    return bytes;
  }

  async function enablePush() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      note("这个页面还不支持通知（需要 https + 添加到主屏幕）");
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      note("通知权限没有开启");
      return;
    }
    try {
      const registration = await navigator.serviceWorker.ready;
      const response = await api("/api/push/key");
      const key = (await response.json()).key;
      if (!key) {
        note("电脑这边没有准备好推送");
        return;
      }
      const subscription =
        (await registration.pushManager.getSubscription()) ||
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: bytesFromBase64Url(key),
        }));
      const saved = await api("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      note(saved.ok ? "通知已开启：回合结束会提醒你" : "通知没有开成");
    } catch (error) {
      note("通知没有开成");
    }
  }

  async function newThread() {
    try {
      const created = await api("/api/threads", { method: "POST" });
      if (!created.ok) {
        note("新建失败");
        return;
      }
      location.reload();
    } catch (error) {
      note("新建失败");
    }
  }

  $("threads-btn").addEventListener("click", () => void openSheet());
  $("sheet-close").addEventListener("click", () => $("sheet").classList.remove("on"));
  $("sheet-new").addEventListener("click", () => void newThread());
  $("sheet-push").addEventListener("click", () => void enablePush());
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);

  async function connect() {
    if (state.streaming || !state.token) return;
    state.streaming = true;
    let response;
    try {
      response = await api("/api/stream", { method: "POST" });
    } catch (error) {
      state.streaming = false;
      if (String(error) !== "Error: unauthorized") scheduleReconnect();
      return;
    }
    state.backoff = 1200;
    if (!response.body) {
      state.streaming = false;
      scheduleReconnect();
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const read = await reader.read().catch(() => ({ done: true }));
      if (read.done) break;
      buffer += decoder.decode(read.value, { stream: true });
      let index;
      while ((index = buffer.indexOf(NEWLINE)) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type === "snapshot") render(event.snapshot);
        else if (event.type === "upsert" || event.type === "remove") {
          applyEvent(event);
          keepLatest(false);
        } else if (event.type === "session") updateSession(event.session);
        else if (event.type === "end" && event.reason === "revoked") {
          forgetToken();
          note("这台电脑已经取消配对");
          return;
        }
      }
    }
    state.streaming = false;
    scheduleReconnect();
  }

  async function pair(code) {
    $("pairError").textContent = "";
    const response = await fetch("/api/pair", { method: "POST", body: JSON.stringify({ code }) });
    if (!response.ok) {
      $("pairError").textContent = "配对码不对，或者已经过期";
      return;
    }
    const body = await response.json();
    state.token = body.token;
    localStorage.setItem("pi-gui-token", state.token);
    showPair(false);
    void connect();
  }

  $("pairGo").addEventListener("click", () => void pair($("code").value.trim().toUpperCase()));
  $("pair").addEventListener("keydown", (event) => {
    if (event.key === "Enter") $("pairGo").click();
  });

  const input = $("input");
  const sendButton = $("send");
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
    sendButton.disabled = input.value.trim().length === 0;
  });

  const readAsBase64 = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || "").split(",")[1] || "");
      reader.onerror = () => reject(new Error("read-failed"));
      reader.readAsDataURL(file);
    });

  $("attach").addEventListener("click", () => $("file").click());
  $("preview-clear").addEventListener("click", () => {
    state.attachment = null;
    $("file").value = "";
    $("preview").hidden = true;
    sendButton.disabled = input.value.trim().length === 0;
  });
  $("file").addEventListener("change", async () => {
    const file = ($("file").files || [])[0];
    if (!file) return;
    if (String(file.type || "").indexOf("image/") !== 0) {
      note("只能发图片");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      note("图片超过 10 MB，发不出去");
      $("file").value = "";
      return;
    }
    try {
      const data = await readAsBase64(file);
      state.attachment = {
        data,
        mimeType: file.type || "image/jpeg",
        name: file.name || "screenshot",
      };
      $("preview-img").src = "data:" + state.attachment.mimeType + ";base64," + data;
      $("preview").hidden = false;
      sendButton.disabled = false;
      note("");
    } catch (error) {
      note("这张图读不出来");
    }
  });

  $("composer").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.attachment && state.sessionId) {
      const attachment = state.attachment;
      const caption = input.value.trim();
      sendButton.disabled = true;
      input.value = "";
      input.style.height = "auto";
      const posted = await api(
        "/api/session/" + encodeURIComponent(state.sessionId) + "/image",
        { method: "POST", body: JSON.stringify({ ...attachment, text: caption }) },
      ).catch(() => null);
      if (!posted || !posted.ok) {
        input.value = caption;
        sendButton.disabled = false;
        note(
          posted && posted.status === 413
            ? "图片太大，发不出去"
            : posted && posted.status === 415
              ? "这个格式发不了，换成截图试试"
              : "图片没发出去，原文已留住",
        );
        return;
      }
      state.attachment = null;
      $("file").value = "";
      $("preview").hidden = true;
      note("已发送");
      return;
    }
    const typed = input.value.trim();
    // A retry keeps the text and its id, so the server can recognise the same attempt.
    if (!state.pending) {
      if (!typed || !state.sessionId) return;
      state.pending = { text: typed, requestId: newRequestId() };
    }
    input.value = "";
    input.style.height = "auto";
    sendButton.disabled = true;
    const pending = state.pending;
    const response = await api(
      "/api/session/" + encodeURIComponent(state.sessionId) + "/message",
      { method: "POST", body: JSON.stringify(pending) },
    ).catch(() => null);

    if (!response) {
      // The outcome is unknown, so the same id and text are retried rather than a fresh attempt.
      input.value = pending.text;
      sendButton.disabled = false;
      note("结果未知，可用同一句话重试");
      return;
    }
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      state.pending = null;
      input.value = pending.text;
      sendButton.disabled = false;
      note(failure.error === "command-not-supported" ? "手机端不能发送斜杠命令" : "没有发出，原文已留住");
      return;
    }
    const body = await response.json().catch(() => null);
    if (!body) {
      // A success we cannot read is still an unknown outcome: keep the id for the retry.
      input.value = pending.text;
      sendButton.disabled = false;
      note("结果未知，可用同一句话重试");
      return;
    }
    state.pending = null;
    if (response.ok) {
      note(body.outcome === "queued" ? "已排队 · 当前回合结束后发送" : "已发送");
      setTimeout(() => note(""), 4000);
      return;
    }
    input.value = pending.text;
    sendButton.disabled = false;
    note(body.error === "command-not-supported" ? "手机端不能发送斜杠命令" : "没有发出，原文已留住");
  });

  setInterval(() => {
    // A status that stops changing for a long time is stale, not busy: stop claiming the agent works.
    if (state.running && Date.now() - state.lastEventAt > 120_000) {
      state.running = false;
      $("run").hidden = true;
      $("working").hidden = true;
    }
    if (!state.running || !state.startedAt) return;
    const seconds = Math.max(0, Math.round((Date.now() - state.startedAt) / 1000));
    const label = seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
    $("elapsed").textContent = "运行中 " + label;
    $("workingText").textContent = "Working " + label;
  }, 1000);

  if (state.token) void connect();
  else showPair(true);
})();
</script>
</body>
</html>`;
