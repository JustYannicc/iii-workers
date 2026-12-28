// Every way to a site goes through the gate, and the gate asks the account's route first: an
// account set to a route that is not available gets no tab and sends nothing, whichever function
// is called and whenever the route was changed, so a path added later cannot forget the route.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Layer, Option, Schema } from "effect";
import { call, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { afterAll, test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { KEEP_ALIVE, RENEW_ENDING } from "../src/account-functions.ts";
import * as browserContracts from "../src/browser-contracts.ts";
import * as contracts from "../src/contracts.ts";
import {
  bringSignIn,
  canSignIn,
  changed,
  check,
  confirmBrought,
  continueSignIn,
  discard,
  discover,
  discoveries,
  download,
  dropBrought,
  endSignIn,
  forHost,
  handOverCancel,
  handOverOnDone,
  handOverStart,
  handOverStatus,
  json,
  listAccounts,
  register,
  run,
  signIn,
  signOut,
} from "../src/contracts.ts";
import type { Site } from "../src/contracts.ts";
import { followOffSite, openTab, sendAs } from "../src/gate.ts";
import { findAccount, saveAccount } from "../src/records.ts";
import { hostsOf } from "../src/rules.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import type { Saved } from "../src/store.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { defaults, harness, sweepEndingNow, sweepNow } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

// ---- What the source may import and call ----------------------------------------------------

const SOURCE = fileURLToPath(new URL("../src/", import.meta.url));

/** Every source file under src/, at any depth, as its path from src/ and its text. */
const sources = (dir = SOURCE): { file: string; text: string }[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(at);
    }
    return /\.[cm]?[jt]sx?$/u.test(entry.name)
      ? [
          {
            file: path.relative(SOURCE, at).split(path.sep).join("/"),
            text: readFileSync(at, "utf-8"),
          },
        ]
      : [];
  });

/** The text without comments; a `//` inside a string such as a URL follows a colon and stays. */
const code = (text: string) =>
  text
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/(?<lead>^|[^:"'`\w])\/\/.*$/gmu, "$<lead>");

interface Imported {
  readonly file: string;
  /** A file under src/ (`browser.ts`), or a package (`undici`). */
  readonly from: string;
  readonly inSource: boolean;
  /** The names taken as values; `*` for a namespace, `export *` or a bare import. */
  readonly values: readonly string[];
}

/** The value names an import or re-export clause takes (`{ type A, B as C }, * as D`). */
const valuesOf = (clause: string): string[] => {
  if (clause === "") {
    return ["*"];
  }
  if (/^type\b/u.test(clause)) {
    return [];
  }
  const braced = /\{(?<names>[^}]*)\}/u.exec(clause)?.groups?.names ?? "";
  const named = braced
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("type "))
    .map((part) => part.split(/\s+as\s+/u)[0] ?? part);
  const rest = clause
    .replace(/\{[^}]*\}/u, "")
    .replaceAll(",", " ")
    .trim();
  if (rest === "") {
    return named;
  }
  return [...named, rest.includes("*") ? "*" : "default"];
};

/** Every import and re-export in a file's code, with the names it takes as values (not types). */
const importsOf = (file: string, body: string): Imported[] =>
  [
    ...body.matchAll(
      /^\s*(?:import|export)\s+(?<clause>[^;]*?)\s*from\s*["'](?<spec>[^"']+)["']/gmu
    ),
    ...body.matchAll(/^\s*import\s*["'](?<spec>[^"']+)["']/gmu),
  ].map((m) => {
    const spec = m.groups?.spec ?? "";
    const inSource = spec.startsWith(".");
    return {
      file,
      from: inSource
        ? path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))
        : spec,
      inSource,
      values: valuesOf((m.groups?.clause ?? "").trim()),
    };
  });

/** What every function contract carries: its id. */
const Contract = Schema.Struct({ id: Schema.String });

/** The function contracts a module exports whose id starts with `prefix`, by export name and id. */
const contractsIn = (
  module: typeof browserContracts | typeof contracts,
  prefix: string
) =>
  Object.entries(module).flatMap(([name, value]) =>
    Option.toArray(Schema.decodeUnknownOption(Contract)(value)).flatMap(
      ({ id }) => (id.startsWith(prefix) ? [{ id, name }] : [])
    )
  );

