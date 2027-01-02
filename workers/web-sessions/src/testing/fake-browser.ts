// A browser for tests: real HTTP to a stand-in site with a cookie jar, pages parsed with
// linkedom, forms submitted on click or Enter. No layout and no JavaScript beyond the one
// localStorage line the stand-in writes; enough to run web-sessions' flows for real. Used by
// web-sessions' own tests and by `web-sessions/testing`; the worker itself never loads it.
import { createHash } from "node:crypto";

import { Deferred, Effect, Layer, Option, Schema } from "effect";
import { parseHTML } from "linkedom";

import { fieldOf } from "../auth.ts";
import { Browser, BrowserFailed } from "../browser.ts";
import type { Cookie, FetchOptions, Requested, Tab } from "../browser.ts";
import type { Field, Target } from "../contracts.ts";
import { afterSetCookies, cookieHeader, jsonOf } from "../http.ts";
import { NO_CODE } from "../page-scripts.ts";
import { UNREADABLE } from "./scripted-site.ts";

interface El {
  tagName: string;
  id: string;
  textContent: string | null;
  value?: string;
  checked?: boolean;
  selected?: boolean;
  getAttribute: (n: string) => string | null;
  setAttribute: (n: string, value: string) => void;
  removeAttribute: (n: string) => void;
  closest: (css: string) => El | null;
  matches: (css: string) => boolean;
  querySelector: (css: string) => El | null;
  querySelectorAll: (css: string) => Iterable<El>;
  options?: Iterable<{ value: string; label: string; textContent: string }>;
  cloneNode: (deep: boolean) => El;
  remove: () => void;
  append: (text: string) => void;
}

export interface FakeBrowser {
  readonly layer: Layer.Layer<Browser>;
  /** How many tabs were opened, and which are open now. */
  readonly opened: { count: number; open: number };
  /** The options supplied when each tab was opened. */
  readonly opens: {
    readonly proxy?: string;
    readonly ttlMs: number;
    readonly visible: boolean;
  }[];
  /** The proxy each tab was opened with, in order; undefined for the browser's own network. */
  readonly proxies: (string | undefined)[];
  /** Open tabs, keyed by id, so tests can drive the person through the browser. */
  readonly tabs: Map<string, Tab>;
  /** Whether this browser takes a proxy per tab, as the browser with per-tab proxies does. */
  takesProxy: boolean;
  /** Everything typed into any field of any tab, in order. */
  readonly typedValues: () => readonly string[];
  /** Closes every open tab, as a person does: whoever waits in one is answered no. */
  readonly close: () => void;
  /** How many hand-offs are open in a tab: more than one, and a press goes to an old one. */
  readonly openHandOffs: (tab: string) => number;
  /** Whether a wait for Continue goes on after it was pressed from outside the tab. */
  neverAnswers: boolean;
  /** What a person does during a handoff, given the tab; answers whether they pressed continue. */
  person: (tab: Tab, instructions: string) => Promise<boolean>;
}

interface Doc {
  readonly querySelector: El["querySelector"];
  readonly querySelectorAll: El["querySelectorAll"];
}

const refusedCheck = (status: number) =>
  status >= 300 && status < 500 && status !== 429;

const norm = (s: string | null | undefined) =>
  (s ?? "").replaceAll(/\s+/gu, " ").trim().toLowerCase();

const StringText = Schema.fromJsonString(Schema.String);

const parse = (html: string): Doc =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-member-access -- linkedom's types need the DOM lib, which this package does not load; Doc is the part used
  parseHTML(html).document as Doc;

