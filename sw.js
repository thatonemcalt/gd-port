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
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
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
