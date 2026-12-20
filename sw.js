// Service worker for the github.io wrapper of the Geometry Dash web port.
// It adds COOP/COEP headers to the page (so SharedArrayBuffer works on a static host)
// and proxies game files under ./webport/ from the Oracle box with basic auth.
// No credentials are stored in this file. They live only in the browser.

const ORACLE = "https://147.224.217.220.nip.io/webport/";
const SCOPE_PATH = new URL(self.registration.scope).pathname; // e.g. "/gd-port/"
const PROXY_PREFIX = SCOPE_PATH + "webport/";

let memAuth = null;

// ---- tiny IndexedDB store (survives service worker restarts) ----
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("gdport-auth", 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains("kv")) req.result.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSet(key, value) {
  const db = await idbOpen();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}
async function idbGet(key) {
  const db = await idbOpen();
  const value = await new Promise((resolve, reject) => {
    const req = db.transaction("kv", "readonly").objectStore("kv").get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return value;
}
async function idbDel(key) {
  const db = await idbOpen();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").delete(key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

async function getAuth() {
  if (memAuth) return memAuth;
  try {
    const v = await idbGet("auth");
    if (v && typeof v.u === "string" && typeof v.p === "string") {
      memAuth = { u: v.u, p: v.p };
      return memAuth;
    }
  } catch {}
  return null;
}
async function setAuth(u, p) {
  memAuth = { u, p };
  try { await idbSet("auth", { u, p }); } catch {}
}
async function clearAuth() {
  memAuth = null;
  try { await idbDel("auth"); } catch {}
}

function basic(creds) {
  const bytes = new TextEncoder().encode(creds.u + ":" + creds.p);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return "Basic " + btoa(bin);
}

self.addEventListener("message", (event) => {
  const d = event.data || {};
  if (d.type === "set-auth") {
    event.waitUntil(
      setAuth(String(d.username || ""), String(d.password || "")).then(
        () => { try { event.ports[0] && event.ports[0].postMessage({ ok: true }); } catch {} },
        (e) => { try { event.ports[0] && event.ports[0].postMessage({ ok: false, error: String(e) }); } catch {} },
      ),
    );
  } else if (d.type === "clear-auth") {
    event.waitUntil(clearAuth());
  }
});

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function harden(headers) {
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
}

function dropEncoding(headers) {
  headers.delete("content-encoding");
  headers.delete("content-length");
}

function textResponse(status, text) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cross-Origin-Resource-Policy": "same-origin" },
  });
}

async function handleNavigation(request) {
  try {
    const res = await fetch(request);
    const headers = new Headers(res.headers);
    dropEncoding(headers);
    harden(headers);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  } catch (e) {
    return textResponse(503, "Offline");
  }
}

