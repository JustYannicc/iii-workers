// A browser for the stand-in, in place of iii's stock one behind web-sessions: real HTTP with a
// cookie jar, pages parsed with linkedom, and forms as a person fills them (text, selects,
// textareas, check boxes, radio buttons) posted on Save or Delete. No layout and no scripts.
import { Effect, Layer, Option } from "effect";
import { DOMParser } from "linkedom";
import type { Field } from "web-sessions/site";

// oxlint-disable-next-line import/no-relative-packages -- the kit's browser seam, which only its own tests and these fill
import { Browser, BrowserFailed } from "../../../web-sessions/src/browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- as above
import type {
  Answer,
  Cookie,
  Requested,
  Tab,
} from "../../../web-sessions/src/browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's cookie rules, so the jar behaves as its own
import {
  afterSetCookies,
  cookieHeader,
  jsonOf,
} from "../../../web-sessions/src/http.ts";

interface El {
  tagName: string;
  textContent: string | null;
  getAttribute: (n: string) => string | null;
  hasAttribute: (n: string) => boolean;
  closest: (css: string) => El | null;
  querySelector: (css: string) => El | null;
  querySelectorAll: (css: string) => Iterable<El>;
}
interface Doc {
  readonly querySelector: El["querySelector"];
  readonly querySelectorAll: El["querySelectorAll"];
}

const norm = (s: string | null | undefined) =>
  (s ?? "").replaceAll(/\s+/gu, " ").trim().toLowerCase();

const attempt = <A>(what: string, f: () => Promise<A> | A) =>
  Effect.tryPromise({
    catch: (e) =>
      new BrowserFailed({
        reason: `${what}: ${e instanceof Error ? e.message : String(e)}`,
      }),
    try: async () => await f(),
  });

export interface FormBrowser {
  readonly layer: Layer.Layer<Browser>;
  readonly opened: { count: number; open: number };
}

/** Elements a read never returns, as web-sessions' own read script withholds them. */
const KEPT = new Set([
  "SCRIPT",
  "META",
  "NOSCRIPT",
  "TEMPLATE",
  "STYLE",
  "LINK",
  "IFRAME",
  "OBJECT",
  "EMBED",
]);

/** What a read sees of the tab: its markup, and the state a person gave its controls. */
interface Live {
  readonly valueOf: (el: El) => string;
  readonly isChecked: (el: El) => boolean;
}

const CREDENTIAL =
  /(?:token|secret|password|passwd|csrf|xsrf|nonce|auth|session|key|sig)/iu;

/** A control's state now, as the page script reads its live property. */
const liveState = (el: El, prop: NonNullable<Field["prop"]>, live: Live) => {
  if (prop === "checked") {
    return String(live.isChecked(el));
  }
  if (prop === "selected") {
    const select = el.closest("select");
    return String(
      select !== null &&
        live.valueOf(select) === (el.getAttribute("value") ?? "")
    );
  }
  return live.valueOf(el);
};

/**
 * One field of one element: its text, its attribute (what the page was sent with) where one is
 * named, or its live state (`prop`: what a person made it). A hidden or password input, a script,
 * meta or link element, and an attribute named like a credential read `[withheld]`, whatever is
 * asked, as web-sessions' own read script does.
 */
const fieldOf = (el: El | null, f: Field, live: Live) => {
  if (el === null) {
    return null;
  }
  const kind = (el.getAttribute("type") ?? "").toLowerCase();
  if (
    (el.tagName === "INPUT" && (kind === "hidden" || kind === "password")) ||
    KEPT.has(el.tagName) ||
    (f.attr !== undefined && CREDENTIAL.test(f.attr))
  ) {
    return "[withheld]";
  }
  if (f.prop !== undefined) {
    return liveState(el, f.prop, live);
  }
  return f.attr === undefined
    ? (el.textContent ?? "").replaceAll(/\s+/gu, " ").trim()
    : el.getAttribute(f.attr);
};

/**
 * The fields; null where nothing matches. A field named in `single` reads every match, shown or
 * hidden: the one value they all read, else `{ matched: n }`, as web-sessions' read script does.
 */
