// Audible's website through web-sessions' own handlers, with Audible's pages scripted: the credit
// balance, and returning a book. A return clicks nothing anyone sees before the person's approval
// of exactly its facts, spends that approval once, and confirms only while the pages show exactly
// the purchase and refund the person approved.
import assert from "node:assert/strict";

import { getAccount, request } from "connect/contracts";
import { Effect, Layer } from "effect";
import { call, CallFailed, implement, serve } from "iii-effect";
import { unshownFields, engineInfo } from "person-approval/testing";
import { test } from "vitest";
import { run as webRun } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";
import type { SiteRequest } from "web-sessions/testing";

import {
  describeReturn,
  getCredits,
  MaybeDone,
  NotAsAgreed,
  PageChanged,
  previewReturn,
  NeedsPerson,
  returnBook,
} from "../src/contracts.ts";
import {
  describeReturnLive,
  getCreditsLive,
  previewReturnLive,
  returnBookLive,
} from "../src/returns.ts";
import { settings } from "../src/settings.ts";
import { WEBSITES, website } from "../src/web.ts";
import {
  defaults,
  fromSession,
  gate,
  product,
  refusedForApproval,
} from "./fixtures.ts";

const ASIN = "B0EXAMPLE1";
const ACCOUNT = "personal";

/** What the scripted Audible pages show, and what they were asked to do. */
interface Audible {
  app: string;
  links: { web_accounts?: Record<string, string> };
  readonly libraryChecks: (string | undefined)[];
  title: string;
  paid: string;
  amount: string;
  currency: string;
  balance: string;
  /** A second refund amount on the form, such as a leftover hidden one. */
  otherAmount?: string;
  /** What the page says once the return is confirmed; null when the page breaks there. */
  confirmation?: string | null;
  /** Whether a confirmed return takes the book out of the library at once. */
  removes: boolean;
  /** Whether the book is in the library, as Audible's API answers. */
  owned: boolean;
  /** The code every run fails with instead of an answer, once set. */
  lost?: string;
  /** Whether Audible's API answers at all about the library. */
  libraryAnswers: boolean;
  readonly returned: string[];
  /** The website each confirmed return and each credits read went to. */
  readonly returnedOn: string[];
  readonly creditsOn: string[];
}

const audible = (): Audible => ({
  app: ACCOUNT,
  links: { web_accounts: { audible: ACCOUNT } },
  libraryChecks: [],
  amount: "1",
  balance: "3 credits",
  currency: "Credit",
  libraryAnswers: true,
  owned: true,
  paid: "1 Credit",
  removes: true,
  returned: [],
  returnedOn: [],
  creditsOn: [],
  title: "The Quiet Harbour",
});

const US = WEBSITES.us.audible;
const DE = WEBSITES.de.audible;
const UK = WEBSITES.uk.audible;

const signedIn = '<a href="/signout">Sign out</a>';

/** What the page says once a return is confirmed. */
const confirmationOf = (page: Audible) => {
  if (page.confirmation === null) {
    return `${signedIn}<p>Something went wrong.</p>`;
  }
  const words =
    page.confirmation ??
    `${page.title} was returned. ${page.amount} ${page.currency} is back on your account.`;
  return `${signedIn}<p class="return-confirmation">${words}</p>`;
};

/** One website's pages as the steps in src/web.ts read them. */
const websitePages = (page: Audible) => ({
  "/account/credits": (sent: SiteRequest) => {
    page.creditsOn.push(sent.origin);
    return `${signedIn}<p>You have <span class="credits-balance">${page.balance}</span>.</p>`;
  },
  "/account/overview": signedIn,
  "/account/purchase-history": () =>
    `${signedIn}<div class="purchase-history-row" data-asin="${ASIN}">
      <span class="purchase-title">${page.title}</span>
      <span class="purchase-price">${page.paid}</span>
      <form method="post" action="/account/return-form">
        <input type="hidden" name="asin" value="${ASIN}">
        <button class="return-title">Return this title</button>
      </form></div>`,
  "POST /account/return": (sent: SiteRequest) => {
    page.returned.push(sent.form.reason ?? "");
    page.returnedOn.push(sent.origin);
    page.owned = !page.removes;
    return confirmationOf(page);
  },
  "POST /account/return-form": () =>
    `${signedIn}<form method="post" action="/account/return">
      <select id="return-reason" name="reason">
        <option>Accidental purchase</option><option>Other</option>
      </select>
      <p class="return-refund"><span class="amount">${page.amount}</span> <span class="currency">${page.currency}</span></p>
      ${page.otherAmount === undefined ? "" : `<p class="return-refund" hidden><span class="amount">${page.otherAmount}</span></p>`}
      <button id="confirm-return">Confirm return</button>
    </form>`,
});

