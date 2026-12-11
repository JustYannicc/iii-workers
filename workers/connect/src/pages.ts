// The pages a person clicks through: plain HTML, no scripts. Shapes are ordered dither: every
// cell comes from one Bayer matrix compared with a density, so density carries form and state.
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

const escape = (text: string): string =>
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
`;

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'",
  "content-type": "text/html; charset=utf-8",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const page = (status: number, title: string, body: string): PageResponse => ({
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><div class="field" aria-hidden="true">${field}</div><main>${body}</main></body></html>`,
  headers: HEADERS,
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
    /** Left unticked: asked for only when the person ticks it. */
    readonly optIn?: boolean;
  }[];
  /** sign_in: a button to the service. key: a field for the key's name. */
  readonly takes: "sign_in" | "key";
  /** Nobody can sign in until whoever runs the engine sets up an OAuth app. */
  readonly needsSetUp: boolean;
  /** For a key sent as basic auth: the page asks for the user it goes with. */
  /** What the user that goes with a key is called on the form, when there is one. */
  readonly keyUser?: string;
  /** For a service whose address is each account's own: what to ask for. */
  readonly site?: { readonly name: string; readonly example: string };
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

const accountRow = (base: string, suite: SuiteView) => (account: Account) => {
  const needs = account.status === "needs_sign_in";
  const names = suite.services
    .filter((service) => account.services.includes(service.id))
    .map((service) => service.name);
  const shown = suite.services.length > 1 ? ` · ${names.join(", ")}` : "";
  const state = needs
    ? `Needs you. ${account.reason ?? "The saved sign-in stopped working."}`
    : `Connected · ${account.identity.name}${account.default ? " · default" : ""}${shown}`;
  const again =
    needs && suite.takes === "sign_in"
      ? `<a class="button again" href="${escape(account.sign_in_url)}">Sign in again</a>`
      : "";
  // A service of the suite this account does not have yet is one click away.
  const more =
    needs || suite.takes === "key"
      ? ""
      : suite.services
          .filter((service) => !account.services.includes(service.id))
          .map((service) => {
            const url = new URL(`${base}/connect/start`);
            url.searchParams.set("service", service.id);
            url.searchParams.set("account", account.account);
            return `<a class="button" href="${escape(url.href)}">Turn on ${escape(service.name)}</a>`;
          })
          .join("");
  const mark = needs ? lamp(ALERT, 0.5) : lamp(ACCENT, 1);
  return `<li class="${needs ? "needs" : "ok"}"><span class="lamp" aria-hidden="true">${mark}</span><span class="who"><span class="name">${escape(account.account)}</span><span class="state">${escape(state)}</span></span>${again}${more}</li>`;
};

const nameField = (suite: SuiteView, more: boolean) => {
  const id = `name-${escape(suite.id)}`;
  const suggestion = freeName(suite.accounts.map((account) => account.account));
  const site =
    suite.site === undefined
      ? ""
      : `<label for="site-${escape(suite.id)}">${escape(suite.site.name)}, such as ${escape(suite.site.example)}<input id="site-${escape(suite.id)}" name="site" required maxlength="253" autocomplete="off" autocapitalize="none" spellcheck="false"></label>`;
  return `<label for="${id}">${more ? "A name for the next account, such as work" : "A name for this account"}<input id="${id}" name="account" value="${escape(suggestion)}" required maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false"></label>${site}`;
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
  return `<form method="get" action="${escape(base)}/connect/start"><input type="hidden" name="service" value="${escape(first.id)}">${choices}${nameField(suite, more)}<button class="button" type="submit">Connect ${more ? "another " : ""}${escape(suite.name)}</button></form>`;
};

// The key itself is never typed here: only the name it is kept under in the secret store.
const keyForm = (base: string, suite: SuiteView, more: boolean) => {
  const [first] = suite.services;
  if (first === undefined) {
    return "";
  }
  const id = `secret-${escape(suite.id)}`;
  return `<form method="get" action="${escape(base)}/connect/link"><input type="hidden" name="service" value="${escape(first.id)}">${nameField(suite, more)}${suite.keyUser === undefined ? "" : `<label for="user-${escape(suite.id)}">${escape(suite.keyUser)}<input id="user-${escape(suite.id)}" name="user" required maxlength="254" autocomplete="off" autocapitalize="none" spellcheck="false"></label>`}<label for="${id}">Where the key is kept, such as secret://${escape(suite.id.toUpperCase().replaceAll("-", "_"))}_KEY<input id="${id}" name="secret" required pattern="secret://.+" autocomplete="off" autocapitalize="none" spellcheck="false"></label><button class="button" type="submit">Link ${more ? "another " : ""}${escape(suite.name)} key</button></form>`;
};