/** The stock browser's function contracts, by the names browser-contracts.ts exports them under. */
const browserFunctions = contractsIn(browserContracts, "browser::").map(
  (c) => c.name
);

/** Packages src/ may import, and where; any other is refused until it is listed here. */
const packages = new Map<string, readonly string[] | "anywhere">(
  Object.entries({
    effect: "anywhere",
    evlog: "anywhere",
    "iii-effect": "anywhere",
    // Only the two read contracts. The socket adapter stays outside this worker.
    "iii-effect-adapters/egress-contracts": ["egress.ts"],
    // The one-time code of a vault login: a pure function of its seed and the time.
    "iii-effect-adapters/one-time-code": ["signing.ts"],
    "iii-effect-adapters/schedule": "anywhere",
    "iii-effect-adapters/secrets": "anywhere",
    // A json write's path template, filled as connect::request fills one: a pure function.
    "connect/path-template": ["approved-json.ts"],
    // The approval a site write is built from: its proof, never a request.
    "person-approval": ["approval.ts", "approved-json.ts", "site.ts"],
    "node:crypto": "anywhere",
    "node:zlib": "anywhere",
    // The HTTP client and the address guard under it.
    "node:dns": ["addresses.ts"],
    "node:net": ["addresses.ts"],
    undici: ["addresses.ts", "http.ts"],
    // Which part of a host is a public suffix: a list inside the package, read by a pure function.
    tldts: ["brought-cookies.ts"],
  })
);

/** Where a package may be imported: listed by its full name, or by its own name for a subpath. */
const placesFor = ({ from, values }: Imported) => {
  // Only the account reservation. Other Connect contracts can send requests to sites.
  if (from === "connect/contracts") {
    return values.length === 1 && values[0] === "webClaim"
      ? ["connect-store.ts"]
      : undefined;
  }
  return packages.get(from) ?? packages.get(from.split("/")[0] ?? from);
};

/** What in `files` reaches the network some other way than through the gate. */
/** Any module may name these: web-sessions' own functions and the vault's. */
const ANY = "*";

/** Each other worker a module may name, and the one module that may name it. */
const namedFrom: ReadonlyMap<string, string> = new Map([
  ["web-sessions", ANY],
  ["secrets", ANY],
  // The stock browser only from its contracts.
  ["browser", "browser-contracts.ts"],
  // The engine's registry, read for what the running browser takes; it reaches no site.
  ["engine", "browser-contracts.ts"],
  // Connect keeps the sessions and says where; it reaches no site.
  ["connect", "connect-contracts.ts"],
  // The tailscale worker says whether a route is up and proves where it leaves; it carries
  // nothing of an account's.
  ["tailscale", "egress.ts"],
]);