/**
 * The US website's pages by path, and the German and British ones by address, the same pages: a
 * call on another website lands there.
 */
const pagesOf = (page: Audible) => {
  const pages: Record<string, string | ((sent: SiteRequest) => string)> = {};
  for (const [key, answer] of Object.entries(websitePages(page))) {
    pages[key] = answer;
    for (const origin of [DE, UK]) {
      const [method, path] = key.includes(" ") ? key.split(" ") : ["", key];
      pages[method === "" ? `${origin}${path}` : `${method} ${origin}${path}`] =
        answer;
    }
  }
  return pages;
};

/** Connect standing in: the account, and Audible's library for it. */
const connectFor = (page: Audible) =>
  serve(
    implement(getAccount, (input) =>
      Effect.succeed({
        account: input.account ?? page.app,
        account_id: "first",
        ...page.links,
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: "1", name: "someone@example.com" },
        labels: [],
        scopes: [],
        service: input.service,
        services: [input.service],
        sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
        status: "connected" as const,
      })
    ),
    implement(request, (input) =>
      Effect.sync(() => {
        page.libraryChecks.push(input.account);
        if (!page.libraryAnswers) {
          return {
            account: input.account ?? page.app,
            body: {},
            content_type: "application/json",
            headers: {},
            labels: [],
            status: 503,
          };
        }
        return {
          account: input.account ?? page.app,
          body: page.owned ? { item: product(ASIN) } : {},
          content_type: "application/json",
          headers: {},
          labels: [],
          status: page.owned ? 200 : 404,
        };
      })
    )
  );

/**
 * The worker's website functions beside web-sessions' own, the gate stand-in and Connect's. The
 * test's calls come as the agent harness releasing a held call (`asAgent`); what the worker's
 * functions call in turn comes from the worker, the site's owner.
 */
const engine = async (page: Audible, signedInOn: readonly string[] = [US]) => {
  const h = await withWebSessions(website, pagesOf(page), {
    accounts: [],
    failsWith: (functionId) =>
      functionId === webRun.id ? page.lost : undefined,
    functions: Layer.mergeAll(
      serve(
        previewReturnLive,
        returnBookLive,
        describeReturnLive,
        getCreditsLive,
        gate.consume,
        engineInfo(true)
      ),
      connectFor(page)
    ).pipe(Layer.provide(settings.of(defaults))),
    worker: "audible",
  });
  await h.connect(ACCOUNT, { origins: signedInOn });
  return h;
};

/** How the test calls: as the agent harness releasing a held call. */
const asAgent = { caller: "harness" };

/** A fresh gate and Audible, and a return previewed on them: what the person would approve. */
const previewed = async (page = audible()) => {
  gate.clear();
  const h = await engine(page);
  const shown = await h.run(
    call(previewReturn, { asin: ASIN, reason: "accidental" }),
    asAgent
  );
  assert.ok(shown._tag === "Success", JSON.stringify(shown));
  return { h, input: shown.success, page };
};

test("after an app rename the linked website handles credits and returns", async () => {
  gate.clear();
  const page = audible();
  const h = await engine(page);
  try {
    const before = await h.run(call(getCredits, {}), asAgent);
    assert.ok(before._tag === "Success");
    page.app = "renamed";
    const after = await h.run(call(getCredits, { account: page.app }), asAgent);
    assert.deepEqual(after, before);
    const shown = await h.run(
      call(previewReturn, { asin: ASIN, reason: "accidental" }),
      asAgent
    );
    assert.ok(shown._tag === "Success");
    assert.equal(shown.success.account, page.app);
    gate.allow(returnBook, shown.success, "s_1");
    const done = await h.run(
      call(returnBook, shown.success, fromSession),
      asAgent
    );
    assert.ok(done._tag === "Success");
    assert.deepEqual(page.returned, ["Accidental purchase"]);
  } finally {
    await h.close();
  }
});

