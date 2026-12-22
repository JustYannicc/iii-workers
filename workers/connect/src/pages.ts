// The pages a person clicks through: plain HTML. Only the agent key page has a script
// (agent-key-view.ts). Shapes are ordered dither: every cell comes from one Bayer matrix compared
// with a density, so density carries form and state.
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

const STYLE = `
:root{color-scheme:dark;--ink:#e8e6e1;--muted:#9a978f;--ground:#0c0c0d;--line:#2a2a2c;--edge:#77757a;--accent:${ACCENT}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.field{display:block;width:100%;height:96px;overflow:hidden;border-bottom:1px solid var(--line)}
.field svg{display:block;height:96px;width:auto}
main{max-width:44rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}
h1{font-size:1.75rem;line-height:1.2;margin:0 0 .5rem;font-weight:600;text-wrap:balance}
p{margin:0 0 1rem;max-width:68ch}
.muted{color:var(--muted)}
ul{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
li{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;padding:.875rem 0;border-bottom:1px solid var(--line)}
.note{border:1px solid var(--edge);padding:.75rem 1rem;margin:1.25rem 0 0}
.actions{display:flex;flex-wrap:wrap;gap:.75rem}
form{display:flex;flex-wrap:wrap;align-items:end;gap:.75rem;margin-top:1.25rem}
label{display:grid;gap:.375rem;font-size:.9375rem;color:var(--muted);flex:1 1 12rem}
label.check{display:flex;align-items:center;gap:.5rem;flex:none;color:var(--ink);min-height:44px}
label.check input{width:1.25rem;min-height:0;height:1.25rem;accent-color:var(--accent)}
input{font:1rem/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--ink);background:transparent;border:1px solid var(--edge);padding:.6875rem .75rem;min-height:44px;width:100%}
input:focus-visible,.button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.button{display:inline-flex;align-items:center;min-height:44px;padding:0 1.125rem 0 3.75rem;border:1px solid var(--accent);color:var(--ink);background:${edge(ACCENT, 0.9)} left center/48px 48px no-repeat;font:600 1rem/1 system-ui,-apple-system,"Segoe UI",sans-serif;text-decoration:none;cursor:pointer}
.button:hover{background-image:${edge(ACCENT, 1.5)}}
.button:active{background-image:${edge(ACCENT, 4)}}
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

// Connect does not know where iii's console is, so its pages say where to go next in words, with
// no link: there is no page of connect's own that lists accounts.
/** What a page that finished says to do next. */
const NEXT =
  "You can close this tab and go back to the Connections page in iii's console.";

/** Beside a form's button: leaving without pressing it changes nothing. */
const NOT_MEANT = '<p class="muted">To cancel, close this tab.</p>';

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
    `<h1>Let ${escape(delivery.worker)} use your ${escape(delivery.name)} sign-in?</h1><p>${escape(delivery.worker)} wants to use your ${escape(delivery.name)} sign-in for the account ${escape(delivery.account)} (${escape(delivery.identity)}), and act as that account at ${escape(delivery.name)}. Connect keeps it current, and takes it back if any of this changes.</p>${secret === undefined ? "" : `<p>${read}</p>`}${delivery.scopes.length === 0 ? "" : `<p>What it may do there: ${delivery.scopes.map((scope) => `<code>${escape(scope)}</code>`).join(", ")}.</p>`}<p>Allow it only if you use ${escape(delivery.worker)} for ${escape(delivery.name)}.</p>${traced}<form method="post" action="${escape(action.href)}"><p class="actions"><button class="button" type="submit">Allow ${escape(delivery.worker)}</button></p></form>${NOT_MEANT}`
  );
};

/** What the connected page says of keeping the sign-in going, by how it is kept: a key, nothing. */
const renewal = (isKey: boolean, renews: boolean) => {
  if (isKey) {
    return "";
  }
  return renews
    ? "It renews by itself. "
    : "When it stops working, sign in again from Connections. ";
};

/** What the connected page is titled: a key nobody could check is saved, not known to work. */
const connectedTitle = (serviceName: string, account: Account) =>
  account.key_unchecked === true
    ? `The ${serviceName} key is saved, not checked`
    : `${serviceName} is connected`;

export const connectedPage = (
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
    `<h1>${escape(connectedTitle(serviceName, account))}</h1><p>${isKey ? "Linked" : "Signed in"}${account.identity_unknown === true ? "" : ` as ${escape(account.identity.name)}`} and saved as <code>${escape(account.account)}</code>.${account.default ? ` It is the default ${escape(serviceName)} account.` : ` Say "${escape(account.account)}" when you mean this account.`}</p>${withheld.length === 0 ? "" : `<p class="note">${escape(withheld.join(" and "))} ${withheld.length === 1 ? "was" : "were"} not turned on: the access ${withheld.length === 1 ? "it needs" : "they need"} was not given. Turn ${withheld.length === 1 ? "it" : "them"} on from the Connections page in iii's console when you want.</p>`}<p class="muted">${renewal(isKey, renews)}${NEXT}</p>`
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
    `<h1>Sign in to ${escape(serviceName)} at ${escape(address)}?</h1><p>The link you followed sends you to <code>${escape(address)}</code> to sign in. Continue only if that is your ${escape(serviceName)}.</p><form method="post" action="${escape(base)}/connect/start">${carried(params)}<p class="actions"><button class="button" type="submit">Continue to ${escape(address)}</button></p></form>${NOT_MEANT}`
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
    `<h1>Sign in to ${escape(serviceName)} at ${escape(address)}?</h1><p>This goes to <code>${escape(address)}</code> to sign in. Continue only if that is your ${escape(serviceName)}.</p><form method="post" action="${escape(base)}/connect/start"><input type="hidden" name="attempt" value="${escape(attempt)}"><input type="hidden" name="go" value="1">${askReplace ? REPLACE_FIELD : ""}<p class="actions"><button class="button" type="submit">Continue to ${escape(address)}</button></p></form>${NOT_MEANT}`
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
    `<h1>Connect ${escape(serviceName)}?</h1><p>This connects <code>${escape(account)}</code>: a private tab waits in iii's Browser app until you sign in there.</p><form method="post" action="${escape(base)}/connect/start">${carried(params)}<p class="actions"><button class="button" type="submit">Connect</button></p></form>${NOT_MEANT}`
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
    `<h1>Sign in to ${escape(serviceName)} again?</h1><p><code>${escape(account)}</code> is connected. Signing in again replaces its session: a private tab waits in iii's Browser app until you finish there.</p><form method="post" action="${escape(base)}/connect/start">${carried({ ...params, again: "1" })}<p class="actions"><button class="button" type="submit">Sign in again</button></p></form>${NOT_MEANT}`
  );

/** Show the API and its media origins separately without changing the value the form confirms. */
export const movedAddress = (address: string): string => {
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
      )}<p class="actions"><button class="button" type="submit">Continue</button></p></form>${NOT_MEANT}`
  );
};

/** A plain page that says something finished. */
export const donePage = (title: string, said: string): PageResponse =>
  page(
    200,
    title,
    `<h1>${escape(title)}</h1><p>${escape(said)}</p><p class="muted">${NEXT}</p>`
  );

export const failedPage = (
  status: number,
  reason: string,
  again?: { readonly label: string; readonly href: string }
): PageResponse =>
  page(
    status,
    "Not connected",
    `<h1>Not connected</h1><p>${escape(reason)}</p><p class="muted">Nothing was changed. ${NEXT}</p>${again === undefined ? "" : `<p class="actions"><a class="button" href="${escape(again.href)}">${escape(again.label)}</a></p>`}`
  );
