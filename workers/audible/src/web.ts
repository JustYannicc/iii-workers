// Audible's website, for what its app API does not offer: the credit balance and returns. The
// worker never holds the session: web-sessions acts on the pages and Connect keeps the session.
// One site, `audible`, holds every marketplace's website, each signing in through its own Amazon
// (`sign_in_at`); a call goes to the website of the marketplace it names, through a fixed map, and
// a person signs each marketplace's website in on its own, once, only when a credit read or a
// return there needs it.
//
// The paths and selectors follow Audible's help pages (Account details: Credits summary, Purchase
// history, "Return this title") and have not been checked against a signed-in page, in any
// marketplace: they are taken to be the same on every one. When a page does not look like this,
// web-sessions fails with PageChanged at the step that did not find it, before the step that
// commits a return; a failure after it is MaybeDone. Fix the selectors here.
import { defineService } from "connect/service";
import { Effect, Layer, Schedule } from "effect";
import { call, failureName } from "iii-effect";
import { registrationContract, register } from "web-sessions/contracts";
import { defineSite, NotAllowed } from "web-sessions/site";
import type { Site, Step } from "web-sessions/site";

import { REASONS } from "./contracts.ts";
import type { Reason } from "./contracts.ts";
import { MARKETPLACES, service as app } from "./service.ts";
import type { Marketplace } from "./service.ts";

/**
 * Each marketplace's website, and the Amazon its sign-in and session cookies live on. Fixed: an
 * origin is only ever taken from here, never built from a caller's words.
 */
export const WEBSITES: Readonly<
  Record<Marketplace, { readonly audible: string; readonly amazon: string }>
> = {
  au: {
    amazon: "https://www.amazon.com.au",
    audible: "https://www.audible.com.au",
  },
  br: {
    amazon: "https://www.amazon.com.br",
    audible: "https://www.audible.com.br",
  },
  ca: { amazon: "https://www.amazon.ca", audible: "https://www.audible.ca" },
  de: { amazon: "https://www.amazon.de", audible: "https://www.audible.de" },
  es: { amazon: "https://www.amazon.es", audible: "https://www.audible.es" },
  fr: { amazon: "https://www.amazon.fr", audible: "https://www.audible.fr" },
  in: { amazon: "https://www.amazon.in", audible: "https://www.audible.in" },
  it: { amazon: "https://www.amazon.it", audible: "https://www.audible.it" },
  jp: {
    amazon: "https://www.amazon.co.jp",
    audible: "https://www.audible.co.jp",
  },
  uk: {
    amazon: "https://www.amazon.co.uk",
    audible: "https://www.audible.co.uk",
  },
  us: { amazon: "https://www.amazon.com", audible: "https://www.audible.com" },
};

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
 * service `audible-app`.
 */
const SITE = "audible";

/**
 * The stand-in's sign-in form (`live/website.ts`), so a proof signs in from the vault. Real
 * websites have none here: a person signs them in on Connect's page.
 */
const STAND_IN_SIGN_IN = {
  password: "#password",
  path: "/signin",
  submit: "#sign-in",
  username: "#email",
} as const;

/** What every marketplace's website has in common: its pages and how to tell it is signed in. */
const websiteBase = {
  endpoints: [],
  id: SITE,
  name: "Audible website",
  pages: ["/", CREDITS_PAGE, PURCHASES_PAGE, "/account/overview"],
  signed_in: { css: ON_PAGE.signedIn, path: "/account/overview" },
  trouble: {
    captcha: ["#auth-captcha-image", "#captchacharacters"],
    second_factor: ["#auth-mfa-otpcode"],
  },
};

/**
 * Every marketplace's website, the US one first so a call naming no origin goes there, then each
 * Amazon they sign in through; each website signs in through its own Amazon.
 */
const everyMarketplace = (): Site => ({
  ...websiteBase,
  origins: [
    WEBSITES.us.audible,
    ...MARKETPLACES.filter((m) => m !== "us").map((m) => WEBSITES[m].audible),
    ...MARKETPLACES.map((m) => WEBSITES[m].amazon),
  ],
  // A visitor is sent on from there to their own Amazon's form.
  sign_in_start: { path: websiteBase.signed_in.path },
  sign_in_at: Object.fromEntries(
    MARKETPLACES.map((m) => [WEBSITES[m].audible, WEBSITES[m].amazon])
  ),
});

/**
 * A proof against a stand-in of Audible's website on this machine sets AUDIBLE_WEB_URL (such as
 * http://127.0.0.1:4711), the host's choice: the site is then that one origin, which every
 * marketplace goes to. web-sessions takes it only with its WEB_SESSIONS_ALLOW_LOOPBACK.
 */
const standIn = process.env.AUDIBLE_WEB_URL;

/** The website, as web-sessions is told it. */
export const website = defineSite(
  standIn === undefined
    ? everyMarketplace()
    : { ...websiteBase, origins: [standIn], sign_in: STAND_IN_SIGN_IN }
);

/**
 * Where a call about a marketplace's purchase or balance goes, as the kit's `origin`: its website,
 * from the fixed map. With a stand-in, nothing: its one origin.
 */
export const onWebsite = (marketplace: Marketplace) =>
  standIn === undefined ? { origin: WEBSITES[marketplace].audible } : {};

/**
 * Why web-sessions refused to register the site, when it did: another worker owns the id, or the
 * site's origins changed while accounts are signed in. Every call fails with that reason.
 */
let refused: string | undefined;

/** The site's registration, retried until web-sessions answers; a refusal is kept, not only logged. */
const registering = call(register, {
  ...website.site,
  contract: registrationContract(website.site),
}).pipe(
  Effect.tap(() =>
    Effect.sync(() => {
      refused = undefined;
    })
  ),
  Effect.tapError((failure) =>
    Effect.logWarning(
      `web-sessions is not answering yet: ${failureName(failure)}`
    )
  ),
  Effect.retry({
    schedule: Schedule.spaced("5 seconds"),
    while: (failure) =>
      failure._tag === "CallFailed" || failure._tag === "SiteUnavailable",
  }),
  Effect.catchTag("NotAllowed", (failure) =>
    Effect.sync(() => {
      refused = failure.message;
    }).pipe(
      Effect.andThen(
        Effect.logError(
          `web-sessions does not take this site: ${failure.code ?? failureName(failure)}`
        )
      )
    )
  ),
  Effect.ignore,
  Effect.forkScoped
);

/**
 * The site's `web_session` service in Connect, of the site's own id, where the person's web
 * accounts are kept. Connect sends nothing to it, since web-sessions acts on the pages. Connect
 * draws it on the app's row: to a person the website and the app are one Audible.
 */
const webService = defineService({
  api: { base_url: WEBSITES.us.audible },
  auth: { site: SITE, type: "web_session" },
  connecting: { part_of: app.id },
  id: SITE,
  name: website.site.name,
});

/** Registers the site with web-sessions, and its service with Connect. */
export const websites = Layer.merge(
  Layer.effectDiscard(registering),
  webService.registered
);

/** The website, or NotAllowed with web-sessions' reason when it refused to register it. */
export const websiteNow = (): Effect.Effect<typeof website, NotAllowed> =>
  refused === undefined
    ? Effect.succeed(website)
    : Effect.fail(new NotAllowed({ reason: refused, site: SITE }));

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