const strays = (files: readonly { file: string; text: string }[]) => {
  const stripped = files.map((f) => ({ body: code(f.text), file: f.file }));
  const imports = stripped.flatMap((f) => importsOf(f.file, f.body));
  const problems: string[] = [];
  const takes = (
    module: string,
    names: readonly string[] | "any",
    allowed: readonly string[],
    why: string
  ) => {
    for (const i of imports) {
      const taken = i.values.filter(
        (v) => names === "any" || v === "*" || names.includes(v)
      );
      if (i.from === module && taken.length > 0 && !allowed.includes(i.file)) {
        problems.push(
          `${i.file} takes ${taken.join(", ")} from ${module}: ${why}`
        );
      }
    }
  };
  takes(
    "browser.ts",
    ["Browser"],
    ["gate.ts", "browser-stock.ts"],
    "a tab comes from gate.ts's openTab"
  );
  takes(
    "browser-contracts.ts",
    browserFunctions,
    ["browser-stock.ts"],
    "the stock browser is driven only through the Browser service"
  );
  takes(
    "http.ts",
    "any",
    ["gate.ts"],
    "a request carrying a session goes through gate.ts"
  );
  for (const i of imports.filter((one) => !one.inSource)) {
    const allowed = placesFor(i);
    if (allowed === undefined) {
      problems.push(
        `${i.file} imports ${i.from}, which this test does not know: list it in \`packages\` once it is clear it cannot reach a site`
      );
    } else if (allowed !== "anywhere" && !allowed.includes(i.file)) {
      problems.push(
        `${i.file} imports ${i.from}, kept to ${allowed.join(", ")}`
      );
    }
  }
  for (const { file, body } of stripped) {
    // The page's own fetch runs in a tab, which the gate opened.
    if (
      file !== "page-scripts.ts" &&
      /(?<![\w.$])(?:fetch|sendBeacon)\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource)\b|\bglobalThis\b/u.test(
        body
      )
    ) {
      problems.push(
        `${file} uses the runtime's own network (fetch, a socket, globalThis)`
      );
    }
    if (/(?<![\w.$])(?:import|require)\s*\(/u.test(body)) {
      problems.push(`${file} imports at run time, which no list here follows`);
    }
    // Another worker's function is reached by its id: the stock browser only from its contracts,
    // and no worker that could fetch on the worker's behalf at all.
    for (const m of body.matchAll(/\bid:\s*["'`](?<ns>[a-z0-9-]+)::/gu)) {
      const ns = m.groups?.ns ?? "";
      const from = namedFrom.get(ns);
      if (from !== ANY && from !== file) {
        problems.push(
          `${file} names a function of ${ns}::, which the gate does not stand in front of`
        );
      }
    }
  }
  return problems;
};

/**
 * `web-sessions/testing` and the modules under src/testing/: a test browser and a scripted site
 * that reach the network their own way (linkedom, node:http, fetch), for other workers' tests.
 * They are left out of the scan above, and in exchange nothing else may import them.
 */
const isTesting = (file: string) =>
  file === "testing.ts" || file.startsWith("testing/");

/** Each import of the testing modules from a module that is not one of them. */
const intoTesting = (files: readonly { file: string; text: string }[]) =>
  files.flatMap((f) =>
    isTesting(f.file)
      ? []
      : importsOf(f.file, code(f.text)).flatMap((i) =>
          i.inSource && isTesting(i.from)
            ? [`${i.file} imports ${i.from}, which only tests may load`]
            : []
        )
  );

/** Every module under src/ that `entries` load, following imports (types included) all the way. */
const reachable = (
  files: readonly { file: string; text: string }[],
  entries: readonly string[]
) => {
  const byFile = new Map(files.map((f) => [f.file, code(f.text)]));
  const seen = new Set<string>();
  const visit = (file: string) => {
    const body = byFile.get(file);
    if (seen.has(file) || body === undefined) {
      return;
    }
    seen.add(file);
    for (const i of importsOf(file, body)) {
      if (i.inSource) {
        visit(i.from);
      }
    }
  };
  for (const entry of entries) {
    visit(entry);
  }
  return seen;
};

test("only the gate opens a tab or sends a request to a site", () => {
  const files = sources();
  assert.ok(
    files.some((f) => f.file === "gate.ts"),
    "src/gate.ts is read"
  );
  assert.ok(
    files.some((f) => isTesting(f.file)),
    "the testing modules are found, so leaving them out leaves something out"
  );
  assert.deepEqual(strays(files.filter((f) => !isTesting(f.file))), []);
});

test("the worker and the entries other workers import never load the testing modules", () => {
  const files = sources();
  assert.deepEqual(intoTesting(files), []);
  // What the bundle runs and what the package hands out, `./testing` aside.
  const entries = [
    "index.ts",
    ...Object.entries(manifest.exports).flatMap(([name, file]) =>
      name === "./testing" ? [] : [path.posix.relative("./src", file)]
    ),
  ];
  const loaded = reachable(files, entries);
  assert.ok(loaded.has("gate.ts"), "the walk follows imports");
  assert.deepEqual([...loaded].filter(isTesting), []);
  // The scan's own cases: an import of a testing module from anywhere else is caught.
  assert.notDeepEqual(
    intoTesting([
      {
        file: "calls.ts",
        text: 'import { fakeBrowser } from "./testing/fake-browser.ts";',
      },
    ]),
    []
  );
  assert.notDeepEqual(
    intoTesting([{ file: "sub/x.ts", text: 'export * from "../testing.ts";' }]),
    []
  );
});

const caught = (file: string, text: string) => strays([{ file, text }]);

test("the scan catches the ways round it", () => {
  const refused = [
    ["calls.ts", 'import { type Tab, Browser as B } from "./browser.ts";'],
    ["calls.ts", 'import * as tabs from "./browser.ts";'],
    ["sub/x.ts", 'export * from "../http.ts";'],
    [
      "x.ts",
      'import {\n  start,\n  navigate,\n} from "./browser-contracts.ts";',
    ],
    ["x.ts", 'import "undici";'],
    ["x.ts", 'import { request } from "undici";'],
    ["x.ts", 'import { get } from "node:https";'],
    [
      "egress.ts",
      'import { serveEgress } from "iii-effect-adapters/pool-egress";',
    ],
    ["x.ts", 'import { HttpClient } from "iii-effect-adapters/http";'],
    ["calls.ts", 'import { webClaim } from "connect/contracts";'],
    ["connect-store.ts", 'import * as connect from "connect/contracts";'],
    [
      "connect-store.ts",
      'import { request as send } from "connect/contracts";',
    ],
    [
      "connect-store.ts",
      'import { webClaim, request } from "connect/contracts";',
    ],
    ["x.ts", "const r = await fetch(url);"],
    ["x.ts", 'const r = globalThis["fetch"](url);'],
    ["x.ts", "const m = await import(name);"],
    ["x.ts", 'const f = defineFunction({ id: "http::fetch" });'],
  ];
  for (const [file = "", text = ""] of refused) {
    assert.notDeepEqual(caught(file, text), [], `${file}: ${text}`);
  }
  const allowed = [
    ["connect-store.ts", 'import { webClaim } from "connect/contracts";'],
    ["x.ts", 'import type { Browser, Tab } from "./browser.ts";'],
    ["x.ts", 'import { BrowserFailed } from "./browser.ts";'],
    ["x.ts", 'import { Cookie } from "./browser-contracts.ts";'],
    ["x.ts", "const answer = yield* tab.fetch(method, url);"],
    ["x.ts", '// fetch(url) in a comment\nconst u = "https://x.example.com";'],
  ];
  for (const [file = "", text = ""] of allowed) {
    assert.deepEqual(caught(file, text), [], `${file}: ${text}`);
  }
});

// ---- The gate itself --------------------------------------------------------------------------

const away: Settings["routes"] = {
  "stand-in/personal": { runs_on: "device" },
};

test("the gate itself: no tab, no call, no file for an account whose route is not available", async () => {
  const browser = fakeBrowser();
  const env = Layer.mergeAll(
    browser.layer,
    settings.of({ ...defaults, routes: away }),
    testLayer({ name: "web-sessions" })
  );
  /** The tag a refusal carries, or ok. */
  const outcome = async <A, E extends { readonly _tag: string }>(
    effect: Effect.Effect<A, E, Layer.Success<typeof env>>
  ) => {
    const r = await Effect.runPromise(
      Effect.result(effect).pipe(Effect.provide(env))
    );
    return r._tag === "Success" ? "ok" : r.failure._tag;
  };
  const described = describeStandIn("https://shop.example.com");
  const tab = await outcome(
    Effect.scoped(
      openTab(described, "personal", { ttlMs: 1000, visible: false })
    )
  );
  const sent = await outcome(
    sendAs(
      described,
      "personal",
      { cookies: [], saved_at: "", storage: {} },
      "GET",
      new URL("https://shop.example.com/api/cart"),
      undefined,
      {}
    )
  );
  const file = await outcome(
    followOffSite(
      described,
      "personal",
      new URL("https://files.example.com/a.pdf"),
      1000
    )
  );
  assert.deepEqual(
    [tab, sent, file],
    ["RouteUnavailable", "RouteUnavailable", "RouteUnavailable"]
  );
  assert.equal(browser.opened.count, 0, "no tab opened");
});

// ---- Every function ---------------------------------------------------------------------------

type Called = Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>;

/** The tag of the failure a call ends in, or what it returned as JSON. */
const outcomeOf = (effect: Called) =>
  Effect.result(effect).pipe(
    Effect.map((r) =>
      r._tag === "Success" ? JSON.stringify(r.success) : r.failure._tag
    )
  );

const site = await startStandIn();
// Another host serving files, as a site's storage service does. A file is followed only over https,
// so this host counts connections: one arriving is the follow going out, whatever TLS says next.
const files: string[] = [];
const fileHost = createServer((socket) => {
  files.push("connection");
  socket.destroy();
});
fileHost.listen(0, "127.0.0.1");
await once(fileHost, "listening");
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  fileHost.address()
);
site.away.to = `https://127.0.0.1:${port}/T1.pdf`;

const vault = {
  BRIDGE_AUTH: "bridge authorization for route checks",
  SHOP_PW: PASSWORD,
  SHOP_USER: USER,
};
const login = { password: "secret://SHOP_PW", username: "secret://SHOP_USER" };
const as = { account: "personal", site: "stand-in" } as const;
const handOverOrigin = "http://127.0.0.1:29327";
const handOverInput = {
  account: "personal",
  auth: "secret://BRIDGE_AUTH",
  fields: [{ from: "cookie", key: "sid", name: "sid" }],
  sign_in: {
    done: `${site.origin}/account`,
    url: `${site.origin}/login`,
  },
  site: "stand-in",
  to: { origin: handOverOrigin, path: "/_matrix/provision/v1/login" },
} satisfies typeof handOverStart.input.Type;
const reading = {
  ...as,
  intent: "read",
  steps: [{ do: "go", path: "/cart" }],
} as const;

/** Each function that can reach a site, called for the account. */
const reaches = {
  [bringSignIn.id]: call(bringSignIn, {
    ...as,
    secret_cookies: [
      {
        domain: new URL(site.origin).hostname,
        host_only: true,
        name: "sid",
        value: "brought for route checks",
      },
    ],
  }),
  [check.id]: call(check, as),
  [discover.id]: call(discover, as),
  [download.id]: call(download, { ...as, path: "/api/tickets/T1.pdf" }),
  [handOverStart.id]: call(handOverStart, handOverInput),
  [json.id]: call(json, { ...as, method: "GET", path: "/api/cart" }),
  [run.id]: call(run, reading),
  [signIn.id]: call(signIn, as),
  [KEEP_ALIVE]: call(sweepNow, {}),
  [RENEW_ENDING]: call(sweepEndingNow, {}),
} satisfies Readonly<Record<string, Called>>;

/** Each function that sends nothing to a site, whatever it is called with. */
const sendsNothing = new Set([
  canSignIn.id,
  changed.id,
  confirmBrought.id,
  continueSignIn.id,
  discard.id,
  discoveries.id,
  dropBrought.id,
  endSignIn.id,
  handOverCancel.id,
  handOverOnDone.id,
  handOverStatus.id,
  listAccounts.id,
  register.id,
  contracts.listRoutes.id,
  contracts.siteHosts.id,
  signOut.id,
  forHost.id,
]);

test("every function the worker registers is either one that reaches a site or one that sends nothing", () => {
  const registered = [
    ...contractsIn(contracts, "web-sessions::").map((c) => c.id),
    // The jobs: schedules, not contracts.
    KEEP_ALIVE,
    RENEW_ENDING,
  ];
  const known = new Set([...Object.keys(reaches), ...sendsNothing]);
  assert.deepEqual(
    registered.filter((id) => !known.has(id)),
    [],
    "list a new function in `reaches` (and in the cases below) or in `sendsNothing`"
  );
  assert.deepEqual(
    [...known].filter((id) => !registered.includes(id)),
    [],
    "a listed function the worker no longer has"
  );
});

/** A connected account with a stored session: anything that opened it would have one to restore. */
const connected = (
  kept: Map<string, Saved>,
  described: Site = describeStandIn(site.origin)
) =>
  Effect.gen(function* setUp() {
    yield* call(register, described);
    yield* saveAccount({
      account: "personal",
      site: "stand-in",
      state: "connected",
    });
    kept.set("stand-in/personal", {
      cookies: [{ name: "sid", value: "s-1" }],
      hosts: [...hostsOf(described)],
      saved_at: "2026-12-12T00:00:00.000Z",
      storage: {},
    });
  });

/** Two ways an account's route is not available: its own setting, or the site's requirement. */
const unroutable = [
  {
    described: () => describeStandIn(site.origin),
    routes: away,
    why: "the account is set to a route that is not available",
  },
  {
    described: () => describeStandIn(site.origin),
    // The whole site on a route no tailscale worker answers for: closed, never the engine's network.
    routes: {
      "stand-in": { egress: "home", runs_on: "engine" },
    } satisfies Settings["routes"],
    why: "the site is on an egress route that does not answer",
  },
];

for (const { described, routes, why } of unroutable) {
  test(`every function that reaches a site refuses when ${why}, with no tab and no request`, async () => {
    const h = harness({
      handOver: { "stand-in-shop": [handOverOrigin] },
      settings: { routes },
      vault,
    });
    const sent = site.requests.length;
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* connected(h.kept, described());
        const out = new Map<string, string>();
        for (const [id, called] of Object.entries(reaches)) {
          out.set(id, yield* outcomeOf(called));
        }
        out.set(
          "from the vault",
          yield* outcomeOf(call(signIn, { ...as, login }))
        );
        return Object.fromEntries(out);
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, {
      ...Object.fromEntries(
        Object.keys(reaches).map((id) => [id, "RouteUnavailable"])
      ),
      "from the vault": "RouteUnavailable",
      [KEEP_ALIVE]: JSON.stringify({ checked: 0, unroutable: 1 }),
      // The stand-in's sign-in is not renewed before an end.
      [RENEW_ENDING]: JSON.stringify({ checked: 0, unroutable: 0 }),
    });
    assert.equal(h.browser.opened.count, 0, "no tab opened");
    assert.equal(site.requests.length - sent, 0, "nothing reached the site");
    assert.ok(
      !h.events.some((e) => JSON.stringify(e).includes('"refused_by":"gate"')),
      "each refused at its own entry, before the gate"
    );
  });
}

