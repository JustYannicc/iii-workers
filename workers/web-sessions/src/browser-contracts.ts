/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The part of iii's stock `browser` worker web-sessions uses, as it is on the registry
// (browser 0.3; schemas from browser/src/functions/*.rs). Only what is read is declared.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const SessionId = Schema.Struct({ session_id: Schema.String });
const Ms = Schema.Int;

export const Cookie = Schema.Struct({
  domain: Schema.optionalKey(Schema.String),
  expires: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  http_only: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  name: Schema.String,
  path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  same_site: Schema.optionalKey(Schema.NullOr(Schema.String)),
  secure: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  value: Schema.String,
});
export type Cookie = typeof Cookie.Type;

export const start = defineFunction({
  description: "Open a tab.",
  id: "browser::sessions::start",
  input: Schema.Struct({
    incognito: Schema.Boolean,
    preview: Schema.Boolean,
    // The tab's own proxy; the browser takes only one its operator listed in allowed_proxies.
    proxy: Schema.optionalKey(Schema.String),
    ttl_ms: Ms,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    session_id: Schema.String,
  }),
});

export const sessionsList = defineFunction({
  description: "List open tabs.",
  id: "browser::sessions::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    sessions: Schema.Array(Schema.Struct({ session_id: Schema.String })),
  }),
  readOnly: true,
});

export const stop = defineFunction({
  description: "Close a tab.",
  id: "browser::sessions::stop",
  input: SessionId,
  output: Schema.Struct({ ok: Schema.Boolean }),
});

export const navigate = defineFunction({
  description: "Go to an address.",
  id: "browser::navigate",
  input: Schema.Struct({
    session_id: Schema.String,
    timeout_ms: Ms,
    url: Schema.String,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    timed_out: Schema.optionalKey(Schema.Boolean),
    url: Schema.String,
  }),
});

export const act = defineFunction({
  description: "Click, type or press, as a person's input.",
  id: "browser::act",
  input: Schema.Struct({
    action: Schema.Literals(["click", "type", "press"]),
    key: Schema.optionalKey(Schema.String),
    session_id: Schema.String,
    text: Schema.optionalKey(Schema.String),
    x: Schema.optionalKey(Schema.Finite),
    y: Schema.optionalKey(Schema.Finite),
  }),
  output: Schema.Struct({ detail: Schema.String, ok: Schema.Boolean }),
});

export const execute = defineFunction({
  description: "Run async JavaScript in the page.",
  id: "browser::execute",
  input: Schema.Struct({
    code: Schema.String,
    session_id: Schema.String,
    timeout_ms: Ms,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    ok: Schema.Boolean,
    result: Schema.optionalKey(Schema.NullOr(Schema.Json)),
  }),
});

export const cookiesList = defineFunction({
  description: "Cookies for the current page and its frames.",
  id: "browser::cookies::list",
  input: SessionId,
  output: Schema.Struct({ cookies: Schema.Array(Cookie) }),
});

export const cookiesSet = defineFunction({
  description: "Set cookies in the tab's browser context.",
  id: "browser::cookies::set",
  input: Schema.Struct({
    cookies: Schema.Array(Cookie),
    session_id: Schema.String,
  }),
  output: Schema.Struct({ count: Schema.Int, ok: Schema.Boolean }),
});

export const handoff = defineFunction({
  description: "Pause for a person, with a banner in the page.",
  id: "browser::handoff",
  input: Schema.Struct({
    // What the button says. A browser worker that does not know it ignores it.
    confirm_label: Schema.optionalKey(Schema.String),
    instructions: Schema.String,
    session_id: Schema.String,
    timeout_ms: Ms,
  }),
  output: Schema.Struct({
    confirmed: Schema.Boolean,
    url: Schema.String,
    via: Schema.String,
  }),
});

export const handoffConfirm = defineFunction({
  description: "Confirm a pending handoff, as its Continue banner does.",
  id: "browser::handoff::confirm",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

export const chromiumStatus = defineFunction({
  description: "Whether the browser has a Chromium to run.",
  id: "browser::chromium::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ found: Schema.optionalKey(Schema.Boolean) }),
});

export const networkRead = defineFunction({
  description: "The tab's recorded requests.",
  id: "browser::network::read",
  input: Schema.Struct({ limit: Ms, session_id: Schema.String }),
  output: Schema.Struct({
    dropped: Schema.Int,
    entries: Schema.Array(
      Schema.Struct({
        method: Schema.String,
        mime_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
        status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
        url: Schema.String,
      })
    ),
  }),
});

// The engine's own registry: what the running browser's `sessions::start` takes, read before a tab
// is opened through a proxy, since a browser without per-tab proxies ignores the field.
export const functionsInfo = defineFunction({
  description: "Describe registered functions, with their request schemas.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({ functions: Schema.Array(Schema.Json) }),
  readOnly: true,
});
