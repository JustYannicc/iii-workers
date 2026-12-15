// Audible's website, for what its app API does not offer: the credit balance and returns. The
// worker never holds the session: web-sessions acts on the pages and Connect keeps the session, so
// each store's site here has a `web_session` service of the same id in Connect, which a person
// signs an account into once, on Connect's page.
//
// The paths and selectors follow Audible's help pages (Account details: Credits summary, Purchase
// history, "Return this title") and have not been checked against a signed-in page. When a page
// does not look like this, web-sessions fails with PageChanged at the step that did not find it,
// before the step that commits a return; a failure after it is MaybeDone. Fix the selectors here.
import { defineService } from "connect/service";
import { Effect, Layer, Schedule } from "effect";
import { call } from "iii-effect";
import { CONTRACT, register } from "web-sessions/contracts";
import { defineSite, NotAllowed, UnknownSite } from "web-sessions/site";
import type { Site, Step } from "web-sessions/site";

import { REASONS } from "./contracts.ts";
import type { Reason } from "./contracts.ts";
import { MARKETPLACES, service as app, STORES } from "./service.ts";
import type { Marketplace } from "./service.ts";

/**
 * Each store's website, beside its API (`api.audible.<tld>` is `www.audible.<tld>`), and the
 * Amazon site its sign-in and session cookies live on (`www.amazon.<tld>`).
 */
const WEBSITES: Readonly<Record<string, readonly [string, string]>> =
  Object.fromEntries(
    Object.entries(STORES).map(([api, store]) => {
      const tld = api.slice("api.audible".length);
      return [
        store,
        [`https://www.audible${tld}`, `https://www.amazon${tld}`],
      ] as const;
    })
  );

const CREDITS_PAGE = "/account/credits";
const PURCHASES_PAGE = "/account/purchase-history";

/** Where each value is on Audible's pages. */
const ON_PAGE = {
  balance: ".credits-balance",
  confirm: "#confirm-return",
  confirmed: ".return-confirmation",
  /** On the return form: what comes back, as a number and its unit (Credit, EUR). */
  refundAmount: ".return-refund .amount",
  refundCurrency: ".return-refund .currency",
  reason: "#return-reason",
  /** One purchase's row in the purchase history, by its ASIN (checked to be ten letters and digits). */
  row: (asin: string) => `.purchase-history-row[data-asin="${asin}"]`,
  /** In a row: what was paid, the title, the button that starts a return. */
  paid: ".purchase-price",
  returnButton: ".return-title",
  title: ".purchase-title",
  signedIn: "a[href*='signout'], a[href*='sign-out']",
};

/**
 * The site: `audible`, the worker's own name, which web-sessions lets it own with no pin. Connect
 * keeps its web accounts under a `web_session` service of the same id; the app API is the
 * service `audible-app`. A worker owns one site so, which is one store's website.
 */
const SITE = "audible";

/**
 * The store served on the web, from the worker's environment: `AUDIBLE_WEB_STORE`, such as `de`,
 * `us` when unset. The machine's choice, never a caller's.
 */
const webStore = (): Marketplace => {
  const named = (process.env.AUDIBLE_WEB_STORE ?? "us").trim();
  return MARKETPLACES.find((marketplace) => marketplace === named) ?? "us";
};

/**
 * The marketplace whose website the worker serves: AUDIBLE_WEB_STORE, `us` unless set. A stand-in
 * site serves every marketplace, and answers as `us` when none is named.
 */
export const servedOnTheWeb = (): Marketplace => webStore();

/**
 * The stand-in's sign-in form (`live/website.ts`), so a proof signs in from the vault. Real
 * stores have none here: a person signs them in on Connect's page.
 */
const STAND_IN_SIGN_IN = {
  password: "#password",
  path: "/signin",
  submit: "#sign-in",
  username: "#email",
} as const;

/** One store's website as web-sessions is told it; the stand-in alone has a sign-in form here. */
const describe = (
  id: string,
  origins: readonly string[],
  store: string,
  signIn?: typeof STAND_IN_SIGN_IN
) => {
  const site: Site = {
    endpoints: [],
    id,
    name: `Audible (${store})`,
    origins: [...origins],
    pages: ["/", CREDITS_PAGE, PURCHASES_PAGE, "/account/overview"],
    signed_in: { css: ON_PAGE.signedIn, path: "/account/overview" },
    trouble: {
      captcha: ["#auth-captcha-image", "#captchacharacters"],
      second_factor: ["#auth-mfa-otpcode"],
    },
  };
  return defineSite(signIn === undefined ? site : { ...site, sign_in: signIn });
};

type Website = ReturnType<typeof describe>;

/**
 * The sites, by store, from the environment as it is when they are first needed. A proof against
 * a stand-in of Audible's website on this machine sets AUDIBLE_WEB_URL (such as
 * http://127.0.0.1:4711): the site serves every store. web-sessions takes it only
 * with its WEB_SESSIONS_ALLOW_LOOPBACK.
 */
