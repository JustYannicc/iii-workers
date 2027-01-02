// The JavaScript web-sessions runs in a page through browser::execute. Every script is a fixed
// body with its arguments passed as one JSON literal, so nothing a caller gives becomes code.
import type { CheckStorage, FetchOptions, TradeEnd } from "./browser.ts";
import type { Field, Target } from "./contracts.ts";
import type { CodeFrom } from "./site-shape.ts";

const withArgs = (args: unknown, body: string): string =>
  `const args = ${JSON.stringify(args)};\n${body}`;

// browser::navigate only takes allowed schemes. This leaves the document without
// requesting a page from the site or closing the tab that owns sessionStorage.
export const leave = 'location.replace("about:blank"); return true;';

// Finds the first visible element for a target: a CSS selector, or a control whose text,
// value or label is the given text (exact first, then contained), case and spacing aside.
const FIND = `
const visible = (el) => {
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
};
const norm = (s) => (s ?? "").replace(/\\s+/g, " ").trim().toLowerCase();
const find = (target) => {
  if (target.css !== undefined) {
    return [...document.querySelectorAll(target.css)].find(visible) ?? null;
  }
  const want = norm(target.text);
  const all = [...document.querySelectorAll(
    'a,button,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],input[type=submit],input[type=button],label,summary'
  )].filter(visible);
  const text = (el) => norm(el.innerText || el.value || el.getAttribute("aria-label"));
  const hit = all.find((el) => text(el) === want) ?? all.find((el) => text(el).includes(want));
  if (hit === undefined) return null;
  return hit.tagName === "LABEL" && hit.control ? hit.control : hit;
};
`;

// One reader for a preview and for the last look at an act's button: innerText follows the
// page's CSS (upper case, no space between parts), so the two would not agree on the same button.
const TEXT = `// An element's text, read from a copy without what a page keeps from the person: an element
// that is not rendered (head, display:none) gives its whole content, inline scripts included.
const HIDDEN = "script, style, template, noscript, iframe, object, embed, meta, link, input[type=hidden], input[type=password]";
const textOf = (el) => {
  const copy = el.cloneNode(true);
  for (const inner of copy.querySelectorAll(HIDDEN)) inner.remove();
  // Neighbouring elements read as separate words, as they show on the page.
  for (const inner of copy.querySelectorAll("*")) inner.append(" ");
  return (copy.textContent ?? "").replace(/\\s+/g, " ").trim();
};
`;

/**
 * The centre of the target in viewport pixels, scrolled into view, or null. `blocked` says why a
 * click there would not reach it, by the test iii's browser makes before it clicks an element by
 * its reference: it is disabled, or the page answers for that point with an element that is not
 * the target, inside it, around it or its label. What covers it is named by its tag, and by its id
 * and first class where they are short plain names: a page can put a person's words in either.
 */
export const locate = (
  target: Target,
  select: boolean,
  button?: string
): string =>
  withArgs(
    { button, select, target },
    `${FIND}${TEXT}
const el = find(args.target);
if (el === null) return null;
// At once, whatever the page's own scroll-behavior: the box and the hit test below are read now.
el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
if (args.select) { el.focus(); if (typeof el.select === "function") el.select(); }
const r = el.getBoundingClientRect();
const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
if (el.matches(":disabled") || el.closest('[aria-disabled="true"],[inert]')) return { ...at, blocked: "disabled" };
// The target was found in the document, never in a shadow root, so this is its own tree.
const hit = document.elementFromPoint(at.x, at.y);
if (hit === null) return { ...at, blocked: "outside the visible page" };
// The last look after spending an act's nonce. Check the actual target, including which
// element receives the click, in the same script that returns the coordinates.
if (args.button !== undefined) {
  if (!el.contains(hit) || textOf(el) !== args.button) {
    return { ...at, blocked: "no longer the button that was previewed" };
  }
  return at;
}
if (el.contains(hit) || hit.contains(el) || [...(el.labels ?? [])].some((l) => l.contains(hit))) return at;
const [first] = (hit.getAttribute("class") ?? "").trim().split(/\\s+/);
const plain = (mark, name) => (/^[A-Za-z0-9_-]{1,40}$/.test(name ?? "") ? mark + name : "");
return { ...at, blocked: "covered by " + hit.tagName.toLowerCase() + plain("#", hit.getAttribute("id")) + plain(".", first) };`
  );