function patchTouch(s) {
  const pairs = [
    ["    #tc-kb { position: fixed; left: -1000px; top: 0; opacity: 0; }", "    #tc-kb { position: fixed; left: 0; bottom: 0; width: 1px; height: 1px; padding: 0; margin: 0; border: 0; opacity: 0.01; font-size: 16px; background: transparent; color: transparent; caret-color: transparent; pointer-events: none; z-index: 5; -webkit-user-select: text !important; user-select: text !important; -webkit-touch-callout: default; }"],
    ["        b.addEventListener(\"pointerdown\", (e) => {\n          (e.preventDefault(), e.stopPropagation(), fn(b));\n        }),", "        b.addEventListener(\"mousedown\", (e) => {\n          (e.preventDefault(), e.stopPropagation());\n        }),\n        b.addEventListener(\"pointerdown\", (e) => {\n          (e.preventDefault(), e.stopPropagation(), fn(b));\n        }),"],
    ["  const press = (vk) => {\n      (send({ t: \"key\", vk, down: !0 }), send({ t: \"key\", vk, down: !1 }));\n    },", "  let kbWanted = !1;\n  const openKb = () => {\n      kbWanted = !0;\n      try { kb.focus({ preventScroll: !0 }); } catch { kb.focus(); }\n    },\n    closeKb = () => {\n      kbWanted = !1;\n      document.activeElement === kb && kb.blur();\n    };\n  (kb.addEventListener(\"focus\", () => { kbWanted = !0; }),\n    kb.addEventListener(\"blur\", () => { kbWanted = !1; }));\n  const press = (vk) => {\n      (send({ t: \"key\", vk, down: !0 }), send({ t: \"key\", vk, down: !1 }));\n    },"],
    ["e.key === \"Enter\" && kb.blur()", "e.key === \"Enter\" && closeKb()"],
    ["(press(VK.enter), kb.blur());", "(press(VK.enter), closeKb());"],
    ["    #tc .s { width: calc(var(--u) * .66); height: calc(var(--u) * .66); border-radius: calc(var(--u) * .2); }\n", "    #tc .s { width: calc(var(--u) * .66); height: calc(var(--u) * .66); border-radius: calc(var(--u) * .2); }\n    #tc .tab { font-size: clamp(9px, 2.1vmin, 13px); font-weight: 700; letter-spacing: .4px; }\n"],
    ["    tapBtn(\"keys\", `right:calc(var(--g) * 3.0 + var(--u) * 2.64 + ${R}); top:calc(var(--g) + ${T})`, () => {\n      document.activeElement === kb ? kb.blur() : kb.focus();\n    }));", "    (() => {\n      const b = tapBtn(\"keys\", `right:calc(var(--g) * 3.0 + var(--u) * 2.64 + ${R}); top:calc(var(--g) + ${T})`, () => {});\n      b.addEventListener(\"click\", (e) => {\n        (e.preventDefault(), e.stopPropagation(), kbWanted ? closeKb() : openKb());\n      });\n    })(),\n    (() => {\n      const b = document.createElement(\"div\");\n      (b.className = \"b s x tab\"),\n        (b.textContent = \"TAB\"),\n        (b.setAttribute(\"aria-label\", \"Tab key\")),\n        (b.style.cssText = `right:calc(var(--g) * 4.0 + var(--u) * 3.96 + ${R}); top:calc(var(--g) + ${T})`),\n        b.addEventListener(\"mousedown\", (e) => {\n          (e.preventDefault(), e.stopPropagation());\n        }),\n        b.addEventListener(\"pointerdown\", (e) => {\n          (e.preventDefault(), e.stopPropagation());\n        }),\n        b.addEventListener(\"click\", (e) => {\n          (e.preventDefault(), e.stopPropagation());\n          for (const type of [\"keydown\", \"keyup\"]) {\n            const ev = new KeyboardEvent(type, { key: \"Tab\", code: \"Tab\", keyCode: 9, which: 9, bubbles: true, cancelable: true });\n            try {\n              ev.keyCode !== 9 && Object.defineProperty(ev, \"keyCode\", { get: () => 9 });\n              ev.which !== 9 && Object.defineProperty(ev, \"which\", { get: () => 9 });\n            } catch {}\n            cv.dispatchEvent(ev);\n          }\n        }),\n        tc.appendChild(b);\n    })());"],
    ["document.activeElement === kb && !imeOn && kb.blur();", "(document.activeElement === kb || kbWanted) && !imeOn && closeKb();"],
  ];
  if (!s.includes(pairs[0][0])) return s;
  for (const [a, b] of pairs) {
    if (!s.includes(a)) return s;
    s = s.replace(a, b);
  }
  return s;
}

async function handleProxy(request) {
  const url = new URL(request.url);
  const rest = url.pathname.slice(PROXY_PREFIX.length);
  const target = ORACLE + rest + url.search;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse(405, "Method not allowed");
  }
  const creds = await getAuth();
  if (!creds) return textResponse(401, "Login required");

  const upHeaders = new Headers();
  upHeaders.set("Authorization", basic(creds));
  const range = request.headers.get("range");
  if (range) upHeaders.set("Range", range);

  let res;
  try {
    res = await fetch(target, {
      method: request.method,
      headers: upHeaders,
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      redirect: "follow",
    });
  } catch (e) {
    return textResponse(502, "Could not reach the game server");
  }

  if (res.status === 401 || res.status === 403) {
    await clearAuth();
    return textResponse(res.status, "Wrong username or password");
  }

  const headers = new Headers();
  for (const name of ["content-type", "content-range", "accept-ranges", "etag", "last-modified", "cache-control", "x-gd-status"]) {
    const v = res.headers.get(name);
    if (v) headers.set(name, v);
  }
  harden(headers);
  if (rest === "vx61/page/touch.js" && res.status === 200 && request.method === "GET") {
    const text = await res.text();
    let out = text;
    try { out = patchTouch(text); } catch {}
    return new Response(out, { status: res.status, statusText: res.statusText, headers });
  }
  return new Response(request.method === "HEAD" ? null : res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate" && url.pathname.startsWith(SCOPE_PATH)) {
    event.respondWith(handleNavigation(request));
    return;
  }
  if (url.pathname.startsWith(PROXY_PREFIX)) {
    event.respondWith(handleProxy(request));
  }
});
