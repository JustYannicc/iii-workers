// Listing drafts, each with the summary of the message it holds.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { listDrafts } from "./contracts.ts";
import { AT_ONCE, Draft, DraftList, ME } from "./google.ts";
import { summaryOf } from "./messages.ts";
import { service } from "./service.ts";

export const listDraftsLive = implement(listDrafts, (input) =>
  Effect.gen(function* list() {
    const found = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `${ME}/drafts`,
        query: {
          maxResults: input.limit ?? 20,
          pageToken: input.page_token,
          q: input.query,
        },
      })
      .pipe(service.as(DraftList));
    const drafts = yield* Effect.forEach(
      found.drafts ?? [],
      (each) =>
        service
          .send({
            account: input.account,
            method: "GET",
            path: `${ME}/drafts/${encodeURIComponent(each.id)}`,
            query: { format: "metadata" },
          })
          .pipe(
            service.as(Draft),
            Effect.map((draft) => ({
              id: draft.id,
              message: summaryOf(draft.message),
            }))
          ),
      { concurrency: AT_ONCE }
    );
    return { drafts, next_page_token: found.nextPageToken ?? null };
  })
);