// ---- The route changed during the call --------------------------------------------------------

/**
 * One call whose entry check passes and whose route is changed before it reaches the site, at the
 * first moment after the entry check that the call is known to be under way: only the gate is
 * left to refuse it.
 */
interface ChangedDuring {
  readonly path: string;
  readonly called: Called;
  /** How the call goes out when the route is left alone: the way the gate stops it. */
  readonly via: "tab" | "request" | "file";
  /** When the route changes: the call's first read of the session (default), its sign-in record, or the site's answer. */
  readonly on?: "session" | "record" | "site";
  readonly transport?: "http" | "page";
  /** What the call answers; RouteUnavailable by default. */
  readonly expect?: string;
  /** What the site sees before the route changes (the on-site half of a download). */
  readonly seen?: readonly string[];
}

const changes: readonly ChangedDuring[] = [
  { called: call(check, as), path: "accounts::check (tab)", via: "tab" },
  { called: call(run, reading), path: "run (tab)", via: "tab" },
  {
    called: call(json, { ...as, method: "GET", path: "/api/cart" }),
    path: "json (tab)",
    transport: "page",
    via: "tab",
  },
  {
    called: call(json, { ...as, method: "GET", path: "/api/cart" }),
    path: "json (HTTP carrying the session)",
    transport: "http",
    via: "request",
  },
  {
    called: call(download, { ...as, path: "/api/tickets/T1.pdf" }),
    path: "download (tab)",
    transport: "page",
    via: "tab",
  },
  {
    called: call(download, { ...as, path: "/api/tickets/away.pdf" }),
    on: "site",
    path: "download (the file followed off the site)",
    seen: ["GET /api/tickets/away.pdf"],
    transport: "http",
    via: "file",
  },
  { called: call(discover, as), path: "discover (tab)", via: "tab" },
  {
    called: call(signIn, { ...as, again: true, login }),
    path: "accounts::sign-in from the vault (tab)",
    via: "tab",
  },
  {
    called: call(signIn, { ...as, again: true }),
    on: "record",
    path: "accounts::sign-in by the person (tab)",
    via: "tab",
  },
  {
    called: call(sweepNow, {}),
    expect: JSON.stringify({ checked: 0, unroutable: 1 }),
    path: "keep-alive (tab)",
    via: "tab",
  },
];

