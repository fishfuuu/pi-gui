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
<style>
  :root {
    --bg:#fafafa; --ink:#17181a; --ink2:#5d6167; --ink3:#8b9097;
    --hair:rgb(23 24 26 / 8%); --chip:rgb(23 24 26 / 5%); --field:#fff; --accent:#2f6fed; --live:#46a06f;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0b0c0d; --ink:#f0f1f2; --ink2:#b6babe; --ink3:#7c8288;
      --hair:rgb(255 255 255 / 8%); --chip:rgb(255 255 255 / 7%); --field:#17191b;
      --accent:#7aa2ff; --live:#4fb47c; }
  }
  * { box-sizing:border-box; }
  html,body { margin:0; height:100%; }
  body { background:var(--bg); color:var(--ink); font:16px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;
    display:flex; flex-direction:column; height:100dvh; }
  header { display:flex; align-items:center; gap:10px; padding:10px 14px; border-bottom:.5px solid var(--hair); }
  header h1 { margin:0; font-size:15px; font-weight:600; flex:1; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  header p { margin:2px 0 0; font-size:12px; color:var(--ink3); }
  .pill { display:inline-flex; align-items:center; gap:6px; height:32px; padding:0 12px; border-radius:999px;
    background:var(--chip); color:var(--ink2); font-size:13px; }
  .dot { width:7px; height:7px; border-radius:50%; background:var(--live); animation:pulse 1.6s infinite; }
  @keyframes pulse { 50% { opacity:.3 } }
  main { flex:1; overflow-y:auto; overscroll-behavior:contain; padding:14px 16px 8px; display:flex; flex-direction:column; gap:10px; }
  .row--user { align-self:flex-end; max-width:84%; padding:10px 14px; background:var(--chip);
    border-radius:20px 20px 6px 20px; font-size:17px; }
  .prose { font-size:17px; line-height:1.62; word-break:break-word; }
  .prose p, .prose h3 { margin:0 0 10px; }
  .prose h3 { font-size:17px; font-weight:600; }
  .prose ul { margin:0 0 10px; padding-left:22px; }
  .prose code { font-size:15px; padding:1px 5px; border-radius:6px; background:var(--chip); }
  .prose pre { margin:0 0 10px; padding:12px 14px; border-radius:14px; background:var(--chip);
    overflow-x:auto; font-size:14px; line-height:1.5; }
  .prose pre code { padding:0; background:none; font-size:inherit; }
  .act { color:var(--ink2); font-size:15px; }
  .act b { color:var(--ink3); font-weight:400; }
  .working { display:flex; justify-content:center; padding:6px 0 10px; }
  footer { padding:0 12px calc(10px + env(safe-area-inset-bottom)); }
  form { display:flex; align-items:flex-end; gap:8px; padding:8px 10px 8px 14px; background:var(--field);
    border:.5px solid var(--hair); border-radius:26px; }
  textarea { flex:1; border:0; outline:0; resize:none; background:transparent; color:var(--ink);
    font:inherit; font-size:17px; max-height:120px; padding:6px 0; }
  button { width:38px; height:38px; border:0; border-radius:999px; background:var(--accent); color:#fff; font-size:17px; }
  button[disabled] { background:var(--chip); color:var(--ink3); }
  .queued { list-style:none; margin:0 4px 8px; padding:0; display:flex; flex-direction:column; gap:6px; }
  .queued li { font-size:14px; color:var(--ink2); background:var(--chip); border-radius:12px; padding:8px 12px; }
  .queued li b { color:var(--ink3); font-weight:400; margin-right:6px; }
  .note { margin:6px 4px 0; font-size:13px; color:var(--ink3); min-height:18px; }
  .ghost { width:auto; height:32px; padding:0 12px; background:var(--chip); color:var(--ink2);
    font-size:13px; }
  .sheet { position:fixed; inset:0; display:none; align-items:flex-end; background:rgb(0 0 0 / 32%); }
  .sheet.on { display:flex; }
  .sheet__panel { width:100%; max-height:76dvh; display:flex; flex-direction:column; gap:8px;
    padding:14px 14px calc(14px + env(safe-area-inset-bottom)); background:var(--bg);
    border-radius:20px 20px 0 0; }
  .sheet__head { display:flex; align-items:center; gap:10px; }
  .sheet__head strong { flex:1; font-size:16px; }
  .sheet__list { list-style:none; margin:0; padding:0; overflow-y:auto; display:flex; flex-direction:column; gap:6px; }
  .sheet__list li { padding:12px 14px; border-radius:14px; background:var(--chip); }
  .sheet__list li small { display:block; margin-top:2px; font-size:12px; color:var(--ink3); }
  .sheet__list li.on { outline:1.5px solid var(--accent); }
  .pair { position:fixed; inset:0; display:none; place-items:center; padding:24px; background:var(--bg); }
  .pair.on { display:grid; }
  .pair div { width:100%; max-width:340px; text-align:center; }
  .pair input { width:100%; margin:14px 0; padding:12px; font:600 20px/1 ui-monospace,monospace;
    text-align:center; letter-spacing:.3em; text-transform:uppercase; color:var(--ink);
    background:var(--field); border:.5px solid var(--hair); border-radius:14px; }
  .pair button { width:100%; height:44px; }
  .pair small { display:block; margin-top:10px; color:var(--ink3); font-size:12px; }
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
  <form id="composer">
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
    retryTimer: 0,
    backoff: 1200,
    pending: null,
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
    state.running = snapshot.session.status === "running";
    state.startedAt = snapshot.session.runningSince ? Date.parse(snapshot.session.runningSince) : 0;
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
    state.running = session.status === "running";
    state.startedAt = session.runningSince ? Date.parse(session.runningSince) : 0;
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

  $("composer").addEventListener("submit", async (event) => {
    event.preventDefault();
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
