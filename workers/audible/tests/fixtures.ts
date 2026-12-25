// What every test shares: the functions on fixed settings with connect standing in, and Audible's
// answers as its API gives them, trimmed to the fields this worker reads.
import { withConnect } from "connect/testing";
import type { StandInOptions } from "connect/testing";
import { Effect, Layer } from "effect";
import { decide, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { GateStandIn } from "person-approval/testing";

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
  reachHours: 24,
  watchAccounts: [],
  waitSeconds: 20,
};

/**
 * approval-gate with receipts, standing in: a person's allow leaves one for exactly the arguments
 * of one call, as the gate keeps it.
 */
export const gate = new GateStandIn();

/** The session a held call came from, as the agent harness stamps it. */
export const fromSession = { metadata: { __harness_session: "s_1" } };

// A call made from a test stands for the agent harness releasing a held call.
export const standIn = (
  answer: Parameters<typeof withConnect>[1],
  extra: Layer.Layer<never, never, IIIWorker> = Layer.empty,
  options: Partial<typeof defaults> = {},
  connect: Pick<StandInOptions, "account" | "intercept" | "onEvent"> = {}
) =>
  withConnect(
    Layer.mergeAll(functions, serve(gate.consume), extra).pipe(
      Layer.provide(settings.of({ ...defaults, ...options }))
    ),
    answer,
    {
      caller: { worker: "harness" },
      service: service.service,
      ...connect,
    }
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

/** What the guard serves (the account changes that refuse today), with the rules answering `answer`. */
export const spendingWhenRules = (answer: "continue" | "deny" | "hold") =>
  Layer.mergeAll(
    spending,
    serve(
      implement(decide, () =>
        Effect.succeed({
          decision: answer,
          evaluated: [`test:${answer}`],
          reason: `the test's rules answer ${answer}`,
          rule: "test",
        })
      )
    )
  );

/** The call was refused for want of a person's approval, for this reason; nothing was done. */
export const refusedForApproval = (
  result: { readonly _tag: string; readonly failure?: unknown },
  reason: NeedsPersonApproval["reason"]
) =>
  result._tag === "Failure" &&
  result.failure instanceof NeedsPersonApproval &&
  result.failure.reason === reason;
