// What only Audible's website offers, through web-sessions as the account: the credit balance, and
// returning a book. A return is two calls with the same steps (`returnSteps`) and the same words
// (`wordsOf`). The preview reads the purchase, then runs the return up to its preview with the
// words built from what it read, and stops there with nothing clicked; web-sessions binds the
// preview's digest to the page, the steps and those words. The return spends the person's approval
// of exactly its arguments, rebuilds the words from them, and runs again with that digest: a title
// or an amount the person did not see makes other words, and web-sessions refuses (NotAsAgreed)
// before anything is clicked. web-sessions cannot know that a person approved: that check is this
// worker's.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import type { PageChanged, Reason } from "./contracts.ts";
import {
  describeReturn,
  getCredits,
  previewReturn,
  REASONS,
  returnBook,
  UnexpectedAnswer,
} from "./contracts.ts";
import { accountWords, note, service, storeOf } from "./service.ts";
import {
  creditSteps,
  pastCommit,
  PREVIEW,
  purchaseSteps,
  returnSteps,
  websiteOf,
} from "./web.ts";

const accountOf = (account: string | undefined) =>
  account === undefined ? {} : { account };

/** Text compared as a person reads it: case and spacing aside. */
const same = (text: string) =>
  text.replaceAll(/\s+/gu, " ").trim().toLowerCase();

const unexpected = (reason: string) =>
  new UnexpectedAnswer({ reason, service: service.id });

/** The account's store, and that store's website. */
const websiteFor = (account: string | undefined) =>
  Effect.gen(function* finding() {
    const found = yield* service.find(account);
    const store = storeOf(found.site);
    yield* note({ store });
    return { site: yield* websiteOf(store), store };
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

/** What a return is about, as the person reads it. */
interface Return {
  readonly account?: string | undefined;
  readonly asin: string;
  readonly paid: string;
  readonly reason: Reason;
  readonly title: string;
}

/** The line the person reads, and the words web-sessions binds the preview to. */
const wordsOf = ({ account, asin, paid, reason, title }: Return) =>
  `Return "${title}" (${asin}) to Audible from ${accountWords(account)}: it leaves the library, and ${paid} comes back (reason: ${REASONS[reason]})`;

export const describeReturnLive = implementDescription(describeReturn, wordsOf);

export const previewReturnLive = implement(
  previewReturn,
  ({ account, asin, reason }) =>
    Effect.gen(function* previewing() {
      yield* note({ asin, reason });
      const { site } = yield* websiteFor(account);
      const read = yield* site.run({
        ...accountOf(account),
        intent: "read",
        steps: purchaseSteps(asin),
      });
      const shown = yield* resultOf(
        Purchase,
        read.results[PREVIEW],
        "the purchase"
      );
      const answer = yield* site.run({
        ...accountOf(account),
        // Still on web-sessions' old path (its list in check:worker): see its README's Writes.
        intent: {
          legacy: true,
          write: wordsOf({ account, asin, reason, ...shown }),
        },
        steps: returnSteps(asin, reason),
      });
      const preview = answer.previews?.[PREVIEW];
      if (answer.stopped !== "preview" || preview === undefined) {
        return yield* unexpected("the return did not stop at its preview");
      }
      // The words were built from the first read: the preview must show the same purchase.
      const again = yield* resultOf(
        Purchase,
        answer.results[PREVIEW],
        "the purchase"
      );
      if (again.title !== shown.title || again.paid !== shown.paid) {
        return yield* unexpected(
          "the purchase changed on the page while it was previewed; preview again"
        );
      }
      return { asin, preview, reason, ...shown };
    })
);

const Confirmation = Schema.Struct({ message: Schema.String });

export const returnBookLive = implement(returnBook, (input) =>
  Effect.gen(function* returning() {
    const proof = yield* requirePersonApproval(returnBook);
    const { account, asin, paid, preview, reason, title } = input;
    yield* note({ asin, reason });
    const { site } = yield* websiteFor(account);
    const steps = returnSteps(asin, reason);
    const answer = yield* site
      .run({
        ...accountOf(account),
        intent: {
          approved: { [PREVIEW]: preview },
          legacy: true,
          proof,
          write: wordsOf(input),
        },
        steps,
      })
      .pipe(
        // A page that did not look as expected after the confirm click: the book may be returned.
        Effect.catchTag("PageChanged", (changed) =>
          Effect.fail<PageChanged | UnexpectedAnswer>(
            pastCommit(steps, changed.step)
              ? unexpected(
                  `the return was confirmed, but ${changed.message}: it may have gone through; check the library`
                )
              : changed
          )
        )
      );
    if (answer.stopped !== undefined) {
      return yield* unexpected("the return stopped before it was confirmed");
    }
    // Past the confirm click: the return may have gone through even when its page is unreadable.
    const { message } = yield* resultOf(
      Confirmation,
      answer.results.confirmation,
      "a confirmation"
    );
    // Audible's confirmation should name what comes back; say so when it names something else.
    const confirmed = same(message).includes(same(paid));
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

export const getCreditsLive = implement(getCredits, ({ account }) =>
  Effect.gen(function* reading() {
    const { site, store } = yield* websiteFor(account);
    const answer = yield* site.run({
      ...accountOf(account),
      intent: "read",
      steps: creditSteps,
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
