// What only Audible's website offers, through web-sessions as the account: the credit balance, and
// returning a book. A return is two calls with the same steps (`returnSteps`) and the same words
// (`wordsOf`). The preview opens the return form and chooses the reason, reads the purchase and the
// refund the form shows, and stops before the confirm click. The return spends the person's approval
// of exactly those facts, then builds its write with the kit's approvedWrite from that proof and
// from its own arguments: web-sessions reads both previews again and clicks confirm only if the
// pages show exactly what the person approved (NotAsAgreed otherwise, with nothing clicked).
// web-sessions cannot know that a person approved: that check is this worker's. Each call goes to
// the website of the marketplace it names (us unless given), and an approved return runs only on
// the website it was approved for.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import type { MaybeDone, Reason } from "./contracts.ts";
import {
  describeReturn,
  getCredits,
  NeedsPerson,
  previewReturn,
  REASONS,
  returnBook,
  UnexpectedAnswer,
} from "./contracts.ts";
import { accountWords, note, service } from "./service.ts";
import type { Marketplace } from "./service.ts";
import { owns } from "./store.ts";
import {
  creditSteps,
  PURCHASE,
  REFUND,
  returnSteps,
  onWebsite,
  websiteNow,
} from "./web.ts";

/** Text compared as a person reads it: case and spacing aside. */
const same = (text: string) =>
  text.replaceAll(/\s+/gu, " ").trim().toLowerCase();

const unexpected = (reason: string) =>
  new UnexpectedAnswer({ reason, service: service.id });

/** Connect keeps the website name fixed when the person renames the app account. */
const websiteFor = (
  account: string | undefined,
  marketplace: Marketplace | undefined
) =>
  Effect.gen(function* finding() {
    const found = yield* service.find(account);
    const store = marketplace ?? "us";
    yield* note({ store });
    const webAccount = found.web_accounts?.audible;
    if (webAccount === undefined) {
      return yield* new NeedsPerson({
        account: found.account,
        fix: `In Connections, choose Audible app account "${found.account}" for the ${store} website. Finish any sign-in in progress or sign in again. Wait for the website to show connected. Keep the app signed in.`,
        site: "audible",
        why: "account_not_found",
      });
    }
    return {
      appAccount: found.account,
      site: yield* websiteNow(),
      store,
      webAccount,
    };
  });

/** One result of a run, in the shape the steps read it. */
const resultOf = <S extends Schema.Top>(
  schema: S,
  value: Schema.Json | undefined,
  what: string
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() =>
      unexpected(`Audible's page did not show ${what} as expected`)
    )
  );

const Purchase = Schema.Struct({
  paid: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
});
const Refund = Schema.Struct({
  amount: Schema.NonEmptyString,
  currency: Schema.NonEmptyString,
});

/** What a return is about, as the person reads it. */
interface Return {
  readonly account: string;
  readonly asin: string;
  readonly marketplace?: Marketplace | undefined;
  readonly paid: string;
  readonly reason: Reason;
  readonly refund: { readonly amount: string; readonly currency: string };
  readonly title: string;
}

/** The line the person approves. */
const lineOf = ({
  account,
  asin,
  marketplace,
  paid,
  reason,
  refund,
  title,
}: Return) =>
  `Return "${title}" (${asin}) to Audible (${marketplace ?? "us"}) from ${accountWords(account)}: it leaves the library, and ${refund.amount} ${refund.currency} comes back (paid: ${paid}; reason: ${REASONS[reason]})`;

export const describeReturnLive = implementDescription(describeReturn, lineOf);

/**
 * The words of the write, the same in the preview and the return. They name only what both calls
 * know before reading a page: the facts the person approves are bound by the previews instead.
 */
const wordsOf = (
  asin: string,
  name: string,
  marketplace: Marketplace,
  reason: Reason
) =>
  `Return ${asin} to Audible (${marketplace}) from account ${name} (reason: ${REASONS[reason]})`;

export const previewReturnLive = implement(
  previewReturn,
  ({ account, asin, marketplace, reason }) =>
    Effect.gen(function* previewing() {
      yield* note({ asin, reason });
      const { appAccount, site, store, webAccount } = yield* websiteFor(
        account,
        marketplace
      );
      const answer = yield* site.run({
        account: webAccount,
        intent: { write: wordsOf(asin, appAccount, store, reason) },
        steps: returnSteps(asin, reason),
        ...onWebsite(store),
      });
      if (answer.stopped !== "preview") {
        return yield* unexpected(
          "the return did not stop before its confirm click"
        );
      }
      const shown = yield* resultOf(
        Purchase,
        answer.results[PURCHASE],
        "the purchase"
      );
      const refund = yield* resultOf(
        Refund,
        answer.results[REFUND],
        "the refund"
      );
      return {
        account: appAccount,
        asin,
        marketplace: store,
        reason,
        refund,
        ...shown,
      };
    })
);

const Confirmation = Schema.Struct({ message: Schema.String });

/**
 * After the confirm click, a run that failed may still have returned the book: the library says
 * whether it did. Gone from it, the return went through; still there, the MaybeDone stands.
 */
const settled = (
  maybe: MaybeDone,
  account: string | undefined,
  marketplace: Marketplace,
  asin: string
) =>
  owns(account, marketplace, asin).pipe(
    Effect.flatMap((still) =>
      still ? Effect.fail(maybe) : Effect.succeed({ message: "" })
    )
  );

export const returnBookLive = implement(returnBook, (input) =>
  Effect.gen(function* returning() {
    const proof = yield* requirePersonApproval(returnBook);
    const { account, asin, marketplace, paid, reason, refund, title } = input;
    yield* note({ asin, reason });
    const { site, store, webAccount } = yield* websiteFor(account, marketplace);
    const steps = returnSteps(asin, reason);
    const intent = yield* site.approvedWrite(proof, {
      account: webAccount,
      shows: { [PURCHASE]: { paid, title }, [REFUND]: refund },
      steps,
      write: wordsOf(asin, account, store, reason),
      ...onWebsite(store),
    });
    const { message } = yield* site
      .run({ account: webAccount, intent, steps, ...onWebsite(store) })
      .pipe(
        Effect.flatMap((answer) =>
          resultOf(Confirmation, answer.results.confirmation, "a confirmation")
        ),
        Effect.catchTag("MaybeDone", (maybe) =>
          settled(maybe, account, store, asin)
        )
      );
    // Audible's confirmation should name what comes back; say so when it names something else.
    const confirmed =
      message !== "" && same(message).includes(same(refund.amount));
    yield* note({ confirmed, returned: true });
    return {
      amount_confirmed: confirmed,
      asin,
      confirmation: message.trim(),
      returned: true as const,
      title,
    };
  })
);

const Balance = Schema.Struct({ balance: Schema.String });

export const getCreditsLive = implement(
  getCredits,
  ({ account, marketplace }) =>
    Effect.gen(function* reading() {
      const { site, store, webAccount } = yield* websiteFor(
        account,
        marketplace
      );
      const answer = yield* site.run({
        account: webAccount,
        intent: "read",
        steps: creditSteps,
        ...onWebsite(store),
      });
      const { balance } = yield* resultOf(
        Balance,
        answer.results.credits,
        "a credit balance"
      );
      const count = /\d+/u.exec(balance)?.[0];
      // An account with none left reads "no credits" there, without a number.
      if (count === undefined && !/\bno\b/iu.test(balance)) {
        return yield* unexpected(
          "the credit balance on its page is not a number"
        );
      }
      const credits = count === undefined ? 0 : Number(count);
      yield* note({ credits });
      return { credits, marketplace: store };
    })
);