/**
 * The stand-in called one way: in a tab, or over HTTP with its cookies alone (its app tokens live
 * in a tab's storage, which a stored session in a test does not hold).
 */
const over = (transport: "http" | "page"): Site => {
  const described = describeStandIn(site.origin);
  return transport === "page"
    ? { ...described, transport }
    : {
        ...described,
        apis: described.apis.map(({ auth: _tokens, ...api }) => api),
        transport,
      };
};

/** Runs `c` with the route changed at its moment; what it answered and what reached anything. */
const changedDuring = async (c: ChangedDuring, change: boolean) => {
  const on = c.on ?? "session";
  const moment = { armed: false, change: () => {}, fired: false };
  const flip = () => {
    if (moment.armed) {
      moment.armed = false;
      moment.fired = true;
      moment.change();
    }
  };
  const h = harness({
    onCall: (request) => {
      if (
        on === "record" &&
        request.functionId === "state::compare-and-set" &&
        JSON.stringify(request.payload).includes('"state":"signing_in"')
      ) {
        flip();
      }
    },
    vault,
  });
  if (change) {
    moment.change = () => {
      h.change({ routes: away });
    };
  }
  // The session store's read and the site's answer: moments the call is under way.
  const read = h.kept.get.bind(h.kept);
  h.kept.get = (key) => {
    if (on === "session") {
      flip();
    }
    return read(key);
  };
  if (on === "site") {
    site.onRequest(flip);
  }
  const sent = site.requests.length;
  const filesBefore = files.length;
  const result = await h
    .run(
      Effect.gen(function* flow() {
        yield* connected(
          h.kept,
          c.transport === undefined
            ? describeStandIn(site.origin)
            : over(c.transport)
        );
        moment.armed = true;
        const outcome = yield* outcomeOf(c.called);
        const after = yield* findAccount("stand-in", "personal");
        return { outcome, state: after.pipe(Option.map((a) => a.state)) };
      })
    )
    .finally(() => {
      site.onRequest(undefined);
    });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    ...result.success,
    fired: moment.fired,
    // Logins bound to an account in the vault's registry.
    bound: [...h.vault.keys()].filter((k) =>
      k.startsWith("web-sessions-logins.")
    ),
    // The function's own check passed and the gate refused: the call's wide event says which.
    gate: h.events.some((e) =>
      JSON.stringify(e).includes('"refused_by":"gate"')
    ),
    otherHost: files.slice(filesBefore),
    site: site.requests.slice(sent),
    tabs: h.browser.opened.count,
  };
};

