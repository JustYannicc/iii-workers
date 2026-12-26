// The pages a person clicks through, in iii's own look: the console's light and dark values, one
// card, one main button. Plain HTML; only the page that closes its own tab runs a script, and the
// agent key page (agent-key-view.ts).
import { createHash } from "node:crypto";

import type { Account } from "./contracts.ts";

/** What a page function returns to iii's http worker. */
export interface PageResponse {
  readonly status_code: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

// iii's console's own values (its index.css), light and dark, and shadcn's card and button.
const STYLE = `
:root{color-scheme:light dark;--background:oklch(.99 0 0);--foreground:oklch(0 0 0);--card:oklch(1 0 0);--primary:oklch(0 0 0);--primary-foreground:oklch(1 0 0);--muted:oklch(.97 0 0);--muted-foreground:oklch(.44 0 0);--border:oklch(.92 0 0);--input:oklch(.87 0 0);--ring:oklch(0 0 0);--radius:.9rem}
@media (prefers-color-scheme:dark){:root{--background:oklch(0 0 0);--foreground:oklch(1 0 0);--card:oklch(.14 0 0);--primary:oklch(1 0 0);--primary-foreground:oklch(0 0 0);--muted:oklch(.23 0 0);--muted-foreground:oklch(.72 0 0);--border:oklch(.26 0 0);--input:oklch(.36 0 0);--ring:oklch(.72 0 0)}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:1rem;background:var(--background);color:var(--foreground);font:.875rem/1.5 Inter,ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:28rem;background:var(--card);border:1px solid var(--border);border-radius:calc(var(--radius) + 4px);padding:1.25rem;overflow-wrap:anywhere}
h1{font-size:1rem;line-height:1.375;margin:0 0 .375rem;font-weight:500;text-wrap:balance}
p{margin:0 0 .75rem;text-wrap:pretty}
main>:last-child{margin-bottom:0}
.muted,details{color:var(--muted-foreground)}
details{margin:0 0 .75rem}
ul{list-style:none;margin:0 0 .75rem;padding:0;border-top:1px solid var(--border)}
li{padding:.625rem 0;border-bottom:1px solid var(--border)}
.note{background:var(--muted);border-radius:calc(var(--radius) - 4px);padding:.625rem .75rem}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;margin:1rem 0 .75rem}
form{margin:0 0 .75rem}
label:not(.check){display:grid;gap:.375rem;margin:0 0 .75rem;font-weight:500}
input:not([type=checkbox],[type=radio],[type=hidden]),textarea{width:100%;min-height:2.25rem;padding:.375rem .75rem;border:1px solid var(--input);border-radius:var(--radius);background:transparent;color:inherit;font-family:inherit;font-size:.875rem;line-height:1.5}
@media (pointer:coarse){input:not([type=checkbox],[type=radio],[type=hidden]),textarea{font-size:1rem}}
label.check{display:flex;align-items:center;gap:.5rem;min-height:2.75rem}
label.check input{width:1rem;height:1rem;flex:none;accent-color:var(--primary)}
.button{display:inline-flex;align-items:center;justify-content:center;min-height:2.25rem;padding:.375rem .875rem;border:1px solid transparent;border-radius:var(--radius);background:var(--primary);color:var(--primary-foreground);font-family:inherit;font-size:.875rem;font-weight:500;line-height:1.25;text-decoration:none;cursor:pointer}
.button:hover{background:color-mix(in oklab,var(--primary) 80%,transparent)}
.button:active{translate:0 1px}
@media (pointer:coarse){.button{min-height:2.75rem}}
a{color:inherit;text-underline-offset:4px}
a:focus-visible,.button:focus-visible,input:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid color-mix(in oklab,var(--ring) 50%,transparent);outline-offset:2px}
code{font:.8125rem "Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace}
.code code{font-size:1.75rem;letter-spacing:.15em}
.later{animation:later 0s 1.5s both}
@keyframes later{from{visibility:hidden}to{visibility:visible}}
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
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`,
  headers: { ...extra, ...HEADERS },
  status_code: status,
});

export const redirect = (location: string): PageResponse => ({
  body: "",
  headers: {
    "cache-control": "no-store",
    location,
    // Where the browser was, a provider's answer among it, is told to nobody.
    "referrer-policy": "no-referrer",
  },
  status_code: 302,
});

/** What a page that finished says to do next, while connect knows no console to link to. */
const NEXT =
  "<span>You can close this tab and go back to the Connections page in iii's console.</span>";

/**
 * A page that finished, with a link to Connections in place of the directions: the page's one
 * button, or beside it when the page has a button of its own (Try again).
 */
export const withConsole = (
  response: PageResponse,
  connections: string | undefined
): PageResponse => {
  if (connections === undefined || !response.body.includes(NEXT)) {
    return response;
  }
  const link = (style: string) =>
    `<a${style} href="${escape(connections)}">Back to Connections</a>`;
  const body = response.body.replace(NEXT, "");
  const row = '<p class="actions">';
  const [before, own] = body.split(row);
  // Beside the page's own button (Try again) the way back is a plain link.
  return {
    ...response,
    body:
      before === undefined || own === undefined
        ? body.replace(
            "</main>",
            () => `${row}${link(' class="button"')}</p></main>`
          )
        : `${before}${row}${own.replace("</p>", () => `${link("")}</p>`)}`,
  };
};