/** Selects the option given by value or label in a native select; true when it did. */
export const choose = (target: Target, option: string): string =>
  withArgs(
    { option, target },
    `${FIND}
const el = find(args.target);
if (el === null || el.tagName !== "SELECT") return false;
const want = norm(args.option);
const opt = [...el.options].find((o) => o.value === args.option || norm(o.label) === want);
if (opt === undefined) return false;
el.value = opt.value;
el.dispatchEvent(new Event("input", { bubbles: true }));
el.dispatchEvent(new Event("change", { bubbles: true }));
return true;`
  );

/** Text or attributes of the fields, once or for every item matching `each`. */
export const read = (
  each: string | undefined,
  fields: Readonly<Record<string, Field>>,
  single: readonly string[] = []
): string =>
  withArgs(
    { each: each ?? null, fields, single },
    `${TEXT}// A hidden or password input holds what the page keeps from the person (a CSRF token, a
// password): never read, whatever attribute is asked for.
// So do a script (its text is its source, a page's state with its tokens), a meta tag (a CSRF
// token), a template, a frame, and any attribute named like a credential (data-csrf, data-token).
const valueOf = (el, f) => {
  if (el === null) return null;
  const kept =
    (el.tagName.toUpperCase() === "INPUT" && ["hidden", "password"].includes((el.getAttribute("type") ?? "").toLowerCase()))
    // An SVG element reports its tag name in lower case.
    || ["SCRIPT", "META", "NOSCRIPT", "TEMPLATE", "STYLE", "LINK", "IFRAME", "OBJECT", "EMBED"].includes(el.tagName.toUpperCase())
    || (f.attr !== undefined && /(token|secret|password|passwd|csrf|xsrf|nonce|auth|session|key|sig)/i.test(f.attr));
  if (kept) return "[withheld]";
  // A control's state now, not what the page was sent with.
  if (f.prop !== undefined) return String(el[f.prop]);
  return f.attr !== undefined ? el.getAttribute(f.attr) : textOf(el);
};
const pick = (root) => {
  const out = {};
  for (const [name, f] of Object.entries(args.fields)) {
    if (args.single.includes(name)) {
      // What a person pays, or to whom it goes: every place the page has it, shown or hidden,
      // says the same, or it is not read.
      const all = [...root.querySelectorAll(f.css)].map((el) => valueOf(el, f));
      out[name] = all.length > 0 && all.every((v) => v === all[0]) ? all[0] : { matched: all.length };
      continue;
    }
    out[name] = valueOf(root.querySelector(f.css), f);
  }
  return out;
};
return args.each === null ? pick(document) : [...document.querySelectorAll(args.each)].map(pick);`
  );

// The script a page runs for a JSON call. A request with no header to derive runs exactly the
// script it ran before signed-in checks could derive one.
const FETCH_SCRIPT = `const target = new URL(args.url, location.href).origin;
if (target !== location.origin && !args.allowed.includes(target)) return { status: 0, body: "cross-origin" };
// Redirects are not followed: a header the site's description derives must never reach a host a
// redirect names, and a redirect from a credentialed call is the site sending it to sign in.
const init = { method: args.method, redirect: "manual", credentials: target === location.origin ? "same-origin" : "include", headers: { ...args.headers, accept: "application/json" } };
if (args.body !== null) { init.body = JSON.stringify(args.body); init.headers["content-type"] = "application/json"; }
let r;
try { r = await fetch(args.url, init); } catch { return { status: 0, body: "the call did not go through" }; }
if (r.type === "opaqueredirect") return { status: 302, body: null, redirected: true, opaque: true };
let parsed = null;
let too_large = false;
let not_json = false;
if (args.kind === "bytes") {
  const reader = r.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > args.limit) { too_large = true; await reader.cancel(); break; }
    parts.push(value);
  }
  const buf = new Uint8Array(size > args.limit ? 0 : size);
  if (!too_large) { let at = 0; for (const p of parts) { buf.set(p, at); at += p.byteLength; } }
  if (too_large) { parsed = null; } else {
    let bin = "";
    for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
    parsed = btoa(bin);
  }
} else {
  // Google's and others' guard against JSON hijacking: a first line that is not JSON.
  const text = (await r.text()).replace(/^\\)\\]\\}'[^\\n]*\\n?/, "");
  if (text.trim() !== "") {
    try { parsed = JSON.parse(text); } catch { not_json = true; }
  }
}
return { status: r.status, body: parsed, retry_after: r.headers.get("retry-after"), content_type: r.headers.get("content-type"), challenged: r.headers.get("cf-mitigated") === "challenge", too_large, not_json, redirected: r.redirected, final_url: r.url, headers: Object.fromEntries(args.want.map((h) => [h, r.headers.get(h)]).filter(([, v]) => v !== null)) };`;

