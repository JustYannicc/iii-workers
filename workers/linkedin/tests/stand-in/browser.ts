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
  Cookie,
  Requested,
  Tab,
} from "../../../web-sessions/src/browser.ts";
// oxlint-disable-next-line import/no-relative-packages -- the kit's cookie rules, so the jar behaves as its own
import {
  afterSetCookies,
  cookieHeader,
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

/**
 * The fields' text, or their attribute where one is named; null where nothing matches. A hidden
 * or password input, a script, meta or link element, and an attribute named like a credential
 * read `[withheld]`, whatever is asked, as web-sessions' own read script does.
 */
const pickFields =
  (fields: Readonly<Record<string, Field>>) =>
  (root: { querySelector: El["querySelector"] }) =>
    Object.fromEntries(
      Object.entries(fields).map(([name, f]) => {
        const el = root.querySelector(f.css);
        if (el === null) {
          return [name, null];
        }
        const kind = (el.getAttribute("type") ?? "").toLowerCase();
        if (
          (el.tagName === "INPUT" &&
            (kind === "hidden" || kind === "password")) ||
          KEPT.has(el.tagName) ||
          (f.attr !== undefined &&
            /(?:token|secret|password|passwd|csrf|xsrf|nonce|auth|session|key|sig)/iu.test(
              f.attr
            ))
        ) {
          return [name, "[withheld]"];
        }
        return [
          name,
          f.attr === undefined
            ? (el.textContent ?? "").replaceAll(/\s+/gu, " ").trim()
            : el.getAttribute(f.attr),
        ];
      })
    );

/** One private tab with its own cookie jar and the values a person put in its forms. */
const makeTab = (tabId: string): Tab => {
  let jar: Cookie[] = [];
  const requested: Requested[] = [];
  let url = "about:blank";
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
  ): Promise<{ text: string; url: string }> => {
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
    return { text: await res.text(), url: target.href };
  };

  const load = async (verb: string, target: string, payload?: string) => {
    const out = await request(
      verb,
      new URL(target, url === "about:blank" ? undefined : url),
      payload
    );
    ({ url } = out);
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
    fetch: () =>
      Effect.fail(
        new BrowserFailed({ reason: "the stand-in's pages call no endpoint" })
      ),
    go: (target) => attempt("go", async () => await load("GET", target)),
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
    probe: (checks) =>
      attempt("probe", () => ({
        matched: Object.entries(checks)
          .filter(([, list]) =>
            list.some((css) => (doc?.querySelector(css) ?? null) !== null)
          )
          .map(([name]) => name),
        origin: origin(),
        path: url === "about:blank" ? "" : new URL(url).pathname,
      })),
    read: (each, fields) =>
      attempt("read", () => {
        if (doc === undefined) {
          return null;
        }
        return each === undefined
          ? pickFields(fields)(doc)
          : [...doc.querySelectorAll(each)].map(pickFields(fields));
      }),
    requests: attempt("requests", () => ({
      dropped: 0,
      entries: [...requested],
    })),
    setCookies: (cookies) =>
      attempt("set cookies", () => {
        jar = [...jar, ...cookies];
      }),
    setStorage: () => Effect.void,
    storage: () => Effect.succeed({}),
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