const suiteSection = (base: string, suite: SuiteView): string => {
  const rows = suite.accounts.map(accountRow(base, suite));
  const more = suite.accounts.length > 0;
  let action = signInForm(base, suite, more);
  if (suite.needsSetUp) {
    action = `<p class="note">Nobody can sign in to ${escape(suite.name)} here yet. Whoever runs this engine sets up its app once, and then everyone connects with one click.</p>`;
  } else if (suite.takes === "key") {
    action = keyForm(base, suite, more);
  }
  return `<section id="${escape(suite.id)}"><h2>${escape(suite.name)}</h2>${rows.length === 0 ? "" : `<ul>${rows.join("")}</ul>`}${action}</section>`;
};

export const homePage = (
  base: string,
  suites: readonly SuiteView[],
  localOnly: boolean
): PageResponse => {
  const intro =
    suites.length === 0
      ? `<p class="muted">Nothing is set up to connect yet. Ask whoever runs this to add a service.</p>`
      : `<p class="muted">Connect signs you in at the service and brings you straight back. No password or key is typed here, only a name to tell your accounts apart.</p>`;
  const note = localOnly
    ? `<p class="note">These links only open in a browser on the engine's own machine. To connect from another device, whoever runs this sets the <code>public_url</code> setting to an address your browser can reach.</p>`
    : "";
  return page(
    200,
    "Accounts",
    `<h1>Accounts</h1>${intro}${note}${suites.map((suite) => suiteSection(base, suite)).join("")}`
  );
};

export const connectedPage = (
  base: string,
  serviceName: string,
  account: Account,
  /** Services that were asked for but not granted. */
  withheld: readonly string[] = []
): PageResponse =>
  page(
    200,
    `${serviceName} is connected`,
    `<h1>${escape(serviceName)} is connected</h1><p>${account.secret === undefined ? "Signed in" : "Linked"} as ${escape(account.identity.name)} and saved as <code>${escape(account.account)}</code>.${account.default ? ` It is the default ${escape(serviceName)} account.` : ` Say "${escape(account.account)}" when you mean this account.`}</p>${withheld.length === 0 ? "" : `<p class="note">${escape(withheld.join(" and "))} ${withheld.length === 1 ? "was" : "were"} not turned on: the access ${withheld.length === 1 ? "it needs" : "they need"} was not given. Turn ${withheld.length === 1 ? "it" : "them"} on from the accounts page when you want.</p>`}<p class="muted">${account.secret === undefined ? "It renews by itself. " : ""}You can close this tab.</p><p><a class="button" href="${escape(base)}/connect">All accounts</a></p>`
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
    `<h1>Sign in to ${escape(serviceName)} at ${escape(address)}?</h1><p>The link you followed sends you to <code>${escape(address)}</code> to sign in. Continue only if that is your ${escape(serviceName)}.</p><form method="get" action="${escape(base)}/connect/start">${carried(params)}<p class="actions"><button class="button" type="submit">Continue to ${escape(address)}</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );

/** A link's own fields for a form on these pages, without services to turn on: only the page's
 * own form ticks those. */
const carried = (params: Readonly<Record<string, string>>) =>
  Object.entries(params)
    .filter(([name]) => !name.startsWith("on."))
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`
    )
    .join("");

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
      ? `${first.name} moved to ${first.to}`
      : "Services moved";
  const listed = moves
    .map(
      (move) =>
        `<li>${escape(move.name)}: from <code>${escape(move.from)}</code> to <code>${escape(move.to)}</code></li>`
    )
    .join("");
  return page(
    200,
    title,
    `<h1>${escape(title)}</h1><p>The worker that serves this account now sends its sign-in somewhere other than where it was connected:</p><ul>${listed}</ul><p>Continue only if every new address is yours; your sign-in goes there.</p><form method="get" action="${escape(base)}/connect/start">${carried({ ...params, confirm: confirmation })}${turnOn
      .map((id) => `<input type="hidden" name="on.${escape(id)}" value="1">`)
      .join(
        ""
      )}<p class="actions"><button class="button" type="submit">Continue</button><a class="button again" href="${escape(base)}/connect">Cancel</a></p></form>`
  );
};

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