/**
 * A check and its retry must agree on when a stored header is ready. It reads a path as `fieldOf` in
 * auth.ts does, which reads the saved session.
 */
const STORED_VALUE = `const storedValue = (auth) => {
  const store = auth.area === "session" ? sessionStorage : localStorage;
  let value = store.getItem(auth.storage);
  if (auth.field !== undefined) {
    try { value = JSON.parse(value); } catch { return ""; }
    for (const step of auth.field.split(".")) {
      if (value === null || typeof value !== "object") return "";
      const keys = step === "*" ? Object.keys(value) : [step];
      value = keys.length === 1 ? value[keys[0]] : undefined;
    }
  }
  return typeof value === "string" ? value : "";
};`;

export const hasCheckStorage = (keys: CheckStorage) =>
  withArgs(
    { keys },
    `${STORED_VALUE}
return args.keys.every(k => k.origin === location.origin && storedValue(k) !== "");`
  );

// Hash the values actually sent, never a later read of the same keys.
const CHECK_DIGEST = `const digest = async (values) => {
  const bytes = new TextEncoder().encode(JSON.stringify(values));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
};`;

export const removeCheckStorage = (keys: CheckStorage, refused?: string) =>
  withArgs(
    { keys, refused },
    `${STORED_VALUE}
${CHECK_DIGEST}
if (args.keys.some(k => k.origin !== location.origin)) return false;
if (args.refused !== undefined) {
  const current = args.keys.map(storedValue);
  // An empty key is no replacement: the app dropped the refused value without leaving.
  if (current.every(v => v !== "") && await digest(current) !== args.refused) return "changed";
  // A script may have replaced a value during the asynchronous digest.
  if (args.keys.some((k, i) => storedValue(k) !== current[i])) return "changed";
}
for (const k of args.keys) {
  const store = k.area === "session" ? sessionStorage : localStorage;
  store.removeItem(k.storage);
}
return true;`
  );

// The same call for a signed-in check whose API takes a header the page keeps in its storage: the
// page reads the value and adds the header to this one request, and no answer body leaves the page.
const CHECK_SCRIPT = `${STORED_VALUE}
${CHECK_DIGEST}
const sent = [];
const target = new URL(args.url, location.href).origin;
if (target !== location.origin && !args.allowed.includes(target)) return { status: 0, body: "cross-origin" };
// Redirects are not followed: a header the site's description derives must never reach a host a
// redirect names, and a redirect from a credentialed call is the site sending it to sign in.
const init = { method: args.method, redirect: "manual", credentials: target === location.origin ? "same-origin" : "include", headers: { ...args.headers, accept: "application/json" } };
if (args.body !== null) { init.body = JSON.stringify(args.body); init.headers["content-type"] = "application/json"; }
let r;
try {
  if (args.checkAuth && target === location.origin) {
    for (const auth of args.checkAuth) {
      if (auth.origin !== target) continue;
      const value = storedValue(auth);
      sent.push(value);
      if (value !== "") init.headers[auth.header] = (auth.prefix ?? "") + value;
    }
  }
  r = await fetch(args.url, init);
} catch { return { status: 0, body: "the call did not go through" }; }
// Even an answer that echoes the header stays in the page.
const refused = r.type === "opaqueredirect" || r.redirected || (r.status >= 300 && r.status < 500 && r.status !== 429);
const comparison = refused && sent.length && crypto.subtle ? { checkDigest: await digest(sent) } : {};
if (r.type === "opaqueredirect") return { status: 302, body: null, redirected: true, opaque: true, ...comparison };
return { status: r.status, body: null, redirected: r.redirected, ...comparison };`;