test("a same-named website without a connected link needs explicit selection and fresh sign-in", async () => {
  const { h, input, page } = await previewed();
  try {
    const asked = h.seen.length;
    page.links = {};
    const credits = await h.run(call(getCredits, {}), asAgent);
    assert.ok(
      credits._tag === "Failure" && credits.failure instanceof NeedsPerson
    );
    assert.equal(credits.failure.account, ACCOUNT);
    assert.equal(credits.failure.why, "account_not_found");
    assert.match(credits.failure.fix, /choose.*app account.*personal/iu);
    assert.match(credits.failure.fix, /sign in again/iu);
    const preview = await h.run(
      call(previewReturn, { asin: ASIN, reason: "accidental" }),
      asAgent
    );
    assert.ok(
      preview._tag === "Failure" && preview.failure instanceof NeedsPerson
    );
    page.links = { web_accounts: { other: ACCOUNT } };
    gate.allow(returnBook, input, "s_1");
    const done = await h.run(call(returnBook, input, fromSession), asAgent);
    assert.ok(done._tag === "Failure" && done.failure instanceof NeedsPerson);
    assert.equal(h.seen.length, asked);
    assert.deepEqual(page.returned, []);
  } finally {
    await h.close();
  }
});

test("the credit balance is read off the account's credits page", async () => {
  const page = audible();
  const h = await engine(page);
  const result = await h.run(call(getCredits, {}), asAgent);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { credits: 3, marketplace: "us" });
  page.balance = "You have no credits";
  const none = await h.run(call(getCredits, {}), asAgent);
  assert.ok(none._tag === "Success");
  assert.equal(none.success.credits, 0);
  await h.close();
});