const pickFields =
  (
    fields: Readonly<Record<string, Field>>,
    live: Live,
    single: readonly string[] = []
  ) =>
  (root: Pick<El, "querySelector" | "querySelectorAll">) =>
    Object.fromEntries(
      Object.entries(fields).map(([name, f]) => {
        if (!single.includes(name)) {
          return [name, fieldOf(root.querySelector(f.css), f, live)];
        }
        const all = [...root.querySelectorAll(f.css)].map((el) =>
          fieldOf(el, f, live)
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

/** One private tab with its own cookie jar and the values a person put in its forms. */
const makeTab = (tabId: string): Tab => {
  let jar: Cookie[] = [];
  const requested: Requested[] = [];
  let url = "about:blank";
  let status = 0;
  let doc: Doc | undefined;
  const handles: El[] = [];
  let focused: El | undefined;
  // What the person changed on the page; the markup keeps what the site sent.
  const values = new Map<El, string>();
  const checked = new Map<El, boolean>();

  const request = async (
    verb: string,
    target: URL,
    payload?: string,
    hop = 0
  ): Promise<{ text: string; url: string; status: number }> => {
    if (hop >= 6) {
      throw new Error("too many redirects");
    }
    const now = Date.now() / 1000;
    const cookie = cookieHeader(jar, target, now);
    const headers = new Headers();
    if (cookie !== "") {
      headers.set("cookie", cookie);
    }
    const init: RequestInit = { headers, method: verb, redirect: "manual" };
    if (payload !== undefined) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      init.body = payload;
    }
    const res = await fetch(target, init);
    jar = afterSetCookies(jar, res.headers.getSetCookie(), target, now);
    requested.push({
      method: verb,
      mimeType: res.headers.get("content-type") ?? "",
      status: res.status,
      url: target.href,
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location !== null) {
      return await request(
        "GET",
        new URL(location, target),
        undefined,
        hop + 1
      );
    }
    return { text: await res.text(), url: target.href, status: res.status };
  };

  /** One GET from the page, as web-sessions' fetch script makes it: an unfollowed redirect is opaque. */
  const asked = async (target: string): Promise<Answer> => {
    const at = new URL(target, url === "about:blank" ? undefined : url);
    if (url === "about:blank" || at.origin !== new URL(url).origin) {
      return { body: "cross-origin", status: 0 };
    }
    const now = Date.now() / 1000;
    const cookie = cookieHeader(jar, at, now);
    const res = await fetch(at, {
      headers: cookie === "" ? {} : { cookie },
      method: "GET",
      redirect: "manual",
    });
    jar = afterSetCookies(jar, res.headers.getSetCookie(), at, now);
    requested.push({
      method: "GET",
      mimeType: res.headers.get("content-type") ?? "",
      status: res.status,
      url: at.href,
    });
    if (res.status >= 300 && res.status < 400) {
      return { body: null, opaque: true, redirected: true, status: 302 };
    }
    const { body, notJson } = jsonOf(await res.text());
    return notJson
      ? { body, notJson, status: res.status }
      : { body, status: res.status };
  };

  const load = async (verb: string, target: string, payload?: string) => {
    const out = await request(
      verb,
      new URL(target, url === "about:blank" ? undefined : url),
      payload
    );
    ({ status, url } = out);
    doc = new DOMParser().parseFromString(out.text, "text/html");
    handles.length = 0;
    focused = undefined;
    values.clear();
    checked.clear();
    return url;
  };

  const valueOf = (el: El): string => {
    const changed = values.get(el);
    if (changed !== undefined) {
      return changed;
    }
    if (el.tagName === "TEXTAREA") {
      return el.textContent ?? "";
    }
    if (el.tagName === "SELECT") {
      const options = [...el.querySelectorAll("option")];
      const chosen =
        options.find((o) => o.hasAttribute("selected")) ?? options[0];
      return chosen?.getAttribute("value") ?? "";
    }
    return el.getAttribute("value") ?? "";
  };
  const isChecked = (el: El) => checked.get(el) ?? el.hasAttribute("checked");

  const find = (target: { css: string } | { text: string }): El | null => {
    if (doc === undefined) {
      return null;
    }
    if ("css" in target) {
      return doc.querySelector(target.css);
    }
    const want = norm(target.text);
    return (
      [...doc.querySelectorAll("a,button,label")].find((el) =>
        norm(el.textContent).includes(want)
      ) ?? null
    );
  };

  const submit = async (form: El, action: string | null) => {
    const fields: [string, string][] = [];
    for (const el of form.querySelectorAll("input,select,textarea")) {
      const name = el.getAttribute("name");
      const kind = el.getAttribute("type");
      if (name === null) {
        continue;
      }
      if (kind === "checkbox" || kind === "radio") {
        if (isChecked(el)) {
          fields.push([name, el.getAttribute("value") ?? "on"]);
        }
      } else {
        fields.push([name, valueOf(el)]);
      }
    }
    await load(
      (form.getAttribute("method") ?? "get").toUpperCase(),
      action ?? form.getAttribute("action") ?? url,
      new URLSearchParams(fields).toString()
    );
  };

  const origin = () => (url === "about:blank" ? "null" : new URL(url).origin);

  const tab: Tab = {
    choose: (target, option) =>
      attempt("choose", () => {
        const el = find(target);
        if (el === null || el.tagName !== "SELECT") {
          return false;
        }
        const opt = [...el.querySelectorAll("option")].find(
          (o) =>
            o.getAttribute("value") === option ||
            norm(o.textContent) === norm(option)
        );
        if (opt === undefined) {
          return false;
        }
        values.set(el, opt.getAttribute("value") ?? "");
        return true;
      }),
    click: (at) =>
      attempt("click", async () => {
        const el = handles[at.x];
        if (el === undefined) {
          throw new Error("nothing there");
        }
        const kind = el.getAttribute("type");
        if (el.tagName === "A") {
          await load("GET", el.getAttribute("href") ?? url);
        } else if (el.tagName === "INPUT" && kind === "checkbox") {
          checked.set(el, !isChecked(el));
        } else if (el.tagName === "INPUT" && kind === "radio") {
          for (const other of doc?.querySelectorAll(
            `input[type="radio"][name="${el.getAttribute("name") ?? ""}"]`
          ) ?? []) {
            checked.set(other, false);
          }
          checked.set(el, true);
        } else if (el.tagName === "BUTTON" && kind !== "button") {
          const form = el.closest("form");
          if (form !== null) {
            await submit(form, el.getAttribute("formaction"));
          }
        } else {
          focused = el;
        }
      }),
    cookies: attempt("cookies", () => {
      const path = url === "about:blank" ? "/" : new URL(url).pathname;
      const host = url === "about:blank" ? "" : new URL(url).hostname;
      return jar.filter((c) => {
        const d = (c.domain ?? "").replace(/^\./u, "");
        const p = c.path ?? "/";
        return (
          (d === host || host.endsWith(`.${d}`)) &&
          (path === p || path.startsWith(p.endsWith("/") ? p : `${p}/`))
        );
      });
    }),
    // A GET as the page's own fetch makes it: same origin only, a redirect not followed.
    fetch: (method, target) =>
      method === "GET"
        ? attempt("fetch", async () => await asked(target))
        : Effect.fail(
            new BrowserFailed({
              reason: "the stand-in's pages call no endpoint but with a GET",
            })
          ),
    go: (target) => attempt("go", async () => await load("GET", target)),
    confirm: Effect.succeed(false),
    handoff: () => Effect.succeed(false),
    id: tabId,
    locate: (target, select) =>
      attempt("locate", () => {
        const el = find(target);
        if (el === null) {
          return Option.none();
        }
        if (select) {
          focused = el;
        }
        handles.push(el);
        return Option.some({ x: handles.length - 1, y: 0 });
      }),
    press: (key) =>
      attempt("press", async () => {
        const form = focused?.closest("form") ?? null;
        if (key === "Enter" && form !== null && focused?.tagName === "INPUT") {
          await submit(form, null);
        }
      }),
    field: (css) =>
      attempt("field", () => {
        const el = doc?.querySelector(css) ?? null;
        if (el === null) {
          return Option.none();
        }
        const form = el.closest("form");
        const tag = el.tagName;
        const type = (el.getAttribute("type") ?? "").toLowerCase();
        return Option.some(
          form === null
            ? { tag, type }
            : {
                submitsTo: new URL(form.getAttribute("action") ?? "", url).href,
                tag,
                type,
              }
        );
      }),
    listed: Effect.succeed(true),
    probe: (checks) =>
      attempt("probe", () => ({
        matched: Object.entries(checks)
          .filter(([, list]) =>
            list.some((css) => (doc?.querySelector(css) ?? null) !== null)
          )
          .map(([name]) => name),
        origin: origin(),
        path: url === "about:blank" ? "" : new URL(url).pathname,
        status,
      })),
    read: (each, fields, single) =>
      attempt("read", () => {
        if (doc === undefined) {
          return null;
        }
        const pick = pickFields(fields, { isChecked, valueOf }, single);
        return each === undefined
          ? pick(doc)
          : [...doc.querySelectorAll(each)].map(pick);
      }),
    requests: attempt("requests", () => ({
      dropped: 0,
      entries: [...requested],
    })),
    setCookies: (cookies) =>
      attempt("set cookies", () => {
        jar = [...jar, ...cookies];
      }),
    // The form browser has no stored keys. Clearing an empty store still checks the origin.
    hasCheckStorage: () => Effect.succeed(false),
    removeCheckStorage: (keys) =>
      Effect.sync(() => keys.every((k) => k.origin === origin())),
    setStorage: () => Effect.succeed(true),
    storage: () => Effect.succeed({}),
    // LinkedIn's description has no step that opens a view behind a #.
    view: () =>
      Effect.fail(
        new BrowserFailed({ reason: "no step here opens a view behind a #" })
      ),
    leave: Effect.fail(
      new BrowserFailed({ reason: "no step here opens a view behind a #" })
    ),
    // LinkedIn's pages trade no code for a token.
    trade: () =>
      Effect.fail(new BrowserFailed({ reason: "no page here trades a code" })),
    type: (value) =>
      attempt("type", () => {
        if (focused === undefined) {
          throw new Error("no field has focus");
        }
        values.set(focused, value);
      }),
  };
  return tab;
};

export const formBrowser = (): FormBrowser => {
  const opened = { count: 0, open: 0 };

  return {
    layer: Layer.succeed(
      Browser,
      Browser.of({
        ready: Effect.succeed(true),
        takesProxy: Effect.succeed(false),
        open: () =>
          Effect.acquireRelease(
            Effect.sync(() => {
              opened.count += 1;
              opened.open += 1;
              return makeTab(`tab-${opened.count}`);
            }),
            () =>
              Effect.sync(() => {
                opened.open -= 1;
              })
          ),
      })
    ),
    opened,
  };
};
