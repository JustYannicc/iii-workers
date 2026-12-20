// The pages a person clicks through: plain HTML, no scripts. Shapes are ordered dither: every
// cell comes from one Bayer matrix compared with a density, so density carries form and state.
import { canConnect, notYetOf } from "./connection-status.ts";
import type { Account } from "./contracts.ts";

/** What a page function returns to iii's http worker. */
export interface PageResponse {
  readonly status_code: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** One SVG path of the cells whose density beats their Bayer threshold. `u` and `v` run 0 to 1. */
export const dither = (
  columns: number,
  rows: number,
  cell: number,
  density: (u: number, v: number) => number
): string => {
  const parts: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const threshold = ((BAYER[row % 4]?.[column % 4] ?? 0) + 0.5) / 16;
      if (density((column + 0.5) / columns, (row + 0.5) / rows) > threshold) {
        parts.push(`M${column * cell} ${row * cell}h${cell}v${cell}h-${cell}z`);
      }
    }
  }
  return parts.join("");
};

export const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const svg = (width: number, height: number, path: string, fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" shape-rendering="crispEdges"><path fill="${fill}" d="${path}"/></svg>`;

const asBackground = (image: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(image)}")`;

const CELL = 6;
const ACCENT = "#7fe3b5";
const ALERT = "#f0674a";

// A mass that is densest off-axis on the left and recedes to nothing on the right.
const field = svg(
  720,
  96,
  dither(
    120,
    16,
    CELL,
    (u, v) =>
      Math.max(0, 1 - u * 1.3) * (0.55 + 0.45 * Math.cos((v - 0.35) * Math.PI))
  ),
  "#d9d6cf"
);
// A control's edge: cells get denser toward the side that is pressed.
const edge = (fill: string, reach: number) =>
  asBackground(
    svg(
      48,
      48,
      dither(8, 8, CELL, (u) => Math.max(0, reach - u * reach * 1.15)),
      fill
    )
  );
const lamp = (fill: string, density: number) =>
  svg(
    18,
    18,
    dither(3, 3, CELL, () => density),
    fill
  );

const STYLE = `
:root{color-scheme:dark;--ink:#e8e6e1;--muted:#9a978f;--ground:#0c0c0d;--line:#2a2a2c;--edge:#77757a;--accent:${ACCENT};--alert:${ALERT}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.field{display:block;width:100%;height:96px;overflow:hidden;border-bottom:1px solid var(--line)}
.field svg{display:block;height:96px;width:auto}
main{max-width:44rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
h1{font-size:1.75rem;line-height:1.2;margin:0 0 .5rem;font-weight:600;text-wrap:balance}
h2{font-size:1.125rem;margin:2.75rem 0 .75rem;font-weight:600}
p{margin:0 0 1rem;max-width:68ch}
.muted{color:var(--muted)}
ul{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
li{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;padding:.875rem 0;border-bottom:1px solid var(--line)}
.who{flex:1 1 14rem;min-width:0}
.name{font:600 1rem/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.lamp{flex:none;line-height:0}
.state{display:block;color:var(--muted);font-size:.9375rem;overflow-wrap:anywhere}
.needs .state{color:var(--alert)}
.note{border:1px solid var(--edge);padding:.75rem 1rem;margin:1.25rem 0 0}
section{scroll-margin-top:1rem}
.actions{display:flex;flex-wrap:wrap;gap:.75rem}
form{display:flex;flex-wrap:wrap;align-items:end;gap:.75rem;margin-top:1.25rem}
label{display:grid;gap:.375rem;font-size:.9375rem;color:var(--muted);flex:1 1 12rem}
fieldset{border:0;margin:0;padding:0;flex:1 1 100%;display:flex;flex-wrap:wrap;gap:.5rem 1.25rem}
legend{font-size:.9375rem;color:var(--muted);padding:0;margin-bottom:.375rem}
label.check{display:flex;align-items:center;gap:.5rem;flex:none;color:var(--ink);min-height:44px}
label.check input{width:1.25rem;min-height:0;height:1.25rem;accent-color:var(--accent)}
input{font:1rem/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--ink);background:transparent;border:1px solid var(--edge);padding:.6875rem .75rem;min-height:44px;width:100%}
input:focus-visible,.button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.button{display:inline-flex;align-items:center;min-height:44px;padding:0 1.125rem 0 3.75rem;border:1px solid var(--accent);color:var(--ink);background:${edge(ACCENT, 0.9)} left center/48px 48px no-repeat;font:600 1rem/1 system-ui,-apple-system,"Segoe UI",sans-serif;text-decoration:none;cursor:pointer}
.button:hover{background-image:${edge(ACCENT, 1.5)}}
.button:active{background-image:${edge(ACCENT, 4)}}
.button.again{border-color:var(--alert);background-image:${edge(ALERT, 0.9)}}
.button.again:hover{background-image:${edge(ALERT, 1.5)}}
a{color:var(--ink)}
code{font:.9375rem ui-monospace,SFMono-Regular,Menlo,monospace}
.code code{font-size:2rem;letter-spacing:.2em}
`;

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'",
  "content-type": "text/html; charset=utf-8",
  // Nothing of a page's address goes to another site; its own forms still carry their Origin,
  // which a browser sends as "null" under no-referrer, and the allow page checks it.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

export const page = (
  status: number,
  title: string,
  body: string,
  /** Headers beside the page's own, such as a refresh while it waits for something. */
  extra: Readonly<Record<string, string>> = {}
): PageResponse => ({
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><div class="field" aria-hidden="true">${field}</div><main>${body}</main></body></html>`,
  headers: { ...extra, ...HEADERS },
  status_code: status,
});

export const redirect = (location: string): PageResponse => ({
  body: "",
  headers: { "cache-control": "no-store", location },
  status_code: 302,
});

/** One sign-in on the page: a suite, or a service of its own, with its accounts. */
export interface SuiteView {
  readonly id: string;
  readonly name: string;
  readonly services: readonly {
    readonly id: string;
    readonly name: string;
    readonly connecting?: { readonly not_yet?: string };
    /** Left unticked: asked for only when the person ticks it. */
    readonly optIn?: boolean;
  }[];
  /** sign_in: a button to the service. key: a field for the key's name. */
  readonly takes: "sign_in" | "key" | "mcp" | "mcp_client" | "web";
  /** For a key: a vault's pick page answers on this engine, so the page offers it. */
  readonly vault?: boolean;
  /** For an MCP server: its state in mcp-client, such as ready or needs_login. */
  readonly mcpState?: string;
  /** Nobody can sign in until whoever runs the engine sets up an OAuth app. */
  readonly needsSetUp: boolean;
  readonly notYet?: string | undefined;
  /** For a key sent as basic auth: the page asks for the user it goes with. */
  /** What the user that goes with a key is called on the form, when there is one. */
  readonly keyUser?: string;
  /** Services whose credential a stock worker reads, and whether a person allowed it. */
  readonly deliveries?: readonly {
    readonly service: string;
    readonly account: string;
    readonly name: string;
    readonly worker: string;
    readonly secret: string;
    readonly confirmed: boolean;
  }[];
  /** For a sign-in as a device of another company's account: whose, such as Amazon. */
  readonly signInWith?: string;
  /** For a service whose address is each account's own: what to ask for. */
  readonly site?: {
    readonly name: string;
    readonly example: string;
    /** For an Identity Center sign-in: what the region is called on the form. */
    readonly region?: string;
  };
  readonly accounts: readonly Account[];
}

/** A name nobody has taken yet: main first, then main-2, main-3. */
export const freeName = (taken: readonly string[]): string => {
  if (!taken.includes("main")) {
    return "main";
  }
  let next = 2;
  while (taken.includes(`main-${next}`)) {
    next += 1;
  }
  return `main-${next}`;
};

/** What a person typed or an agent wrote as a name, made into one: "My Work" becomes my-work. */
export const tidyName = (given: string): string =>
  given
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 32);

const accountState = (suite: SuiteView, account: Account) => {
  const needs = account.status === "needs_sign_in";
  const on = suite.services.filter((service) =>
    account.services.includes(service.id)
  );
  const names = on.map((service) => service.name);
  // A suite may still offer a new sign-in while none of this account's services can renew.
  const waiting = suite.notYet === undefined ? notYetOf(on) : undefined;
  const shown = suite.services.length > 1 ? ` · ${names.join(", ")}` : "";
  const state = needs
    ? `${account.site_blocked === true ? "Needs attention" : "Needs you"}. ${account.reason ?? "The saved sign-in stopped working."}`
    : `${account.key_unchecked === true ? "Key saved, not checked" : "Connected"}${account.identity_unknown === true ? "" : ` · ${account.identity.name}`}${account.default ? " · default" : ""}${shown}`;
  return waiting === undefined ? state : `${state} ${waiting}`;
};

const accountRow = (base: string, suite: SuiteView) => (account: Account) => {
  const needs = account.status === "needs_sign_in";
  const again =
    suite.notYet === undefined &&
    account.sign_in_url !== `${base}/connect#${suite.id}` &&
    needs &&
    account.site_blocked !== true &&
    (suite.takes === "sign_in" || suite.takes === "web")
      ? `<a class="button again" href="${escape(account.sign_in_url)}">Sign in again</a>`
      : "";
  // A service of the suite this account does not have yet is one click away.
  const more =
    suite.notYet !== undefined || needs || suite.takes === "key"
      ? ""
      : suite.services
          .filter(
            (service) =>
              canConnect(service) && !account.services.includes(service.id)
          )
          .map((service) => {
            const url = new URL(`${base}/connect/start`);
            url.searchParams.set("service", service.id);
            url.searchParams.set("account", account.account);
            return `<a class="button" href="${escape(url.href)}">Turn on ${escape(service.name)}</a>`;
          })
          .join("");
  const mark = needs ? lamp(ALERT, 0.5) : lamp(ACCENT, 1);
  return `<li class="${needs ? "needs" : "ok"}"><span class="lamp" aria-hidden="true">${mark}</span><span class="who"><span class="name">${escape(account.account)}</span><span class="state">${escape(accountState(suite, account))}</span></span>${again}${more}</li>`;
};

/**
 * For an Identity Center sign-in: the region its Identity Center lives in. Not required: a
 * regional portal's start URL names its region, and connect asks when it is needed.
 */
const regionField = (suite: SuiteView) =>
  suite.site?.region === undefined
    ? ""
    : `<label for="region-${escape(suite.id)}">${escape(suite.site.region)}, such as us-east-1<input id="region-${escape(suite.id)}" name="region" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false"></label>`;

const nameField = (suite: SuiteView, more: boolean) => {
  const id = `name-${escape(suite.id)}`;
  const suggestion = freeName(suite.accounts.map((account) => account.account));
  const site =
    suite.site === undefined
      ? ""
      : `<label for="site-${escape(suite.id)}">${escape(suite.site.name)}, such as ${escape(suite.site.example)}<input id="site-${escape(suite.id)}" name="site" required maxlength="253" autocomplete="off" autocapitalize="none" spellcheck="false"></label>${regionField(suite)}`;
  return `<label for="${id}">${more ? "A name for the next account, such as work" : "A name for this account"}<input id="${id}" name="account" value="${escape(suggestion)}" required maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false"></label><input type="hidden" name="suggested" value="${escape(suggestion)}">${site}`;
};

// A sign-in asks for what the ticked services need, and nothing more.
const signInForm = (base: string, suite: SuiteView, more: boolean) => {
  const [first] = suite.services;
  if (first === undefined) {
    return "";
  }
  const choices =
    suite.services.length > 1
      ? `<fieldset><legend>Turn on</legend>${suite.services
          .map(
            (service) =>
              `<label class="check"><input type="checkbox" name="on.${escape(service.id)}" value="1"${service.optIn === true ? "" : " checked"}> ${escape(service.name)}</label>`
          )
          .join("")}</fieldset>`
      : "";
  return `<form method="post" action="${escape(base)}/connect/start"><input type="hidden" name="service" value="${escape(first.id)}">${choices}${nameField(suite, more)}<button class="button" type="submit">${suite.signInWith === undefined ? `Connect ${more ? "another " : ""}${escape(suite.name)}` : `Sign in with ${escape(suite.signInWith)}`}</button></form>`;
};

// The key itself is never typed here: only the name it is kept under in the secret store.
const keyForm = (base: string, suite: SuiteView, more: boolean) => {
  const [first] = suite.services;
  if (first === undefined) {
    return "";
  }
  const id = `secret-${escape(suite.id)}`;
  return `<form method="post" action="${escape(base)}/connect/link"><input type="hidden" name="service" value="${escape(first.id)}">${nameField(suite, more)}${suite.keyUser === undefined ? "" : `<label for="user-${escape(suite.id)}">${escape(suite.keyUser)}<input id="user-${escape(suite.id)}" name="user" required maxlength="254" autocomplete="off" autocapitalize="none" spellcheck="false"></label>`}<label for="${id}">Where the key is kept, such as secret://${escape(suite.id.toUpperCase().replaceAll("-", "_"))}_KEY<input id="${id}" name="secret" required pattern="secret://.+" autocomplete="off" autocapitalize="none" spellcheck="false"></label><button class="button" type="submit">Link ${more ? "another " : ""}${escape(suite.name)} key</button></form>`;
};

// An MCP server is signed in to by mcp-client; the page shows where it stands and starts it.
const mcpAction = (base: string, suite: SuiteView) => {
  const [first] = suite.services;
  if (first === undefined) {
    return "";
  }
  const ready = suite.mcpState === "ready";
  const url = new URL(`${base}/connect/start`);
  url.searchParams.set("service", first.id);
  url.searchParams.set("account", "main");
  let state = `In mcp-client: ${suite.mcpState ?? "not listed yet"}.`;
  if (ready) {
    state = "Connected through mcp-client.";
  }
  return `<p class="muted">${escape(state)}</p><p class="actions"><a class="button${ready ? "" : " again"}" href="${escape(url.href)}">${ready ? "Sign in again to" : "Connect"} ${escape(suite.name)}</a></p>`;
};

// A key can come straight from the person's vault: the secrets layer's pick page, then nothing.
const pickLink = (base: string, suite: SuiteView) => {
  const [first] = suite.services;
  if (first === undefined) {
    return "";
  }
  const url = new URL(`${base}/connect/pick`);
  url.searchParams.set("service", first.id);
  return `<p class="actions"><a class="button" href="${escape(url.href)}">Pick it from your vault</a></p>`;
};

const suiteSection = (
  base: string,
  listed: SuiteView,
  allowBase: string
): string => {
  const rows = listed.accounts.map(accountRow(base, listed));
  const suite = {
    ...listed,
    services: listed.services.filter(canConnect),
  };
  const more = suite.accounts.length > 0;
  let action = signInForm(base, suite, more);
  if (suite.notYet !== undefined) {
    action = `<p class="note">${escape(suite.notYet)}</p>`;
  } else if (suite.needsSetUp) {
    action = `<p class="note">Nobody can sign in to ${escape(suite.name)} here yet. Whoever runs this engine sets up its app once, and then everyone connects with one click.</p>`;
  } else if (suite.takes === "key") {
    action =
      (suite.vault === true ? pickLink(base, suite) : "") +
      keyForm(base, suite, more);
  } else if (suite.takes === "mcp") {
    action = mcpAction(base, suite);
  } else if (suite.takes === "mcp_client") {
    action = `<p class="note">${escape(suite.name)}'s accounts are added on the Connections page in iii's console.</p>`;
  }
  return `<section id="${escape(suite.id)}"><h2>${escape(suite.name)}</h2>${rows.length === 0 ? "" : `<ul>${rows.join("")}</ul>`}${more ? deliveryLines(allowBase, suite) : ""}${action}</section>`;
};

/** A stock worker that reads a service's credential: allowed, or a button to allow it. */
const deliveryLines = (base: string, suite: SuiteView): string =>
  (suite.deliveries ?? [])
    .map((delivery) => {
      if (delivery.confirmed) {
        return `<p class="muted">${escape(delivery.worker)} reads ${escape(delivery.name)}'s sign-in of <code>${escape(delivery.account)}</code> as <code>secret://${escape(delivery.secret)}</code>; connect keeps it current.</p>`;
      }
      const url = new URL(`${base}/connect/deliver`);
      url.searchParams.set("service", delivery.service);
      url.searchParams.set("account", delivery.account);
      return `<p class="note">${escape(delivery.name)} asks for ${escape(delivery.worker)} to read the sign-in of <code>${escape(delivery.account)}</code> as <code>secret://${escape(delivery.secret)}</code>. Nothing is handed over until you allow it.</p><p class="actions"><a class="button" href="${escape(url.href)}">Review</a></p>`;
    })
    .join("");

/**
 * Before connect hands a sign-in to another worker: who gets it, under which name, and a button
 * the person presses if they mean it.
 */
export const deliverPage = (
  base: string,
  delivery: {
    readonly name: string;
    readonly worker: string;
    /** The secret's name, for tracing; none for a declared copy, whose name is never shown. */
    readonly secret?: string;
    readonly account: string;
    readonly identity: string;
    readonly bindings: readonly string[];
    readonly offer: string;
    /** What the sign-in may do at the service, as it granted it. */
    readonly scopes: readonly string[];
  }
): PageResponse => {
  const action = new URL(`${base}/connect/deliver`);
  action.searchParams.set("offer", delivery.offer);
  // In plain words: what the worker would do as whom. The secret's own name, and which settings
  // read it, are there for tracing only, behind a disclosure.
  const { secret } = delivery;
  const read =
    delivery.bindings.length === 0
      ? `${escape(delivery.worker)} is not set up to read it yet: once you allow it, point ${escape(delivery.worker)}'s setting at the name under For tracing.`
      : `${escape(delivery.worker)} is already set up to read it: allowing this is what fills it.`;
  const traced =
    secret === undefined
      ? ""
      : `<details><summary>For tracing</summary><p>Kept as <code>secret://${escape(secret)}</code>${delivery.bindings.length === 0 ? "" : `, read by ${delivery.bindings.map((entry) => `<code>${escape(entry)}</code>`).join(", ")}`}.</p></details>`;
  return page(
    200,
    `Let ${delivery.worker} use your ${delivery.name} sign-in?`,
    `<h1>Let ${escape(delivery.worker)} use your ${escape(delivery.name)} sign-in?</h1><p>${escape(delivery.worker)} wants to use your ${escape(delivery.name)} sign-in for the account ${escape(delivery.account)} (${escape(delivery.identity)}), and act as that account at ${escape(delivery.name)}. Connect keeps it current, and takes it back if any of this changes.</p>${secret === undefined ? "" : `<p>${read}</p>`}${delivery.scopes.length === 0 ? "" : `<p>What it may do there: ${delivery.scopes.map((scope) => `<code>${escape(scope)}</code>`).join(", ")}.</p>`}<p>Allow it only if you use ${escape(delivery.worker)} for ${escape(delivery.name)}.</p>${traced}<form method="post" action="${escape(action.href)}"><p class="actions"><button class="button" type="submit">Allow ${escape(delivery.worker)}</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );
};

export const homePage = (
  base: string,
  suites: readonly SuiteView[],
  localOnly: boolean,
  allowBase = base
): PageResponse => {
  const intro =
    suites.length === 0
      ? `<p class="muted">Nothing is set up to connect yet. A service shows here once something on this server offers one.</p>`
      : `<p class="muted">Connect signs you in at the service and brings you straight back. No password or key is typed here, only a name to tell your accounts apart.</p>`;
  const note = localOnly
    ? `<p class="note">These links only open in a browser on the engine's own machine. To connect from another device, set connect's <code>public_url</code> setting to an address your browser can reach.</p>`
    : "";
  return page(
    200,
    "Accounts",
    `<h1>Accounts</h1>${intro}${note}${suites.map((suite) => suiteSection(base, suite, allowBase)).join("")}`
  );
};

/** What the connected page says of keeping the sign-in going, by how it is kept: a key, nothing. */
const renewal = (isKey: boolean, renews: boolean) => {
  if (isKey) {
    return "";
  }
  return renews
    ? "It renews by itself. "
    : "When it stops working, sign in again here. ";
};

/** What the connected page is titled: a key nobody could check is saved, not known to work. */
const connectedTitle = (serviceName: string, account: Account) =>
  account.key_unchecked === true
    ? `The ${serviceName} key is saved, not checked`
    : `${serviceName} is connected`;

export const connectedPage = (
  base: string,
  serviceName: string,
  account: Account,
  /** Services that were asked for but not granted. */
  withheld: readonly string[] = [],
  /** Whether connect renews the sign-in: false for one by code, which the person makes again. */
  renews = true,
  /** Whether the account is a key linked here, which nothing renews. */
  isKey = false
): PageResponse =>
  page(
    200,
    connectedTitle(serviceName, account),
    `<h1>${escape(connectedTitle(serviceName, account))}</h1><p>${isKey ? "Linked" : "Signed in"}${account.identity_unknown === true ? "" : ` as ${escape(account.identity.name)}`} and saved as <code>${escape(account.account)}</code>.${account.default ? ` It is the default ${escape(serviceName)} account.` : ` Say "${escape(account.account)}" when you mean this account.`}</p>${withheld.length === 0 ? "" : `<p class="note">${escape(withheld.join(" and "))} ${withheld.length === 1 ? "was" : "were"} not turned on: the access ${withheld.length === 1 ? "it needs" : "they need"} was not given. Turn ${withheld.length === 1 ? "it" : "them"} on from the accounts page when you want.</p>`}<p class="muted">${renewal(isKey, renews)}You can close this tab.</p><p><a class="button" href="${escape(base)}/connect">All accounts</a></p>`
  );

/**
 * Before a sign-in goes to an address a link named rather than this page's own form: where it
 * goes, and a button the person presses if that is where they meant to sign in.
 */
export const confirmPage = (
  base: string,
  serviceName: string,
  address: string,
  params: Readonly<Record<string, string>>
): PageResponse =>
  page(
    200,
    `Sign in to ${serviceName}?`,
    `<h1>Sign in to ${escape(serviceName)} at ${escape(address)}?</h1><p>The link you followed sends you to <code>${escape(address)}</code> to sign in. Continue only if that is your ${escape(serviceName)}.</p><form method="post" action="${escape(base)}/connect/start">${carried(params)}<p class="actions"><button class="button" type="submit">Continue to ${escape(address)}</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );

/**
 * A sign-in connect's page began in the console, shown before it goes to the service: the
 * attempt's id is all the form carries, and, when a key connect did not write is kept where this
 * account's copy goes, the question whose box alone says replace.
 */
export const attemptPage = (
  base: string,
  serviceName: string,
  address: string,
  attempt: string,
  askReplace: boolean
): PageResponse =>
  page(
    200,
    `Sign in to ${serviceName}?`,
    `<h1>Sign in to ${escape(serviceName)} at ${escape(address)}?</h1><p>This goes to <code>${escape(address)}</code> to sign in. Continue only if that is your ${escape(serviceName)}.</p><form method="post" action="${escape(base)}/connect/start"><input type="hidden" name="attempt" value="${escape(attempt)}"><input type="hidden" name="go" value="1">${askReplace ? REPLACE_FIELD : ""}<p class="actions"><button class="button" type="submit">Continue to ${escape(address)}</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );

/**
 * The question a sign-in whose declared copy would replace a key kept elsewhere asks on this
 * page: only the person ticking it, on this page's own form, says replace.
 */
const REPLACE_FIELD =
  '<label class="check"><input type="checkbox" name="replace" value="1"> A key for this is already kept on this server. Replace it?</label>';

/** A link's own fields for a form on these pages, without services to turn on and without a
 * replace: only the page's own form ticks those. */
const carried = (params: Readonly<Record<string, string>>) =>
  Object.entries(params)
    .filter(([name]) => !name.startsWith("on.") && name !== "replace")
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`
    )
    .join("");

/**
 * Before connecting a web account a link asked for: what will happen, and a button. Only this
 * page's own button makes the account, so a link never leaves one behind.
 */
export const connectWebPage = (
  base: string,
  serviceName: string,
  account: string,
  params: Readonly<Record<string, string>>
): PageResponse =>
  page(
    200,
    `Connect ${serviceName}?`,
    `<h1>Connect ${escape(serviceName)}?</h1><p>This connects <code>${escape(account)}</code>: a private tab waits in iii's Browser app until you sign in there.</p><form method="post" action="${escape(base)}/connect/start">${carried(params)}<p class="actions"><button class="button" type="submit">Connect</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );

/**
 * Before a link signs a connected web account in again: doing so replaces its session, so only
 * this page's own button goes on.
 */
export const againPage = (
  base: string,
  serviceName: string,
  account: string,
  params: Readonly<Record<string, string>>
): PageResponse =>
  page(
    200,
    `Sign in to ${serviceName} again?`,
    `<h1>Sign in to ${escape(serviceName)} again?</h1><p><code>${escape(account)}</code> is connected. Signing in again replaces its session: a private tab waits in iii's Browser app until you finish there.</p><form method="post" action="${escape(base)}/connect/start">${carried({ ...params, again: "1" })}<p class="actions"><button class="button" type="submit">Sign in again</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );

/** Show the API and its media origins separately without changing the value the form confirms. */
const movedAddress = (address: string): string => {
  const [api, ...media] = address.split(" ");
  return media.length > 0 &&
    media.every((origin) => origin.startsWith("https://"))
    ? `${api} (media at ${media.join(", ")})`
    : address;
};

/**
 * Before signing an account in again at services that moved since it was connected: every move,
 * from where to where, and a button the person presses if those are still their services.
 */
export const movedPage = (
  base: string,
  moves: readonly {
    readonly name: string;
    readonly from: string;
    readonly to: string;
  }[],
  confirmation: string,
  params: Readonly<Record<string, string>>,
  /** Services this page's own form asked to turn on, carried on: never a link's. */
  turnOn: readonly string[] = []
): PageResponse => {
  const [first] = moves;
  const title =
    moves.length === 1 && first !== undefined
      ? `${first.name} moved to ${movedAddress(first.to)}`
      : "Services moved";
  const listed = moves
    .map(
      (move) =>
        `<li>${escape(move.name)}: from <code>${escape(movedAddress(move.from))}</code> to <code>${escape(movedAddress(move.to))}</code></li>`
    )
    .join("");
  return page(
    200,
    title,
    `<h1>${escape(title)}</h1><p>The worker that serves this account now sends its sign-in somewhere other than where it was connected:</p><ul>${listed}</ul><p>Continue only if every new address is yours; your sign-in goes there.</p><form method="post" action="${escape(base)}/connect/start">${carried({ ...params, confirm: confirmation })}${turnOn
      .map((id) => `<input type="hidden" name="on.${escape(id)}" value="1">`)
      .join(
        ""
      )}<p class="actions"><button class="button" type="submit">Continue</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );
};

/** A plain page that says something finished. */
export const donePage = (
  base: string,
  title: string,
  said: string
): PageResponse =>
  page(
    200,
    title,
    `<h1>${escape(title)}</h1><p>${escape(said)}</p><p class="actions"><a class="button" href="${escape(base)}/connect">All accounts</a></p>`
  );

export const failedPage = (
  base: string,
  status: number,
  reason: string,
  again?: { readonly label: string; readonly href: string }
): PageResponse =>
  page(
    status,
    "Not connected",
    `<h1>Not connected</h1><p>${escape(reason)}</p><p class="muted">Nothing was changed.</p><p class="actions">${again === undefined ? "" : `<a class="button" href="${escape(again.href)}">${escape(again.label)}</a>`}<a class="button" href="${escape(base)}/connect">All accounts</a></p>`
  );
