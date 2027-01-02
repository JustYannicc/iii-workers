// Only the completion flag and the time Trello changed the card are needed.
import { Effect, Schema } from "effect";
import { quotaPerAccount, watching } from "iii-effect-adapters/watch";
import type { Seen } from "iii-effect-adapters/watch";
import { ownerOf } from "removed-accounts";

import { cardWatch } from "./card-watch-contracts.ts";
import type { CardState, WatchedCard } from "./card-watch-contracts.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { Card, fieldsOf } from "./shapes.ts";

const Completion = Schema.Struct({
  dateLastActivity: Card.fields.dateLastActivity,
  dueComplete: Card.fields.dueComplete,
});

const lookAtCard = (
  { account, card_id }: typeof WatchedCard.Type,
  before: Seen<typeof CardState.Type> | undefined
) =>
  service
    .send({
      account,
      method: "GET",
      params: { id: card_id },
      path: "/1/cards/{id}",
      query: { fields: fieldsOf(Completion) },
    })
    .pipe(
      service.as(Completion),
      Effect.map(
        ({ dateLastActivity, dueComplete }): Seen<typeof CardState.Type> => ({
          snapshot: {
            account: account ?? "",
            card_id,
            state: dueComplete ? "done" : "open",
          },
          version: dateLastActivity,
        })
      ),
      Effect.catchIf(
        (refused) =>
          refused._tag === "ServiceRefused" && refused.status === 404,
        (refused) =>
          before === undefined
            ? Effect.fail(refused)
            : Effect.succeed({
                snapshot: { ...before.snapshot, state: "gone" as const },
                version: "gone",
              })
      )
    );

export const cardWatching = watching({
  contract: cardWatch,
  done: ({ state }) => (state === "open" ? undefined : state),
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  look: lookAtCard,
  news: () => [],
  quota: quotaPerAccount(),
  withAccount: (thing) =>
    service.find(thing.account).pipe(
      Effect.map((found) => ({
        owner: ownerOf(found),
        thing: { ...thing, account: found.account },
      }))
    ),
});