const run = <A>(what: string, f: () => Promise<A> | A) =>
  Effect.tryPromise({
    catch: (e) =>
      e instanceof BrowserFailed
        ? e
        : new BrowserFailed({
            reason: `${what}: ${e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause)}` : String(e)}`,
          }),
    try: async () => await f(),
  });

/** A field's text, or its attribute when it names one; null when nothing matches. */
/** Whether a box or switch is checked now: what a click set, else what the page was sent with. */
const checkedNow = (el: El) =>
  el.checked ?? el.getAttribute("checked") !== null;

/** An option's value, as a form sends it: its `value`, else its text. */
const optionValue = (option: El) =>
  option.getAttribute("value") ?? (option.textContent ?? "").trim();

/** A select's value, as a form sends it: its selected option's, else its first's. */
const selectValue = (select: El) => {
  const options = [...select.querySelectorAll("option")];
  const chosen =
    options.find((o) => o.getAttribute("selected") !== null) ?? options[0];
  return chosen === undefined ? "" : optionValue(chosen);
};

/** A control's state now, as the page script reads its live property. */
const liveState = (el: El, prop: NonNullable<Field["prop"]>) => {
  if (prop === "checked") {
    return String(checkedNow(el));
  }
  if (prop === "selected") {
    return String(el.selected ?? false);
  }
  // linkedom's select keeps no value: what `choose` marked selected is it.
  return el.tagName === "SELECT" ? selectValue(el) : (el.value ?? "");
};

const fieldValue = (el: El | null, f: Field) => {
  if (el === null) {
    return null;
  }
  const type = (el.getAttribute("type") ?? "").toLowerCase();
  if (
    (el.tagName.toUpperCase() === "INPUT" &&
      (type === "hidden" || type === "password")) ||
    [
      "SCRIPT",
      "META",
      "NOSCRIPT",
      "TEMPLATE",
      "STYLE",
      "LINK",
      "IFRAME",
      "OBJECT",
      "EMBED",
    ].includes(el.tagName.toUpperCase()) ||
    (f.attr !== undefined &&
      /(?:token|secret|password|passwd|csrf|xsrf|nonce|auth|session|key|sig)/iu.test(
        f.attr
      ))
  ) {
    return "[withheld]";
  }
  if (f.prop !== undefined) {
    return liveState(el, f.prop);
  }
  if (f.attr !== undefined) {
    return el.getAttribute(f.attr);
  }
  // As the page script: the text of a copy without what a page keeps from the person.
  const copy = el.cloneNode(true);
  for (const inner of copy.querySelectorAll(
    "script, style, template, noscript, iframe, object, embed, meta, link, input[type=hidden], input[type=password]"
  )) {
    inner.remove();
  }
  for (const inner of copy.querySelectorAll("*")) {
    inner.append(" ");
  }
  return (copy.textContent ?? "").replaceAll(/\s+/gu, " ").trim();
};

const pick =
  (fields: Readonly<Record<string, Field>>, single: readonly string[] = []) =>
  (root: Pick<El, "querySelector" | "querySelectorAll">) =>
    Object.fromEntries(
      Object.entries(fields).map(([name, f]) => {
        if (!single.includes(name)) {
          return [name, fieldValue(root.querySelector(f.css), f)];
        }
        // As the page script: every match, shown or hidden, says the same, or how many there were.
        const all = [...root.querySelectorAll(f.css)].map((el) =>
          fieldValue(el, f)
        );
        const [first] = all;
        return [
          name,
          all.length > 0 && all.every((v) => v === first)
            ? (first ?? null)
            : { matched: all.length },
        ];
      })
    );

/** What a person would read on a control: its text, else its value, else its label. */
const labelOf = (el: El) =>
  norm(
    [el.textContent, el.value].find(
      (s) => s !== null && s !== undefined && s !== ""
    ) ?? el.getAttribute("aria-label")
  );

/** How the browser sends one request: the runtime's `fetch`, or one narrowed to a stand-in. */
export type Send = (url: URL, init: RequestInit) => Promise<Response>;

/**
 * `send` is what every request goes through; the runtime's own fetch by default, a narrower one
 * where a test must reach nothing but its stand-in.
 */
/** A page changing itself while it is open, as its own script would: text set on every match. */
export interface LivePage {
  /** Its address becomes this one, with what it shows left as it is. */
  readonly moveTo: (address: string) => void;
  readonly set: (css: string, text: string) => void;
}

export const fakeBrowser = (
  through: {
    readonly send?: Send;
    readonly hideNavigationStatus?: boolean;
    readonly beforeCookies?: () => void;
    readonly frameCookies?: readonly Cookie[];
    /** A page's script can move the tab between probes, including after a call to its API. */
    readonly beforeProbe?: (
      url: URL,
      tab: Tab,
      mode?: "document" | "indicator"
    ) => Promise<string | undefined>;
    /** Navigation can interrupt the page script before its fetch returns to the worker. */
    readonly afterFetch?: (tab: Tab) => Promise<void>;
    /** Where an origin a page's answer names is served, for a site played on this machine. */
    readonly servedAt?: (origin: string) => string;
    readonly beforeStorage?: (area: string, url: URL) => string | undefined;
    readonly beforeHandoff?: (tab: Tab) => Effect.Effect<void, BrowserFailed>;
    readonly beforeClose?: (tab: Tab) => Effect.Effect<void>;
    /** A browser can take time to open the next tab after sign-in has started. */
    readonly beforeOpen?: (
      number: number
    ) => Effect.Effect<void, BrowserFailed>;
    /**
     * What lies over a target now, as the page script names it: this browser has no layout. Asked
     * at each look for the target; the page can change itself meanwhile.
     */
    readonly covers?: (target: Target, page: LivePage) => string | undefined;
    /** Called after each read, with how many reads the tab has made: what the page does on its own. */
    readonly onRead?: ((reads: number, page: LivePage) => void) | undefined;
  } = {}
): FakeBrowser => {
  const send: Send =
    through.send ?? (async (url, init) => await fetch(url, init));
  const typed: string[] = [];
  const tabs = new Map<string, Tab>();
  const waits = new Map<string, Deferred.Deferred<boolean>[]>();
  const opens: FakeBrowser["opens"] = [];
  const state: Omit<FakeBrowser, "layer"> = {
    opened: { count: 0, open: 0 },
    opens,
    proxies: [],
    tabs,
    close: () => {
      for (const id of tabs.keys()) {
        tabs.delete(id);
        for (const open of waits.get(id) ?? []) {
          Deferred.doneUnsafe(open, Effect.succeed(false));
        }
      }
    },
    neverAnswers: false,
    openHandOffs: (id) => waits.get(id)?.length ?? 0,
    takesProxy: true,
    typedValues: () => [...typed],
    person: async () => await Promise.resolve(false),
  };

  const makeTab = (id: string): Tab => {
    let jar: Cookie[] = [];
    // Oldest first. The browser keeps one open whose caller went away, until it is confirmed.
    const handOffs: Deferred.Deferred<boolean>[] = [];
    waits.set(id, handOffs);
    const requested: Requested[] = [];
    const storage = new Map<string, Record<string, string>>();
    let url = "about:blank";
    let started = 0;
    let status = 0;
    let doc: Doc | undefined;
    let reads = 0;
    const handles: El[] = [];
    let focused: El | undefined;

    const checkValues = (auth: FetchOptions["checkAuth"]) =>
      (auth ?? []).map((k) => {
        const entries = storage.get(`${k.area ?? "local"} ${k.origin}`);
        return fieldOf(entries?.[k.storage] ?? "", k.field) ?? "";
      });
    const checkDigest = (auth: FetchOptions["checkAuth"]) =>
      createHash("sha256")
        .update(JSON.stringify(checkValues(auth)))
        .digest("hex");

    const checkHeaders = (to: string, auth: FetchOptions["checkAuth"]) =>
      Object.fromEntries(
        (auth ?? []).flatMap((entry) => {
          if (entry.origin !== to || to !== origin()) {
            return [];
          }
          const area = storage.get(`${entry.area ?? "local"} ${to}`);
          const value = fieldOf(area?.[entry.storage] ?? "", entry.field);
          return value === undefined || value === ""
            ? []
            : [[entry.header, `${entry.prefix ?? ""}${value}`]];
        })
      );

    /** One request, then each redirect after it as a GET, up to six in all. */
    const follow = async (
      verb: string,
      next: URL,
      payload: string | undefined,
      type: string | undefined,
      hop: number,
      extra: Readonly<Record<string, string>> = {},
      manual = false
    ): Promise<{ res: Response; text: string; bytes: Buffer; url: string }> => {
      if (hop >= 6) {
        throw new Error("too many redirects");
      }
      const nowSec = Date.now() / 1000;
      const cookie = cookieHeader(jar, next, nowSec);
      const res = await send(next, {
        ...(payload === undefined ? {} : { body: payload }),
        headers: {
          ...extra,
          ...(cookie === "" ? {} : { cookie }),
          ...(type === undefined ? {} : { "content-type": type }),
        },
        method: verb,
        redirect: "manual",
      });
      jar = afterSetCookies(jar, res.headers.getSetCookie(), next, nowSec);
      requested.push({
        method: verb,
        mimeType: res.headers.get("content-type") ?? "",
        status: res.status,
        url: next.href,
      });
      const location = res.headers.get("location");
      // A page's fetch is made with redirect: "manual": it stops here, as the stock one does.
      if (
        res.status >= 300 &&
        res.status < 400 &&
        location !== null &&
        !manual
      ) {
        return await follow(
          "GET",
          new URL(location, next),
          undefined,
          type,
          hop + 1
        );
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      return { bytes, res, text: bytes.toString("utf-8"), url: next.href };
    };

    const request = async (
      method: string,
      target: string,
      body?: string,
      type?: string,
      extra: Readonly<Record<string, string>> = {},
      manual = false
    ) =>
      await follow(
        method,
        new URL(target, url === "about:blank" ? undefined : url),
        body,
        type,
        0,
        extra,
        manual
      );

    const load = async (
      method: string,
      target: string,
      body?: string,
      type?: string
    ) => {
      const out = await request(method, target, body, type);
      ({ url } = out);
      started += 1;
      ({ status } = out.res);
      doc = parse(out.text);
      handles.length = 0;
      focused = undefined;
      const { origin } = new URL(url);
      for (const m of out.text.matchAll(
        /(?<area>local|session)Storage\.setItem\((?<key>"(?:[^"\\]|\\.)*"),\s*(?<value>"(?:[^"\\]|\\.)*")\)/gu
      )) {
        const slot = `${m.groups?.area ?? "local"} ${origin}`;
        const entries = storage.get(slot) ?? {};
        const decode = Schema.decodeUnknownSync(StringText);
        entries[decode(m.groups?.key ?? '""')] = decode(
          m.groups?.value ?? '""'
        );
        storage.set(slot, entries);
      }
      return url;
    };

    const find = (target: Target): El | null => {
      if (doc === undefined) {
        return null;
      }
      if ("css" in target) {
        return doc.querySelector(target.css);
      }
      const want = norm(target.text);
      const all = [
        ...doc.querySelectorAll(
          "a,button,[role=button],input[type=submit],label"
        ),
      ];
      return (
        all.find((el) => labelOf(el) === want) ??
        all.find((el) => labelOf(el).includes(want)) ??
        null
      );
    };

    /** The control a label labels (for=…, or one inside it), as a browser takes a click on it; else `el`. */
    const focusOf = (el: El): El => {
      if (el.tagName !== "LABEL") {
        return el;
      }
      const named = el.getAttribute("for");
      const control =
        named === null
          ? el.querySelector("input,textarea,select")
          : (doc?.querySelector(`[id="${named.replaceAll('"', '\\"')}"]`) ??
            null);
      return control ?? el;
    };

    const submit = async (form: El) => {
      const fields = [
        ...[...form.querySelectorAll("input")].map((i): [string, string] => [
          i.getAttribute("name") ?? "",
          i.value ?? "",
        ]),
        ...[...form.querySelectorAll("select")].map(
          (select): [string, string] => [
            select.getAttribute("name") ?? "",
            selectValue(select),
          ]
        ),
      ];
      const action = form.getAttribute("action") ?? url;
      await load(
        (form.getAttribute("method") ?? "get").toUpperCase(),
        action,
        new URLSearchParams(fields).toString(),
        "application/x-www-form-urlencoded"
      );
    };

    /** The open page, changing itself. */
    const live: LivePage = {
      moveTo: (address) => {
        url = address;
      },
      set: (css, text) => {
        for (const el of doc?.querySelectorAll(css) ?? []) {
          el.textContent = text;
        }
      },
    };

    const origin = () => (url === "about:blank" ? "null" : new URL(url).origin);
    const host = () => (url === "about:blank" ? "" : new URL(url).hostname);

    const tab: Tab = {
      choose: (target, option) =>
        run("choose", () => {
          const el = find(target);
          if (el === null || el.tagName !== "SELECT") {
            return false;
          }
          // linkedom's select has no value to set: the chosen option is marked selected, as a
          // form sends it.
          const options = [...el.querySelectorAll("option")];
          const opt = options.find(
            (o) =>
              optionValue(o) === option || norm(o.textContent) === norm(option)
          );
          if (opt === undefined) {
            return false;
          }
          for (const o of options) {
            o.removeAttribute("selected");
          }
          opt.setAttribute("selected", "");
          return true;
        }),
      click: (at) =>
        run("click", async () => {
          const hit = handles[at.x];
          if (hit === undefined) {
            throw new Error("nothing there");
          }
          // A click on a label is a click on the control it labels: a box turns over, a field
          // takes focus.
          const el = focusOf(hit);
          const kind = (el.getAttribute("type") ?? "").toLowerCase();
          if (
            el.tagName === "INPUT" &&
            (kind === "checkbox" || kind === "radio")
          ) {
            // A click turns a box over, and checks a radio button.
            el.checked = kind === "radio" ? true : !checkedNow(el);
          } else if (el.tagName === "A") {
            await load("GET", el.getAttribute("href") ?? url);
          } else if (
            el.tagName === "BUTTON" ||
            el.getAttribute("type") === "submit"
          ) {
            const form = el.closest("form");
            if (form !== null) {
              await submit(form);
            }
          } else {
            focused = el;
          }
        }),
      // The stock browser also lists the cookies of embedded frames.
      cookies: run("cookies", () => {
        through.beforeCookies?.();
        const path = url === "about:blank" ? "/" : new URL(url).pathname;
        const pageCookies = jar.filter((c) => {
          const d = (c.domain ?? "").replace(/^\./u, "");
          const p = c.path ?? "/";
          return (
            (d === host() || host().endsWith(`.${d}`)) &&
            (path === p || path.startsWith(p.endsWith("/") ? p : `${p}/`))
          );
        });
        return [...pageCookies, ...(through.frameCookies ?? [])];
      }),
      fetch: (method, target, body, options = {}) =>
        run("fetch", async () => {
          const {
            headers = {},
            kind = "json",
            allowed = [],
            want = [],
          } = options;
          const to = new URL(target).origin;
          if (to !== origin() && !allowed.includes(to)) {
            return { body: "cross-origin", status: 0 };
          }
          // As the page's own script answers a call that did not go through.
          const digest =
            options.checkAuth === undefined
              ? {}
              : { checkDigest: checkDigest(options.checkAuth) };
          const out = await request(
            method,
            target,
            body === undefined ? undefined : JSON.stringify(body),
            "application/json",
            {
              accept: "application/json",
              ...headers,
              ...checkHeaders(to, options.checkAuth),
            },
            true
          )
            // Its cookies are set by now, and the page is told what it is told of no answer.
            .then((got) =>
              to !== origin() && got.res.headers.has(UNREADABLE) ? null : got
            )
            .catch(() => null);
          await through.afterFetch?.(tab);
          if (out === null) {
            return { body: "the call did not go through", status: 0 };
          }
          if (out.res.status >= 300 && out.res.status < 400) {
            return {
              body: null,
              opaque: true,
              redirected: true,
              status: 302,
              ...digest,
            };
          }
          if (options.checkAuth !== undefined) {
            const answer = { body: null, status: out.res.status };
            return refusedCheck(out.res.status)
              ? { ...answer, ...digest }
              : answer;
          }
          const contentType = out.res.headers.get("content-type") ?? undefined;
          const { body: parsed, notJson } =
            kind === "bytes"
              ? { body: out.bytes.toString("base64"), notJson: false }
              : jsonOf(out.text);
          return {
            body: parsed,
            challenged: out.res.headers.get("cf-mitigated") === "challenge",
            ...(notJson ? { notJson } : {}),
            headers: Object.fromEntries(
              want.flatMap((name) => {
                const value = out.res.headers.get(name);
                return value === null ? [] : [[name, value]];
              })
            ),
            status: out.res.status,
            ...(contentType === undefined ? {} : { contentType }),
          };
        }),
      // As the page's own script: the address, the hidden frame, then the call with its code.
      trade: (code, target, options = {}) =>
        Effect.gen(function* trade() {
          const asked = yield* tab.fetch(
            "GET",
            new URL(code.path, target).href,
            undefined,
            { ...options, want: [] }
          );
          const named = fieldOf(JSON.stringify(asked.body), code.field);
          const given =
            named !== undefined && URL.canParse(named)
              ? new URL(named)
              : undefined;
          const at =
            given && (through.servedAt?.(given.origin) ?? given.origin);
          if (
            asked.status !== 200 ||
            given === undefined ||
            at !== code.provider
          ) {
            return { ...asked, body: null, endedAt: "address" as const };
          }
          const frame = yield* run(
            "frame",
            async () =>
              await request("GET", `${at}${given.pathname}${given.search}`)
          );
          const back = new URL(frame.url);
          const came =
            back.origin === origin() && back.pathname === code.back
              ? back.searchParams
              : undefined;
          const key = came?.get("code") ?? undefined;
          if (key === undefined) {
            const said = came?.get("error");
            const [, endedAt = "code"] =
              NO_CODE.find(([error]) => error === said) ?? [];
            return { body: null, endedAt, status: 0 };
          }
          const to = new URL(target);
          to.searchParams.set("code", key);
          const echoed = came?.get("state") ?? undefined;
          if (echoed !== undefined) {
            to.searchParams.set("state", echoed);
          }
          const traded = yield* tab.fetch("GET", to.href, undefined, options);
          return { ...traded, endedAt: "token" as const };
        }),
      go: (target) => run("go", async () => await load("GET", target)),
      view: (checks) =>
        tab.probe(checks).pipe(
          Effect.map(({ matched }) => ({
            address: url,
            started,
            complete: true,
            matched,
          }))
        ),
      leave: Effect.sync(() => {
        url = "about:blank";
        started += 1;
        status = 0;
        doc = undefined;
        handles.length = 0;
        focused = undefined;
      }),
      handoff: (instructions, timeoutMs) =>
        Effect.gen(function* handingOff() {
          yield* through.beforeHandoff?.(tab) ?? Effect.void;
          if (!tabs.has(id)) {
            return yield* new BrowserFailed({ reason: "no such tab" });
          }
          // Continue pressed from outside the tab (confirm) ends the wait as the banner does.
          const pressed = yield* Deferred.make<boolean>();
          handOffs.push(pressed);
          return yield* Effect.raceAllFirst([
            Effect.promise(async () => await state.person(tab, instructions)),
            Deferred.await(pressed).pipe(
              Effect.flatMap((went) =>
                went && state.neverAnswers ? Effect.never : Effect.succeed(went)
              )
            ),
            Effect.sleep(timeoutMs).pipe(Effect.as(false)),
          ]).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                const at = handOffs.indexOf(pressed);
                if (at !== -1) {
                  handOffs.splice(at, 1);
                }
              })
            )
          );
        }),
      confirm: Effect.suspend(() => {
        const oldest = handOffs.shift();
        return oldest === undefined
          ? Effect.succeed(false)
          : Deferred.succeed(oldest, true);
      }),
      id,
      listed: Effect.sync(() => tabs.has(id)),
      locate: (target, select, button) =>
        run("locate", () => {
          const el = find(target);
          if (el === null) {
            return Option.none();
          }
          if (select) {
            focused = focusOf(el);
          }
          handles.push(el);
          const at = { x: handles.length - 1, y: 0 };
          if (
            el.matches(":disabled") ||
            el.closest('[aria-disabled="true"],[inert]') !== null
          ) {
            return Option.some({ ...at, blocked: "disabled" });
          }
          const over = through.covers?.(target, live);
          if (
            button !== undefined &&
            "css" in target &&
            fieldValue(el, target) !== button
          ) {
            return Option.some({
              ...at,
              blocked: "no longer the button that was previewed",
            });
          }
          return Option.some(
            over === undefined ? at : { ...at, blocked: `covered by ${over}` }
          );
        }),
      press: (key) =>
        run("press", async () => {
          const form = focused?.closest("form") ?? null;
          if (key === "Enter" && form !== null) {
            await submit(form);
          }
        }),
      field: (css) =>
        run("field", () => {
          const el = doc?.querySelector(css) ?? null;
          if (el === null) {
            return Option.none();
          }
          const form = el.closest("form");
          return Option.some({
            tag: el.tagName,
            type: (el.getAttribute("type") ?? "").toLowerCase(),
            ...(form === null
              ? {}
              : {
                  submitsTo: new URL(form.getAttribute("action") ?? "", url)
                    .href,
                }),
          });
        }),
      probe: (checks, mode) =>
        run("probe", async () => {
          if (!state.tabs.has(id)) {
            throw new Error("tab closed");
          }
          const next = await through.beforeProbe?.(new URL(url), tab, mode);
          if (next !== undefined) {
            await load("GET", next);
          }
          return {
            matched: Object.entries(checks)
              .filter(([, list]) =>
                list.some((css) => (doc?.querySelector(css) ?? null) !== null)
              )
              .map(([name]) => name),
            origin: origin(),
            path: url === "about:blank" ? "" : new URL(url).pathname,
            // As the page's own script says it: only a look with a mode asks for it.
            status:
              mode === undefined || through.hideNavigationStatus === true
                ? 0
                : status,
          };
        }),
      requests: run("requests", () => ({
        dropped: 0,
        entries: [...requested],
      })),
      read: (
        each: string | undefined,
        fields: Readonly<Record<string, Field>>,
        single: readonly string[] = []
      ) =>
        run("read", () => {
          if (doc === undefined) {
            return null;
          }
          const value =
            each === undefined
              ? pick(fields, single)(doc)
              : [...doc.querySelectorAll(each)].map(pick(fields, single));
          reads += 1;
          through.onRead?.(reads, live);
          return value;
        }),
      setCookies: (cookies) =>
        run("set cookies", () => {
          jar = [...jar, ...cookies];
        }),
      removeCheckStorage: (keys, refused) =>
        run("clear refused sign-in", () => {
          if (keys.some((k) => k.origin !== origin())) {
            return false;
          }
          if (
            refused !== undefined &&
            checkValues(keys).every((value) => value !== "") &&
            checkDigest(keys) !== refused
          ) {
            return "changed" as const;
          }
          for (const k of keys) {
            const slot = `${k.area ?? "local"} ${origin()}`;
            const entries = storage.get(slot);
            if (entries !== undefined) {
              Reflect.deleteProperty(entries, k.storage);
            }
          }
          return true;
        }),
      hasCheckStorage: (keys) =>
        run("check sign-in storage", () =>
          keys.every((k) => {
            if (k.origin !== origin()) {
              return false;
            }
            const entries = storage.get(`${k.area ?? "local"} ${origin()}`);
            const value = fieldOf(entries?.[k.storage] ?? "", k.field);
            return value !== undefined && value !== "";
          })
        ),
      setStorage: (area, entries, expected) =>
        run("set storage", () => {
          // As the page script: nothing is written unless the page is still on `expected`.
          if (origin() !== expected) {
            return false;
          }
          const key = `${area} ${origin()}`;
          storage.set(key, { ...storage.get(key), ...entries });
          return true;
        }),
      storage: (area, expected) =>
        run("storage", async () => {
          const next = through.beforeStorage?.(area, new URL(url));
          if (next !== undefined) {
            await load("GET", next);
          }
          if (!tabs.has(id)) {
            throw new Error("tab closed");
          }
          return origin() === expected
            ? { ...storage.get(`${area} ${origin()}`) }
            : undefined;
        }),
      type: (text) =>
        run("type", () => {
          if (focused === undefined) {
            throw new Error("no field has focus");
          }
          focused.value = text;
          typed.push(text);
        }),
    };
    return tab;
  };

  return Object.assign(state, {
    layer: Layer.succeed(
      Browser,
      Browser.of({
        ready: Effect.succeed(true),
        takesProxy: Effect.sync(() => state.takesProxy),
        open: ({ proxy, ttlMs, visible }) =>
          Effect.acquireRelease(
            Effect.gen(function* opening() {
              yield* (
                through.beforeOpen?.(state.opened.count + 1) ?? Effect.void
              );
              state.proxies.push(proxy);
              state.opened.count += 1;
              state.opened.open += 1;
              const opened =
                proxy === undefined
                  ? { ttlMs, visible }
                  : { proxy, ttlMs, visible };
              state.opens.push(opened);
              const tab = makeTab(`tab-${state.opened.count}`);
              state.tabs.set(tab.id, tab);
              return tab;
            }),
            (tab) =>
              Effect.gen(function* closing() {
                yield* through.beforeClose?.(tab) ?? Effect.void;
                state.opened.open -= 1;
                state.tabs.delete(tab.id);
              })
          ),
      })
    ),
  });
};
