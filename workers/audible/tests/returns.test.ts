// Audible's website through web-sessions: the credit balance, and returning a book. A return clicks
// nothing before the person's approval of exactly its words, spends that approval once, and goes
// on only while the page still shows the purchase they approved.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  describeReturn,
  getCredits,
  NotAsAgreed,
  PageChanged,
  previewReturn,
  returnBook,
  UnexpectedAnswer,
  UnknownSite,
} from "../src/contracts.ts";
import { fromSession, gate, refusedForApproval, standIn } from "./fixtures.ts";
import { acting, webStandIn } from "./web.ts";
import type { Page } from "./web.ts";

// The account is in Audible's German store (the fixtures' site): served on the web here, with UK.
process.env.AUDIBLE_WEB_STORES = "de,uk";

const ASIN = "B0EXAMPLE1";
const page = (): Page => ({
  balance: "3 credits",
  paid: "1 Credit",
  title: "The Quiet Harbour",
});

const connected = (web: ReturnType<typeof webStandIn>) =>
  standIn({ body: {}, status: 200 }, web.layer);

await test("the credit balance is read off the account's credits page, as a read", async () => {
  const web = webStandIn(page());
  const result = await connected(web).run(call(getCredits, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { credits: 3, marketplace: "de" });
  assert.equal(web.runs[0]?.intent, "read");
  assert.equal(web.runs[0]?.site, "audible");
  assert.deepEqual(acting(web.runs[0]?.steps ?? []), []);
});

await test("a preview reads the purchase and clicks nothing", async () => {
  const web = webStandIn(page());
  const result = await connected(web).run(
    call(previewReturn, { asin: ASIN, reason: "accidental" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(web.runs[0]?.intent, "read", "the purchase is read first");
  assert.equal(result.success.title, "The Quiet Harbour");
  assert.equal(result.success.paid, "1 Credit");
  assert.match(result.success.preview, /^[0-9a-f]{64}$/u);
  assert.deepEqual(web.clicked, [false]);
});

/** A fresh gate and website, and a return previewed on it: the input the person would approve. */
const previewed = async (shown = page()) => {
  gate.clear();
  const web = webStandIn(shown);
  const answer = await connected(web).run(
    call(previewReturn, { asin: ASIN, reason: "accidental" })
  );
  assert.ok(answer._tag === "Success");
  return { input: answer.success, run: connected(web).run, shown, web };
};

await test("a return no person approved clicks nothing", async () => {
  const { input, run, web } = await previewed();
  const result = await run(call(returnBook, input, fromSession));
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.equal(web.runs.length, 2, "only the preview's two runs");
});

await test("a return the person approved runs once, with the preview's digest, steps and words", async () => {
  const { input, run, web } = await previewed();
  gate.allow(returnBook, input, "s_1");
  const first = await run(call(returnBook, input, fromSession));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success, {
    amount_confirmed: true,
    asin: ASIN,
    confirmation:
      "The Quiet Harbour was returned. 1 Credit is back on your account.",
    returned: true,
    title: "The Quiet Harbour",
  });
  const [, previewing, sent] = web.runs;
  assert.ok(previewing !== undefined && previewing.intent !== "read");
  assert.ok(sent !== undefined && sent.intent !== "read");
  assert.deepEqual(sent.intent.approved, { purchase: input.preview });
  // web-sessions binds the digest to the steps and the words: the return repeats both exactly.
  assert.deepEqual(sent.steps, previewing.steps);
  assert.equal(sent.intent.write, previewing.intent.write);
  assert.equal(
    sent.intent.write,
    'Return "The Quiet Harbour" (B0EXAMPLE1) to Audible from the default account: it leaves the library, and 1 Credit comes back (reason: Accidental purchase)'
  );
  assert.ok(
    sent.steps.some(
      (step) => step.do === "choose" && step.option === "Accidental purchase"
    )
  );
  const again = await run(call(returnBook, input, fromSession));
  assert.ok(refusedForApproval(again, "allow_used"));
  assert.deepEqual(web.clicked, [false, true]);
});

await test("an approval for one title does not return another the page shows", async () => {
  const { input, run, web } = await previewed();
  // The caller names another title than the preview read; the person approved those words.
  const named = { ...input, title: "The Loud Harbour" };
  gate.allow(returnBook, named, "s_1");
  const result = await run(call(returnBook, named, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotAsAgreed);
  assert.deepEqual(web.clicked, [false, false]);
});

await test("a page that changed after the approval clicks nothing", async () => {
  const { input, run, shown, web } = await previewed();
  gate.allow(returnBook, input, "s_1");
  shown.paid = "EUR 24.95";
  const result = await run(call(returnBook, input, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotAsAgreed);
  assert.deepEqual(web.clicked, [false, false]);
});

await test("a hold, a standing allow or mode full returns nothing: only a person's allow leaves a receipt", async () => {
  const { input, run, web } = await previewed();
  for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
    gate.decide(mode, "s_1", returnBook.id, input);
  }
  const result = await run(call(returnBook, input, fromSession));
  assert.ok(refusedForApproval(result, "not_allowed"));
  assert.equal(web.runs.length, 2);
});

await test("what the person reads names the title, the account, what comes back and why", async () => {
  const result = await connected(webStandIn(page())).run(
    call(describeReturn, {
      arguments: {
        account: "personal",
        asin: ASIN,
        paid: "1 Credit",
        preview: "0".repeat(64),
        reason: "narration",
        title: "The Quiet Harbour",
      },
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.summary,
    'Return "The Quiet Harbour" (B0EXAMPLE1) to Audible from account personal: it leaves the library, and 1 Credit comes back (reason: Did not like the narration)'
  );
});

await test("a store not served on the web is UnknownSite, and nothing runs", async () => {
  const web = webStandIn(page());
  const { run } = standIn(
    { body: {}, status: 200 },
    web.layer,
    {},
    "api.audible.fr"
  );
  const result = await run(call(getCredits, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof UnknownSite);
  assert.equal(result.failure.site, "audible-fr");
  assert.equal(web.runs.length, 0);
});

/** An approved return on a page that lacks `missing`. */
const approvedOn = async (shown: Page) => {
  const ready = await previewed(shown);
  gate.allow(returnBook, ready.input, "s_1");
  return ready;
};

await test("a selector missing before the confirm click is PageChanged, and nothing is clicked", async () => {
  const shown = page();
  const { input, run, web } = await approvedOn(shown);
  shown.missing = ".return-title";
  const result = await run(call(returnBook, input, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof PageChanged);
  assert.deepEqual(web.clicked, [false, false]);
});

await test("a selector missing after the confirm click says the return may have gone through", async () => {
  const shown = page();
  const { input, run, web } = await approvedOn(shown);
  shown.missing = ".return-confirmation";
  const result = await run(call(returnBook, input, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.match(result.failure.message, /may have gone through/u);
  assert.deepEqual(web.clicked, [false, true]);
});

await test("a confirmation naming another amount than the approved one is reported", async () => {
  const shown = page();
  const { input, run } = await approvedOn(shown);
  shown.confirmation = "The Quiet Harbour was returned. EUR 9.95 was refunded.";
  const result = await run(call(returnBook, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.amount_confirmed, false);
});

await test("an account with no credits left reads zero", async () => {
  const web = webStandIn({ ...page(), balance: "You have no credits" });
  const result = await connected(web).run(call(getCredits, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.credits, 0);
});
