// Audible's website, for what its app API does not offer: the credit balance and returns. The
// worker never holds the session: web-sessions keeps it, runs the steps below in a private tab as
// the account, and hands back what they read. A person signs each store's account in once, on
// Connect's page.
//
// The paths and selectors follow Audible's help pages (Account details: Credits summary, Purchase
// history, "Return this title") and have not been checked against a signed-in page. When a page
// does not look like this, web-sessions fails with PageChanged at the step that did not find it.
// Up to and including the confirm click (`returnSteps`' COMMIT), nothing has been returned; a
// step after it means the return may have gone through. Fix the selectors here.
import { Effect, Layer, Schedule } from "effect";
import { call } from "iii-effect";
import { CONTRACT, register } from "web-sessions/contracts";
import { defineSite, NotAllowed, UnknownSite } from "web-sessions/site";
import type { Site, Step } from "web-sessions/site";

import { REASONS } from "./contracts.ts";
import type { Reason } from "./contracts.ts";
import { service, STORES } from "./service.ts";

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
  reason: "#return-reason",
  /** One purchase's row in the purchase history, by its ASIN (checked to be ten letters and digits). */
  row: (asin: string) => `.purchase-history-row[data-asin="${asin}"]`,
  /** In a row: what was paid, the title, the button that starts a return. */
  paid: ".purchase-price",
  returnButton: ".return-title",
  title: ".purchase-title",
  signedIn: "a[href*='signout'], a[href*='sign-out']",
};

/** The store's site id: the worker's own name for the first store served, `audible-<store>` else. */
export const siteIdOf = (store: string, first = false) =>
  first ? service.id : `${service.id}-${store}`;

/**
 * Which stores the worker serves on the web, from its environment: `AUDIBLE_WEB_STORES`, such as
 * `de,uk`, `us` when unset. The first is site `audible`, named like the worker as web-sessions
 * asks; each other is `audible-<store>`, which whoever runs the engine pins to this worker in
 * web-sessions' `WEB_SESSIONS_SITE_OWNERS`. The machine's choice, never a caller's.
 */
const webStores = () => {
  const named = (process.env.AUDIBLE_WEB_STORES ?? "us")
    .split(",")
    .map((store) => store.trim())
    .filter((store) => store in WEBSITES);
  return named.length === 0 ? ["us"] : [...new Set(named)];
};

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
 * http://127.0.0.1:4711): one site, every store's. web-sessions takes it only with its
 * WEB_SESSIONS_ALLOW_LOOPBACK.
 */
let known: ReadonlyMap<string, Website> | undefined;
const sites = (): ReadonlyMap<string, Website> => {
  if (known !== undefined) {
    return known;
  }
  const standIn = process.env.AUDIBLE_WEB_URL;
  known =
    standIn === undefined
      ? new Map(
          webStores().map((store, index) => [
            store,
            describe(
              siteIdOf(store, index === 0),
              WEBSITES[store] ?? [],
              store
            ),
          ])
        )
      : new Map([
          ["*", describe(service.id, [standIn], "stand-in", STAND_IN_SIGN_IN)],
        ]);
  return known;
};

/**
 * Sites web-sessions refused to register, with its reason: another worker owns the id, a missing
 * pin, or a site that moved hosts while accounts are signed in (reordering AUDIBLE_WEB_STORES
 * moves `audible` to another store). Every call for such a store fails with that reason.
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

/** Registers every served store's site when the worker starts. */
export const websites = Layer.effectDiscard(
  Effect.suspend(() => Effect.forEach(sites().values(), registering))
);

/**
 * The store's website; with a stand-in, the one site serves every store. A store the worker does
 * not serve on the web (not in AUDIBLE_WEB_STORES) is UnknownSite, naming the site it would be; a
 * site web-sessions refused to register is NotAllowed, with its reason.
 */
export const websiteOf = (store: string) => {
  const site = sites().get(store) ?? sites().get("*");
  if (site === undefined) {
    return Effect.fail(new UnknownSite({ site: siteIdOf(store) }));
  }
  const reason = refused.get(site.site.id);
  return reason === undefined
    ? Effect.succeed(site)
    : Effect.fail(new NotAllowed({ reason, site: site.site.id }));
};

/** The name the return's preview is read and approved under. */
export const PREVIEW = "purchase";

export const creditSteps: readonly Step[] = [
  { do: "go", path: CREDITS_PAGE },
  {
    as: "credits",
    do: "read",
    fields: { balance: { css: ON_PAGE.balance } },
  },
];

/** The confirm click: the step that returns the book. Nothing before it returns anything. */
const COMMIT: Step = { do: "click", target: { css: ON_PAGE.confirm } };

/** Whether a run's failing step (as web-sessions numbers them, from 1) came after the book may have been returned. */
export const pastCommit = (steps: readonly Step[], step: number) =>
  step - 1 > steps.indexOf(COMMIT);

/** Where one purchase's title and price are, in its row. */
const purchaseFields = (asin: string) => {
  const row = ON_PAGE.row(asin);
  return {
    paid: { css: `${row} ${ON_PAGE.paid}` },
    title: { css: `${row} ${ON_PAGE.title}` },
  };
};

/** Reading one purchase's row, changing nothing: what a return's words are built from. */
export const purchaseSteps = (asin: string): Step[] => [
  { do: "go", path: PURCHASES_PAGE },
  { as: PREVIEW, do: "read", fields: purchaseFields(asin) },
];

/**
 * Returning one purchase, the same steps for the preview and for the return: web-sessions binds a
 * preview's digest to every step of its run and to the words of the write, so the return goes on
 * only with exactly the steps and words the preview was made with. The preview reads the row
 * before anything is clicked; then Return is clicked, the reason chosen, and the return confirmed.
 */
export const returnSteps = (asin: string, reason: Reason): Step[] => [
  { do: "go", path: PURCHASES_PAGE },
  { as: PREVIEW, do: "preview", fields: purchaseFields(asin) },
  {
    do: "click",
    target: { css: `${ON_PAGE.row(asin)} ${ON_PAGE.returnButton}` },
  },
  { do: "wait", target: { css: ON_PAGE.reason } },
  { do: "choose", option: REASONS[reason], target: { css: ON_PAGE.reason } },
  COMMIT,
  { do: "wait", target: { css: ON_PAGE.confirmed } },
  {
    as: "confirmation",
    do: "read",
    fields: { message: { css: ON_PAGE.confirmed } },
  },
];