const fetchArgs = (method: string, url: string, options: FetchOptions) => ({
  allowed: options.allowed ?? [],
  body: null,
  checkAuth: options.checkAuth,
  headers: options.headers ?? {},
  kind: options.kind ?? "json",
  limit: options.limit ?? 10_485_760,
  method,
  url,
  want: options.want ?? [],
});

/** A JSON call from inside the page, with its cookies, to its own origin or one of `allowed`. */
export const fetchJson = (
  method: string,
  url: string,
  body: unknown,
  options: FetchOptions = {}
): string =>
  withArgs(
    { ...fetchArgs(method, url, options), body: body ?? null },
    options.checkAuth === undefined ? FETCH_SCRIPT : CHECK_SCRIPT
  );

/** How long a trade may take in all, within the browser's own limit for a script (20 seconds). */
const TRADE_MS = 16_000;
/** How long the sign-in host has to send the frame back. */
const FRAME_MS = 10_000;
/** What is left of a trade's time for the token endpoint, however long the rest took. */
const TOKEN_MS = 4000;

/** How a sign-in host says why it gave no code (OpenID Connect Core 3.1.2.6). */
export const NO_CODE = [
  ["account_selection_required", "consent"],
  ["consent_required", "consent"],
  ["interaction_required", "consent"],
  ["login_required", "nobody"],
] as const satisfies readonly (readonly [string, TradeEnd])[];

/**
 * The call with a one-use code, all in one script, so that neither the code nor the address it came
 * from leaves the page: `ended_at` says how far it came (TRADE_ENDS), and only the token endpoint's
 * answer comes back, without its address. Whatever hangs, the script ends before the browser stops
 * waiting for it: one still running would spend its code while the session is being saved.
 */
export const tradeCode = (
  code: CodeFrom,
  url: string,
  options: FetchOptions = {}
): string =>
  withArgs(
    {
      ask: fetchArgs("GET", new URL(code.path, url).href, {
        ...options,
        want: [],
      }),
      back: code.back,
      field: code.field.split("."),
      frameMs: FRAME_MS,
      noCode: NO_CODE,
      provider: code.provider,
      token: fetchArgs("GET", url, options),
      tokenMs: TOKEN_MS,
      tradeMs: TRADE_MS,
    },
    `const request = async (args, fetch) => {
${FETCH_SCRIPT}
};
const until = Date.now() + args.tradeMs;
const ends = new AbortController();
const timer = setTimeout(() => ends.abort(), args.tradeMs);
const timed = (url, init) => fetch(url, { ...init, signal: ends.signal });
try {
const asked = await request(args.ask, timed);
let found = asked.body;
for (const key of args.field) found = found !== null && typeof found === "object" ? found[key] : undefined;
let address = null;
try { address = typeof found === "string" ? new URL(found) : null; } catch {}
if (asked.status !== 200 || address === null || address.origin !== args.provider) return { ...asked, body: null, final_url: null, ended_at: "address" };
const frame = document.createElement("iframe");
frame.style.display = "none";
// No script runs in it. The site's own page for coming back hands the code to whoever opened the
// frame, and the app around it would trade the same code, which works once.
frame.setAttribute("sandbox", "allow-same-origin");
frame.src = address.href;
document.body.append(frame);
// Only a page of this origin can be read: on the sign-in host the look throws.
const cameBack = () => {
  try {
    const at = frame.contentWindow.location;
    return at.origin === location.origin && at.pathname === args.back ? new URLSearchParams(at.search) : null;
  } catch { return null; }
};
let came = null;
const waits = Math.min(Date.now() + args.frameMs, until - args.tokenMs);
while (came === null && Date.now() < waits) {
  await new Promise((resolve) => setTimeout(resolve, 50));
  came = cameBack();
}
frame.remove();
if (came === null || !came.has("code")) return { status: 0, body: null, ended_at: new Map(args.noCode).get(came?.get("error")) ?? "code" };
const to = new URL(args.token.url);
for (const name of ["code", "state"]) if (came.has(name)) to.searchParams.set(name, came.get(name));
return { ...await request({ ...args.token, url: to.href }, timed), final_url: null, ended_at: "token" };
} finally { clearTimeout(timer); }`
  );