for (const c of changes) {
  test(`a route changed during the call stops it at the gate: ${c.path}`, async () => {
    const seen = await changedDuring(c, true);
    assert.ok(
      seen.fired,
      `the route changed after the entry check: ${JSON.stringify(seen)}`
    );
    assert.deepEqual(seen.outcome, c.expect ?? "RouteUnavailable");
    assert.ok(seen.gate, "refused by the gate, not at the function's entry");
    assert.deepEqual(seen.bound, [], "a login this sign-in bound is let go");
    assert.equal(seen.tabs, 0, "no tab opened");
    assert.deepEqual(seen.site, c.seen ?? [], "nothing else reached the site");
    assert.deepEqual(seen.otherHost, [], "nothing reached the other host");
    // Refused before the site was reached: the record says what it said before the call.
    assert.deepEqual(seen.state, Option.some("connected"));
  });
}

test("without the change, each of those calls reaches the site: the cases above stop at the gate, not before it", async () => {
  for (const c of changes) {
    // oxlint-disable-next-line no-await-in-loop -- the cases share the stand-in, one at a time
    const seen = await changedDuring(c, false);
    assert.ok(
      seen.fired,
      `${c.path}: the moment came: ${JSON.stringify(seen)}`
    );
    const out = {
      file: seen.otherHost.length,
      request: seen.site.length,
      tab: seen.tabs,
    }[c.via];
    assert.ok(
      out > 0,
      `${c.path}: no ${c.via} went out: ${JSON.stringify(seen)}`
    );
  }
});

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(async () => {
  fileHost.close();
  await site.close();
});
