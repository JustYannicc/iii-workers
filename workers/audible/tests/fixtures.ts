// What every test shares: the functions on fixed settings with connect standing in, and Audible's
// answers as its API gives them, trimmed to the fields this worker reads.
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { decide, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { Approvals, noApprovals, NotApproved } from "../src/approval.ts";
import type { Request } from "../src/approval.ts";
import { functions, spending } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

export const defaults = {
  bucket: "media",
  checkEveryMinutes: 60,
  eventAttempts: 5,
  maxDownloadMb: 64,
  pageSize: 20,
  prefix: "audible/",
  watchAccounts: [],
  waitSeconds: 20,
};

export const standIn = (
  answer: Parameters<typeof withConnect>[1],
  extra: Layer.Layer<never, never, IIIWorker> = Layer.empty,
  options: Partial<typeof defaults> = {}
) =>
  withConnect(
    Layer.mergeAll(functions, extra).pipe(
      Layer.provide(settings.of({ ...defaults, ...options }))
    ),
    answer,
    { account: { site: "api.audible.de" }, service: service.service }
  );

export const product = (asin: string, extra: Record<string, unknown> = {}) => ({
  asin,
  authors: [{ asin: "B000AUTHOR", name: "Ada Author" }],
  is_buyable: true,
  language: "english",
  merchandising_summary: "<p>A <b>stand-in</b> book &amp; its summary.</p>",
  narrators: [{ name: "Ned Narrator" }],
  plans: [{ plan_name: "US Minerva" }, { plan_name: "SpecialBenefit" }],
  price: {
    credit_price: 1,
    is_credit_price_eligible: true,
    list_price: { base: 24.95, currency_code: "EUR", type: "list" },
    lowest_price: { base: 9.95, currency_code: "EUR", type: "sale" },
  },
  product_images: { "500": "https://images.example.com/cover.jpg" },
  publisher_name: "Stand-in House",
  rating: { overall_distribution: { average_rating: 4.5, num_ratings: 1200 } },
  release_date: "2021-03-04",
  runtime_length_min: 612,
  series: [{ asin: "B0SERIES01", sequence: "2", title: "The Stand-ins" }],
  title: `Book ${asin}`,
  ...extra,
});

/** One request a function asked connect to send. */
export type { Sent } from "connect/testing";

/**
 * A person's approvals as the shared helper will keep them: each for exactly one call's function
 * and arguments, used once. `used` collects what was consumed.
 */
export const recordedApprovals = (allowed: Request[], used: Request[] = []) =>
  Layer.succeed(Approvals, {
    consume: (request) => {
      const key = JSON.stringify([request.function, request.arguments]);
      const index = allowed.findIndex(
        (each) => JSON.stringify([each.function, each.arguments]) === key
      );
      if (index === -1) {
        return Effect.fail(
          new NotApproved({
            reason: "no person approved exactly this call.",
            words: request.words,
          })
        );
      }
      allowed.splice(index, 1);
      used.push(request);
      return Effect.void;
    },
  });

/**
 * Buying and returning, served under the guard, with the rules answering `answer` and the
 * person's approvals as given (none unless given, as on an engine today).
 */
export const spendingWhenRules = (
  answer: "continue" | "deny" | "hold",
  approvals: Layer.Layer<Approvals> = noApprovals,
  why?: { readonly rule: string; readonly reason: string }
) => {
  const { reason, rule } = why ?? {
    reason: `the test's rules answer ${answer}`,
    rule: "test",
  };
  return Layer.mergeAll(
    spending.pipe(Layer.provide(approvals)),
    serve(
      implement(decide, () =>
        Effect.succeed({
          decision: answer,
          evaluated: [`${rule}:${answer}`],
          reason,
          rule,
        })
      )
    )
  );
};