/**
 * Where the page is and which named groups of selectors match something visible: how
 * web-sessions tells signed in, a second factor, a captcha or a sign-in form apart.
 */
export const probe = (
  checks: Readonly<Record<string, readonly string[]>>,
  mode?: "document" | "indicator" | "view"
): string =>
  withArgs(
    {
      checks,
      view: mode === "view",
      inspectDocument: mode === "document",
      waitForIndicator: mode === "indicator",
    },
    `${FIND}
// Only a document check waits for completion, within the browser worker's execution timeout.
if (args.inspectDocument && document.readyState !== "complete") {
  await new Promise((resolve) => {
    const ready = () => {
      if (document.readyState !== "complete") return;
      document.removeEventListener("readystatechange", ready);
      resolve();
    };
    document.addEventListener("readystatechange", ready);
  });
}
const sample = () => Object.entries(args.checks)
  .filter(([, list]) => list.some((css) => { try { return find({ css }) !== null; } catch { return false; } }))
  .map(([name]) => name);
let matched = sample();
if (args.view) return { address: location.href, started: performance.timeOrigin, complete: document.readyState === "complete", matched };
// A header can render after load. Recheck visibility and all trouble markers together.
// A payment prompt alone says nothing about whether the account menu has appeared.
if (args.waitForIndicator) {
  const deadline = performance.now() + 5000;
  for (let poll = 0; poll < 20 && matched.every((name) => name === "payment_confirmation"); poll++) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
    matched = sample();
  }
}
if (!args.inspectDocument && !args.waitForIndicator) return { path: location.pathname, origin: location.origin, matched, status: 0 };
const navigation = performance.getEntriesByType("navigation")[0];
// This document's status, kept when the page rewrites its query or fragment in place.
const loaded = (() => { try { return new URL(navigation?.name ?? ""); } catch { return null; } })();
const status = loaded !== null && loaded.origin === location.origin && loaded.pathname === location.pathname ? (navigation?.responseStatus ?? 0) : 0;
return { path: location.pathname, origin: location.origin, matched, status };`
  );

/** What the first element matching `css` is as a form field, and where its form submits. */
export const field = (css: string): string =>
  withArgs(
    { css },
    `const el = document.querySelector(args.css);
if (el === null) return null;
const form = el.form ?? el.closest("form");
return {
  tag: el.tagName,
  type: (el.getAttribute("type") ?? "").toLowerCase(),
  submits_to: form === null ? null : new URL(form.getAttribute("action") ?? "", location.href).href,
};`
  );

/** Which of the page's stores: localStorage, or the tab's sessionStorage. */
export type Area = "local" | "session";

/** Check the origin in the same script as the read, as for a write. */
export const storageRead = (area: Area, origin: string): string =>
  withArgs(
    { area, origin },
    `if (location.origin !== args.origin) return null;
const store = args.area === "session" ? sessionStorage : localStorage;
const out = {};
for (let i = 0; i < store.length; i++) { const k = store.key(i); out[k] = store.getItem(k); }
return out;`
  );

/**
 * Writes the entries into one storage area, only while the page is on `origin`: the check runs
 * in the same script as the write, so a page that moved on after it loaded gets nothing.
 * Answers whether it wrote.
 */
export const storageWrite = (
  area: Area,
  entries: Readonly<Record<string, string>>,
  origin: string
): string =>
  withArgs(
    { area, entries, origin },
    `if (location.origin !== args.origin) return false;
const store = args.area === "session" ? sessionStorage : localStorage;
for (const [k, v] of Object.entries(args.entries)) store.setItem(k, v);
return true;`
  );