const CLOSE = "window.close()";
const CLOSE_HASH = createHash("sha256").update(CLOSE).digest("base64");

/**
 * The end of a sign-in whose page is still open in another tab: this tab closes itself, which
 * leaves the person on that page. A browser that does not let it close goes to Connections a
 * second later, and the link is there for one that does neither.
 */
export const closingPage = (connections: string): PageResponse => {
  const shown = page(
    200,
    "Back to Connections",
    `<div class="later"><h1>Back to Connections</h1><p class="actions"><a class="button" href="${escape(connections)}">Back to Connections</a></p></div><script>${CLOSE}</script>`,
    { refresh: `1; url=${connections}` }
  );
  return {
    ...shown,
    headers: {
      ...shown.headers,
      "content-security-policy": `${HEADERS["content-security-policy"]}; script-src 'sha256-${CLOSE_HASH}'`,
    },
  };
};

/** Beside a form's button: leaving without pressing it changes nothing. */
const NOT_MEANT = '<p class="muted">To cancel, close this tab.</p>';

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

/** What the page after a sign-in or a key is titled: connected only once the service answered it. */
const connectedTitle = (
  serviceName: string,
  { proof }: Account,
  isKey: boolean
) =>
  proof === "proved"
    ? `${serviceName} is connected`
    : `The ${serviceName} ${isKey ? "key" : "sign-in"} is saved`;

/** What follows where it was only saved. */
const nextCheck = ({ proof }: Account) =>
  proof === "checking" ? "<p>Connections is checking that it works.</p>" : "";

export const connectedPage = (
  serviceName: string,
  /** With a title only where a call may use it (asCalled): the page tells the person to say it. */
  account: Account,
  /** Services that were asked for but not granted. */
  withheld: readonly string[] = [],
  /** Whether connect renews the sign-in: false for one by code, which the person makes again. */
  renews = true,
  /** Whether the account is a key linked here, which nothing renews. */
  isKey = false
): PageResponse => {
  const called = escape(account.title ?? account.account);
  return page(
    200,
    connectedTitle(serviceName, account, isKey),
    `<h1>${escape(connectedTitle(serviceName, account, isKey))}</h1>${nextCheck(account)}<p>${isKey ? "Linked" : "Signed in"}${account.identity_unknown === true ? "" : ` as ${escape(account.identity.name)}`} and saved as <code>${called}</code>.${account.default ? ` It is the default ${escape(serviceName)} account.` : ` Say "${called}" when you mean this account.`}</p>${withheld.length === 0 ? "" : `<p class="note">${escape(withheld.join(" and "))} ${withheld.length === 1 ? "was" : "were"} not turned on: the access ${withheld.length === 1 ? "it needs" : "they need"} was not given. Turn ${withheld.length === 1 ? "it" : "them"} on from the Connections page in iii's console when you want.</p>`}<p class="muted">${renewal(isKey, renews)}${NEXT}</p>`
  );
};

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

/**
 * The end of a sign-in in iii's browser, whose tab connect closes at once: nothing is shown
 * unless the browser leaves it open.
 */
export const finishedHerePage = (): PageResponse =>
  page(
    200,
    "Back to Connections",
    '<div class="later"><h1>Back to Connections</h1><p>You can close this tab.</p></div>'
  );

/** How long the page between two sign-ins of one press stays, for its one line to be read. */
const STEP_SECONDS = 5;

/** Between two sign-ins of one press: what the provider asks for next, and why it asks again. */
export const stepPage = (
  connected: string,
  next: {
    readonly name: string;
    readonly because: string;
    readonly url: string;
  }
): PageResponse =>
  page(
    200,
    `Next: ${next.name}`,
    `<h1>${escape(connected)} is connected</h1><p><strong>Next: ${escape(next.name)}.</strong> ${escape(next.because)}</p><p class="actions"><a class="button" href="${escape(next.url)}">Continue</a></p><p class="muted">This goes on by itself in a few seconds.</p>`,
    { refresh: `${STEP_SECONDS}; url=${next.url}` }
  );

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

/**
 * An answer connect cannot use yet: the page asks again by itself. One that waits long says so, with
 * Connections one press away.
 */
export const finishingPage = (
  { long, text }: { readonly long: boolean; readonly text: string },
  connections: string | undefined
): PageResponse =>
  page(
    200,
    "Finishing the sign-in",
    `<h1>Finishing the sign-in</h1><p>${escape(text)}</p>${long && connections !== undefined ? `<p class="actions"><a class="button" href="${escape(connections)}">Try again</a></p>` : ""}`,
    { "cache-control": "no-store", refresh: long ? "5" : "2" }
  );

/** A sign-in that ran out: started again from Connections, one press away when a console is listed. */
export const expiredPage = (
  reason: string,
  connections: string | undefined
): PageResponse => {
  if (connections === undefined) {
    return failedPage(400, reason);
  }
  const failed = failedPage(400, reason, {
    href: connections,
    label: "Try again",
  });
  return { ...failed, body: failed.body.replace(NEXT, "") };
};