let known: ReadonlyMap<string, Website> | undefined;
const sites = (): ReadonlyMap<string, Website> => {
  if (known !== undefined) {
    return known;
  }
  const standIn = process.env.AUDIBLE_WEB_URL;
  known =
    standIn === undefined
      ? new Map([
          [webStore(), describe(SITE, WEBSITES[webStore()] ?? [], webStore())],
        ])
      : new Map([
          ["*", describe(SITE, [standIn], "stand-in", STAND_IN_SIGN_IN)],
        ]);
  return known;
};

/**
 * Sites web-sessions refused to register, with its reason: another worker owns the id, or the
 * site moved hosts (another AUDIBLE_WEB_STORE) while accounts are signed in. Every call for such a
 * store fails with that reason.
 */
const refused = new Map<string, string>();

/** One site's registration, retried until web-sessions answers; a refusal is kept, not only logged. */
const registering = (site: Website) =>
  call(register, { ...site.site, contract: CONTRACT }).pipe(
    Effect.tap(() => Effect.sync(() => refused.delete(site.site.id))),
    Effect.tapError((failure) =>
      Effect.logWarning(`web-sessions is not answering yet: ${failure.message}`)
    ),
    Effect.retry({
      schedule: Schedule.spaced("5 seconds"),
      while: (failure) =>
        failure._tag === "CallFailed" || failure._tag === "SiteUnavailable",
    }),
    Effect.catchTag("NotAllowed", ({ message }) =>
      Effect.sync(() => refused.set(site.site.id, message)).pipe(
        Effect.andThen(Effect.logError(message))
      )
    ),
    Effect.ignore,
    Effect.forkScoped
  );

/**
 * Each site's `web_session` service in Connect, of the site's own id, where the person's web
 * accounts for that store are kept. Its address is the store's website; Connect sends nothing to
 * it, since web-sessions acts on the pages. Connect draws it on the app's row: to a person the
 * website and the app are one Audible.
 */
const webServiceOf = (site: Website, store: string) =>
  defineService({
    api: { base_url: WEBSITES[store]?.[0] ?? "https://www.audible.com" },
    auth: { site: site.site.id, type: "web_session" },
    connecting: { part_of: app.id },
    id: site.site.id,
    name: site.site.name,
  });

/** Registers every served store's site with web-sessions, and its service with Connect. */
export const websites = Layer.unwrap(
  Effect.sync(() => {
    let all = Layer.effectDiscard(
      Effect.forEach(sites().values(), registering)
    );
    for (const [store, site] of sites()) {
      all = Layer.merge(
        all,
        webServiceOf(site, store === "*" ? "us" : store).registered
      );
    }
    return all;
  })
);

/**
 * The store's website; with a stand-in, the one site serves every store. A store the worker does
 * not serve on the web (not AUDIBLE_WEB_STORE) is UnknownSite, naming the store; a site
 * web-sessions refused to register is NotAllowed, with its reason.
 */
export const websiteOf = (
  store: string
): Effect.Effect<Website, UnknownSite | NotAllowed> => {
  const site = sites().get(store) ?? sites().get("*");
  if (site === undefined) {
    return Effect.fail(new UnknownSite({ site: `${SITE} (${store})` }));
  }
  const reason = refused.get(site.site.id);
  return reason === undefined
    ? Effect.succeed(site)
    : Effect.fail(new NotAllowed({ reason, site: site.site.id }));
};

export const creditSteps: readonly Step[] = [
  { do: "go", path: CREDITS_PAGE },
  {
    as: "credits",
    do: "read",
    fields: { balance: { css: ON_PAGE.balance } },
  },
];

/** The names a return's previews are read and approved under. */
export const PURCHASE = "purchase";
export const REFUND = "refund";

/**
 * Returning one purchase: the same steps for the preview and for the return. The purchase is read
 * off its row; Return opens the form and the reason is chosen, which build what the confirm click
 * acts on and change nothing anyone sees (`prepares`); the refund it shows is read right before
 * that click, the step that returns the book (`commits`). A run with no approval stops before it.
 */
export const returnSteps = (asin: string, reason: Reason): Step[] => {
  const row = ON_PAGE.row(asin);
  return [
    { do: "go", path: PURCHASES_PAGE },
    {
      as: PURCHASE,
      do: "preview",
      fields: {
        paid: { css: `${row} ${ON_PAGE.paid}` },
        title: { css: `${row} ${ON_PAGE.title}` },
      },
    },
    {
      do: "click",
      prepares: true,
      target: { css: `${row} ${ON_PAGE.returnButton}` },
    },
    { do: "wait", target: { css: ON_PAGE.reason } },
    {
      do: "choose",
      option: REASONS[reason],
      prepares: true,
      target: { css: ON_PAGE.reason },
    },
    {
      as: REFUND,
      do: "preview",
      fields: {
        amount: { css: ON_PAGE.refundAmount },
        currency: { css: ON_PAGE.refundCurrency },
      },
      total: { amount: "amount", currency: "currency" },
    },
    { commits: true, do: "click", target: { css: ON_PAGE.confirm } },
    { do: "wait", target: { css: ON_PAGE.confirmed } },
    {
      as: "confirmation",
      do: "read",
      fields: { message: { css: ON_PAGE.confirmed } },
    },
  ];
};
