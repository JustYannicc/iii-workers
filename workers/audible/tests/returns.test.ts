// Audible's website through web-sessions' own handlers, with Audible's pages scripted: the credit
// balance, and returning a book. A return clicks nothing anyone sees before the person's approval
// of exactly its facts, spends that approval once, and confirms only while the pages show exactly
// the purchase and refund the person approved.
import assert from "node:assert/strict";
import { test } from "node:test";

import { getAccount, request } from "connect/contracts";
import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { engineInfo } from "person-approval/testing";
import { withWebSessions } from "web-sessions/testing";
import type { SiteRequest } from "web-sessions/testing";

import {
  describeReturn,
  getCredits,
  MaybeDone,
  NotAsAgreed,
  PageChanged,
  previewReturn,
  returnBook,
  UnknownSite,
} from "../src/contracts.ts";
import {
  describeReturnLive,
  getCreditsLive,
  previewReturnLive,
  returnBookLive,
} from "../src/returns.ts";
import { settings } from "../src/settings.ts";
import { websiteOf } from "../src/web.ts";
import {
  defaults,
  fromSession,
  gate,
  product,
  refusedForApproval,
  standIn,
} from "./fixtures.ts";

const ASIN = "B0EXAMPLE1";
const ACCOUNT = "personal";

/** What the scripted Audible pages show, and what they were asked to do. */
interface Audible {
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
  readonly returned: string[];
}

const audible = (): Audible => ({
  amount: "1",
  balance: "3 credits",
  currency: "Credit",
  owned: true,
  paid: "1 Credit",
  removes: true,
  returned: [],
  title: "The Quiet Harbour",
});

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

/** Audible's pages as the steps in src/web.ts read them. */
const pagesOf = (page: Audible) => ({
  "/account/credits": () =>
    `${signedIn}<p>You have <span class="credits-balance">${page.balance}</span>.</p>`,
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

/** Connect standing in: the account, and Audible's library for it. */
const connectFor = (page: Audible) =>
  serve(
    implement(getAccount, (input) =>
      Effect.succeed({
        account: input.account ?? ACCOUNT,
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: "1", name: "someone@example.com" },
        labels: [],
        scopes: [],
        service: input.service,
        services: [input.service],
        sign_in_url: "http://127.0.0.1:3111/connect",
        status: "connected" as const,
      })
    ),
    implement(request, (input) =>
      Effect.sync(() => ({
        account: input.account ?? ACCOUNT,
        body: page.owned ? { item: product(ASIN) } : {},
        content_type: "application/json",
        headers: {},
        labels: [],
        status: page.owned ? 200 : 404,
      }))
    )
  );

/**
 * The worker's website functions beside web-sessions' own, the gate stand-in and Connect's. The
 * test's calls come as the agent harness releasing a held call (`asAgent`); what the worker's
 * functions call in turn comes from the worker, the site's owner.
 */
const engine = async (page: Audible) =>
  await withWebSessions(Effect.runSync(websiteOf("us")), pagesOf(page), {
    accounts: [ACCOUNT],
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

await test("the credit balance is read off the account's credits page", async () => {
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

await test("a preview opens the form and reads the purchase and refund, and returns nothing", async () => {
  const { h, input, page } = await previewed();
  assert.deepEqual(input, {
    account: ACCOUNT,
    asin: ASIN,
    paid: "1 Credit",
    reason: "accidental",
    refund: { amount: "1", currency: "Credit" },
    title: "The Quiet Harbour",
  });
  assert.deepEqual(page.returned, []);
  await h.close();
});

await test("a return no person approved clicks nothing", async () => {
  const { h, input, page } = await previewed();
  const asked = h.seen.length;
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.equal(h.seen.length, asked, "no page was asked for");
  assert.deepEqual(page.returned, []);
  await h.close();
});

await test("a return the person approved goes through once", async () => {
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

await test("a hold, a standing allow or mode full returns nothing: only a person's allow leaves a receipt", async () => {
  const { h, input, page } = await previewed();
  for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
    gate.decide(mode, "s_1", returnBook.id, input);
  }
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.deepEqual(page.returned, []);
  await h.close();
});

await test("a refund that moved between the preview and the return clicks nothing", async () => {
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

await test("an account the person did not approve is refused before anything is clicked", async () => {
  const { h, input, page } = await previewed();
  gate.allow(returnBook, input, "s_1");
  const other = { ...input, account: "work" };
  const result = await h.run(call(returnBook, other, fromSession), asAgent);
  assert.ok(refusedForApproval(result, "arguments_changed"));
  assert.deepEqual(page.returned, []);
  await h.close();
});

await test("a title the person did not see is refused before anything is clicked", async () => {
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

await test("a second refund amount that reads differently is PageChanged", async () => {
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

await test("an unreadable confirmation with the book gone from the library is a return", async () => {
  const { h, input, page } = await previewed();
  page.confirmation = null;
  gate.allow(returnBook, input, "s_1");
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.confirmation, "");
  assert.equal(result.success.amount_confirmed, false);
  await h.close();
});

await test("an unreadable confirmation with the book still in the library stays MaybeDone", async () => {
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

await test("a confirmation naming another refund than the approved one is reported", async () => {
  const { h, input, page } = await previewed();
  page.confirmation = "The Quiet Harbour was returned. EUR 9.95 was refunded.";
  gate.allow(returnBook, input, "s_1");
  const result = await h.run(call(returnBook, input, fromSession), asAgent);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.amount_confirmed, false);
  await h.close();
});

await test("what the person reads names the title and ASIN, the account, what leaves and what comes back", async () => {
  const h = await engine(audible());
  const result = await h.run(
    call(describeReturn, {
      arguments: {
        account: ACCOUNT,
        asin: ASIN,
        paid: "1 Credit",
        reason: "accidental",
        refund: { amount: "1", currency: "Credit" },
        title: "The Quiet Harbour",
      },
    }),
    asAgent
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.summary,
    'Return "The Quiet Harbour" (B0EXAMPLE1) to Audible from account personal: it leaves the library, and 1 Credit comes back (paid: 1 Credit; reason: Accidental purchase)'
  );
  await h.close();
});

await test("a store not served on the web is UnknownSite, and nothing runs", async () => {
  const { run } = standIn(
    { body: {}, status: 200 },
    Layer.empty,
    {},
    "api.audible.fr"
  );
  const result = await run(call(getCredits, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof UnknownSite);
  assert.equal(result.failure.site, "audible (fr)");
});
