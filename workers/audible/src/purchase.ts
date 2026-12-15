// Buying a title. Audible's order endpoint places the order at once, with no quote to confirm
// first, so the input names the title and the cost, and the person approves exactly that in
// approval-gate. The handler spends that approval first (person-approval), then reads the title
// from the catalogue and the library again and orders nothing on any difference: a price that
// moved, or a call no person approved, spends nothing.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { toPrice } from "./answers.ts";
import { buyBook, CannotBuy, describeBuy, PriceChanged } from "./contracts.ts";
import type { Payment, Price } from "./contracts.ts";
import { accountWords, at, note, service } from "./service.ts";
import { owns, productOf } from "./store.ts";

const same = (a: string, b: string) =>
  a.normalize("NFC").replaceAll(/\s+/gu, " ").trim() ===
  b.normalize("NFC").replaceAll(/\s+/gu, " ").trim();

const Placed = Schema.Struct({
  order_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  orders: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          order_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
        })
      )
    )
  ),
});

/** Refuse when what Audible asks for the title now is not what the person approved. */
const checkCost = (
  asin: string,
  title: string,
  price: Price | null,
  pay: typeof Payment.Type
): Effect.Effect<void, CannotBuy | PriceChanged> => {
  if (pay.with === "credit") {
    if (price?.credits === null || price?.credits === undefined) {
      return Effect.fail(
        new CannotBuy({ asin, reason: `a credit cannot buy ${title}` })
      );
    }
    if (price.credits !== pay.credits) {
      return Effect.fail(
        new PriceChanged({
          asin,
          reason: `it costs ${price.credits} credits, not ${pay.credits}`,
        })
      );
    }
    return Effect.void;
  }
  const now = price?.lowest;
  if (now === null || now === undefined) {
    return Effect.fail(
      new CannotBuy({ asin, reason: `${title} has no price for this account` })
    );
  }
  if (
    now.currency !== pay.price.currency ||
    Math.abs(now.amount - pay.price.amount) > 0.001
  ) {
    return Effect.fail(
      new PriceChanged({
        asin,
        reason: `it costs ${now.amount} ${now.currency}, not ${pay.price.amount} ${pay.price.currency}`,
      })
    );
  }
  return Effect.void;
};

export const buyBookLive = implement(
  buyBook,
  ({ account, asin, marketplace, pay, title }) =>
    Effect.gen(function* buying() {
      yield* requirePersonApproval(buyBook);
      yield* note({ asin, marketplace, pay: pay.with });
      const [product, owned] = yield* Effect.all(
        [
          productOf(account, marketplace, asin),
          owns(account, marketplace, asin),
        ],
        { concurrency: 2 }
      );
      if (!same(product.title, title)) {
        return yield* new PriceChanged({
          asin,
          reason: `the title is ${JSON.stringify(product.title)}, not ${JSON.stringify(title)}`,
        });
      }
      if (owned) {
        return yield* new CannotBuy({
          asin,
          reason: `${product.title} is already in the library`,
        });
      }
      if (product.is_buyable === false) {
        return yield* new CannotBuy({
          asin,
          reason: `Audible does not sell ${product.title} to this account`,
        });
      }
      yield* checkCost(asin, product.title, toPrice(product), pay);
      // The body's flag is text, as Audible's apps send it: "true" spends a credit, "false" charges
      // the card on the account.
      const placed = yield* service
        .send({
          account,
          body: {
            asin,
            audiblecreditapplied: pay.with === "credit" ? "true" : "false",
          },
          method: "POST",
          path: "/1.0/orders",
          ...at(marketplace),
        })
        .pipe(
          service.as(Placed),
          Effect.catchTag("ServiceRefused", (refused) =>
            Effect.fail<CannotBuy | typeof refused>(
              refused.status >= 400 && refused.status < 500
                ? new CannotBuy({
                    asin,
                    reason: `Audible refused the order (HTTP ${refused.status}): ${refused.reason}`,
                  })
                : refused
            )
          )
        );
      const orderId =
        placed.order_id ?? placed.orders?.[0]?.order_id ?? undefined;
      yield* note({ bought: true, order: orderId ?? "" });
      return {
        asin,
        marketplace: marketplace ?? ("us" as const),
        paid: pay,
        title: product.title,
        ...(orderId !== undefined && orderId !== ""
          ? { order_id: orderId }
          : {}),
      };
    })
);

const costOf = (pay: typeof Payment.Type) =>
  pay.with === "credit"
    ? `${pay.credits} ${pay.credits === 1 ? "credit" : "credits"}`
    : `${pay.price.amount.toFixed(2)} ${pay.price.currency} on the card on the account`;

export const describeBuyLive = implementDescription(
  describeBuy,
  ({ account, marketplace, pay, title }: typeof buyBook.input.Type) =>
    `Buy "${title}" on Audible (${marketplace ?? "us"}), ${accountWords(account)}, for ${costOf(pay)}`
);