test("a preview opens the form and reads the purchase and refund, and returns nothing", async () => {
  const { h, input, page } = await previewed();
  assert.deepEqual(input, {
    account: ACCOUNT,
    asin: ASIN,
    marketplace: "us",
    paid: "1 Credit",
    reason: "accidental",
    refund: { amount: "1", currency: "Credit" },
    title: "The Quiet Harbour",
  });
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("a return no person approved clicks nothing", async () => {
  const { h, input, page } = await previewed();
  const asked = h.seen.length;
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.equal(h.seen.length, asked, "no page was asked for");
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("a return the person approved goes through once", async () => {
  const { h, input, page } = await previewed();
  gate.allow(returnBook, input, "s_1");
  const first = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(first._tag === "Success", JSON.stringify(first));
  assert.deepEqual(first.success, {
    amount_confirmed: true,
    asin: ASIN,
    confirmation:
      "The Quiet Harbour was returned. 1 Credit is back on your account.",
    returned: true,
    title: "The Quiet Harbour",
  });
  assert.deepEqual(page.returned, ["Accidental purchase"]);
  const again = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(refusedForApproval(again, "allow_used"));
  assert.equal(page.returned.length, 1);
  await h.close();
});

test("a hold, a standing allow or mode full returns nothing: only a person's allow leaves a receipt", async () => {
  const { h, input, page } = await previewed();
  for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
    gate.decide(mode, "s_1", returnBook.id, input);
  }
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("a refund that moved between the preview and the return clicks nothing", async () => {
  const { h, input, page } = await previewed();
  gate.allow(returnBook, input, "s_1");
  page.amount = "2";
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotAsAgreed,
    JSON.stringify(result)
  );
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("an account the person did not approve is refused before anything is clicked", async () => {
  const { h, input, page } = await previewed();
  gate.allow(returnBook, input, "s_1");
  const other = { ...input, account: "work" };
  const result = await h.run(call(returnBook, other, fromSession), asAgent);
  assert.ok(refusedForApproval(result, "arguments_changed"));
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("a title the person did not see is refused before anything is clicked", async () => {
  const { h, input, page } = await previewed();
  const named = { ...input, title: "The Loud Harbour" };
  gate.allow(returnBook, named, "s_1");
  const result = await h.run(call(returnBook, named, fromSession), asAgent);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotAsAgreed,
    JSON.stringify(result)
  );
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("a second refund amount that reads differently is PageChanged", async () => {
  gate.clear();
  const page: Audible = { ...audible(), otherAmount: "9" };
  const h = await engine(page);
  const result = await h.run(
    call(previewReturn, { asin: ASIN, reason: "accidental" }),
    asAgent
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof PageChanged,
    JSON.stringify(result)
  );
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("an unreadable confirmation with the book gone from the library is a return", async () => {
  const { h, input, page } = await previewed({ ...audible(), app: "renamed" });
  page.confirmation = null;
  gate.allow(returnBook, input, "s_1");
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(page.libraryChecks, ["renamed"]);
  assert.equal(result.success.confirmation, "");
  assert.equal(result.success.amount_confirmed, false);
  await h.close();
});

test("an unreadable confirmation with the book still in the library stays MaybeDone", async () => {
  const { h, input, page } = await previewed();
  page.confirmation = null;
  page.removes = false;
  gate.allow(returnBook, input, "s_1");
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof MaybeDone,
    JSON.stringify(result)
  );
  assert.equal(page.returned.length, 1, "the confirm click went once");
  await h.close();
});

test("an unreadable confirmation with a library that cannot be read stays MaybeDone", async () => {
  const { h, input, page } = await previewed();
  page.confirmation = null;
  page.libraryAnswers = false;
  gate.allow(returnBook, input, "s_1");
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof MaybeDone,
    JSON.stringify(result)
  );
  assert.equal(page.returned.length, 1, "the confirm click went once");
  await h.close();
});

test("a return that got no answer is told by what the library says, never as one that did nothing", async () => {
  const { h, input, page } = await previewed();
  const ended = async () => {
    gate.allow(returnBook, input, "s_1");
    return await h.run(call(returnBook, input, fromSession), asAgent);
  };
  page.lost = "TIMEOUT";
  const still = await ended();
  assert.ok(
    still._tag === "Failure" && still.failure instanceof MaybeDone,
    JSON.stringify(still)
  );
  page.owned = false;
  const gone = await ended();
  assert.ok(gone._tag === "Success", JSON.stringify(gone));
  assert.equal(gone.success.returned, true);
  assert.equal(gone.success.amount_confirmed, false);
  assert.equal(page.libraryChecks.length, 2);
  // What surely never ran is no return, whatever the library says.
  page.lost = "function_not_found";
  const never = await ended();
  assert.ok(
    never._tag === "Failure" && never.failure instanceof CallFailed,
    JSON.stringify(never)
  );
  assert.equal(page.libraryChecks.length, 2);
  await h.close();
});

test("a confirmation naming another refund than the approved one is reported", async () => {
  const { h, input, page } = await previewed();
  page.confirmation = "The Quiet Harbour was returned. EUR 9.95 was refunded.";
  gate.allow(returnBook, input, "s_1");
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.amount_confirmed, false);
  await h.close();
});

test("what the person reads names the title and ASIN, the account, what leaves and what comes back", async () => {
  const h = await engine(audible());
  const lineOf = async (input: typeof returnBook.input.Type) => {
    const result = await h.run(
      call(describeReturn, { arguments: input }),
      asAgent
    );
    assert.ok(result._tag === "Success");
    return result.success.summary;
  };
  const plain = {
    account: ACCOUNT,
    asin: ASIN,
    paid: "1 Credit",
    reason: "accidental" as const,
    refund: { amount: "1", currency: "Credit" },
    title: "The Quiet Harbour",
  };
  assert.equal(
    await lineOf(plain),
    'Return "The Quiet Harbour" ("B0EXAMPLE1") to Audible (us): it leaves the library, and "1 Credit" comes back (paid: "1 Credit"; reason: Accidental purchase). As account "personal"'
  );
  assert.deepEqual(
    await unshownFields({
      contract: returnBook,
      crowd: { title: "Harbour ".repeat(60) },
      held: {},
      lineOf,
      plain,
      samples: [
        { account: "work" },
        { asin: "B0EXAMPLE2" },
        { marketplace: "de" },
        { paid: "EUR 9.95" },
        { reason: "narration" },
        { refund: { amount: "2", currency: "Credit" } },
        { refund: { amount: "1", currency: "EUR" } },
        { title: "Emma" },
      ],
    }),
    []
  );
  // Two volumes whose long titles differ only where the line has no room for them.
  const series =
    "The Quiet Harbour, the complete and unabridged stories ".repeat(3);
  const volumes = await Promise.all(
    [
      { asin: "B0EXAMPLE1", title: `${series}1` },
      { asin: "B0EXAMPLE2", title: `${series}2` },
    ].map(async (volume) => await lineOf({ ...plain, ...volume }))
  );
  assert.match(volumes[0] ?? "", /…" \("B0EXAMPLE1"\) to Audible/u);
  assert.match(volumes[1] ?? "", /…" \("B0EXAMPLE2"\) to Audible/u);
  await h.close();
});

test("credits in uk are read on the British website", async () => {
  const page = audible();
  const h = await engine(page, [US, UK]);
  const result = await h.run(call(getCredits, { marketplace: "uk" }), asAgent);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { credits: 3, marketplace: "uk" });
  assert.deepEqual(page.creditsOn, [UK]);
  await h.close();
});

test("a return in de is previewed, approved and confirmed on the German website", async () => {
  gate.clear();
  const page = audible();
  const h = await engine(page, [US, DE]);
  const shown = await h.run(
    call(previewReturn, {
      asin: ASIN,
      marketplace: "de",
      reason: "accidental",
    }),
    asAgent
  );
  assert.ok(shown._tag === "Success", JSON.stringify(shown));
  assert.equal(shown.success.marketplace, "de");
  gate.allow(returnBook, shown.success, "s_1");
  const done = await h.run(
    call(returnBook, shown.success, fromSession),
    asAgent
  );
  assert.ok(done._tag === "Success", JSON.stringify(done));
  assert.deepEqual(page.returnedOn, [DE]);
  const onDe = h.seen.filter((sent) => sent.origin === DE).length;
  const onUs = h.seen.filter((sent) => sent.origin === US).length;
  assert.ok(onDe > 0);
  assert.equal(onUs, 0);
  await h.close();
});

test("a website the account never signed in to is NeedsPerson never_signed_in, with nothing opened", async () => {
  gate.clear();
  const page = audible();
  const h = await engine(page);
  const credits = await h.run(call(getCredits, { marketplace: "de" }), asAgent);
  assert.ok(
    credits._tag === "Failure" && credits.failure instanceof NeedsPerson,
    JSON.stringify(credits)
  );
  assert.equal(credits.failure.why, "never_signed_in");
  assert.match(credits.failure.fix, /www\.audible\.de/u);
  const preview = await h.run(
    call(previewReturn, {
      asin: ASIN,
      marketplace: "de",
      reason: "accidental",
    }),
    asAgent
  );
  assert.ok(
    preview._tag === "Failure" && preview.failure instanceof NeedsPerson
  );
  assert.equal(preview.failure.why, "never_signed_in");
  assert.equal(h.seen.length, 0, "no page was asked for");
  assert.deepEqual(page.returned, []);
  await h.close();
});

test("an approval of a return in de does not return it in us", async () => {
  gate.clear();
  const page = audible();
  const h = await engine(page, [US, DE]);
  const shown = await h.run(
    call(previewReturn, {
      asin: ASIN,
      marketplace: "de",
      reason: "accidental",
    }),
    asAgent
  );
  assert.ok(shown._tag === "Success", JSON.stringify(shown));
  gate.allow(returnBook, shown.success, "s_1");
  const asked = h.seen.length;
  const inUs = await h.run(
    call(returnBook, { ...shown.success, marketplace: "us" }, fromSession),
    asAgent
  );
  assert.ok(
    refusedForApproval(inUs, "arguments_changed"),
    JSON.stringify(inUs)
  );
  assert.equal(h.seen.length, asked, "no page was asked for");
  assert.deepEqual(page.returned, []);
  await h.close();
});
