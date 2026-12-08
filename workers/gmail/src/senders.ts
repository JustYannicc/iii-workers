// Blocking senders with a filter, and unsubscribing by List-Unsubscribe (RFC 2369, RFC 8058).
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { ServiceRefused } from "signalbox-connect/service";

import { prepare } from "./compose.ts";
import { header, ME, Message } from "./google.ts";
import {
  blockSender,
  listBlocked,
  unblockSender,
  unsubscribe,
} from "./sender-contracts.ts";
import { service } from "./service.ts";

const FILTERS = `${ME}/settings/filters`;

const Filter = Schema.Struct({
  action: Schema.optionalKey(
    Schema.Struct({
      addLabelIds: Schema.optionalKey(Schema.Array(Schema.String)),
      removeLabelIds: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
  criteria: Schema.optionalKey(
    Schema.Struct({ from: Schema.optionalKey(Schema.String) })
  ),
  id: Schema.String,
});

const filtersOf = (account: string | undefined) =>
  service.send({ account, method: "GET", path: FILTERS }).pipe(
    service.as(
      Schema.Struct({ filter: Schema.optionalKey(Schema.Array(Filter)) })
    ),
    Effect.map((list) => list.filter ?? [])
  );

// A block is a filter on one address whose action sends mail to Spam (or, where Gmail refuses
// SPAM in a filter, to the trash, as its "Delete it").
const isBlock = (filter: typeof Filter.Type) =>
  filter.criteria?.from !== undefined &&
  (filter.action?.addLabelIds ?? []).some(
    (each) => each === "SPAM" || each === "TRASH"
  );

const createBlock = (
  account: string | undefined,
  address: string,
  to: string
) =>
  service
    .send({
      account,
      body: {
        action: { addLabelIds: [to], removeLabelIds: ["INBOX"] },
        criteria: { from: address },
      },
      method: "POST",
      path: FILTERS,
    })
    .pipe(service.as(Filter));

export const blockSenderLive = implement(blockSender, ({ account, address }) =>
  createBlock(account, address, "SPAM").pipe(
    Effect.catchIf(
      (failure) => failure instanceof ServiceRefused && failure.status === 400,
      () => createBlock(account, address, "TRASH")
    ),
    Effect.map((filter) => ({ address, filter_id: filter.id }))
  )
);

export const listBlockedLive = implement(listBlocked, ({ account }) =>
  filtersOf(account).pipe(
    Effect.map((filters) => ({
      blocked: filters.filter(isBlock).map((each) => ({
        address: each.criteria?.from ?? "",
        filter_id: each.id,
      })),
    }))
  )
);

export const unblockSenderLive = implement(
  unblockSender,
  ({ account, address }) =>
    Effect.gen(function* unblock() {
      const blocks = (yield* filtersOf(account)).filter(
        (each) =>
          isBlock(each) &&
          each.criteria?.from?.toLowerCase() === address.toLowerCase()
      );
      yield* Effect.all(
        blocks.map((each) =>
          service.send({
            account,
            method: "DELETE",
            path: `${FILTERS}/${encodeURIComponent(each.id)}`,
          })
        )
      );
      return { removed: blocks.length };
    })
);

/** The links of a List-Unsubscribe header, each in angle brackets: mailto and https. */
const linksOf = (value: string | null) =>
  [...(value ?? "").matchAll(/<(?<link>[^>]+)>/gu)].map(
    (match) => match.groups?.link ?? ""
  );

export const unsubscribeLive = implement(
  unsubscribe,
  ({ account, message_id }) =>
    Effect.gen(function* leave() {
      const log = yield* EvlogLogger;
      const message = yield* service
        .send({
          account,
          method: "GET",
          path: `${ME}/messages/${encodeURIComponent(message_id)}`,
          query: { format: "metadata" },
        })
        .pipe(service.as(Message));
      const headers = message.payload?.headers ?? [];
      const links = linksOf(header(headers, "List-Unsubscribe"));
      const web = links.find((each) => /^https:/iu.test(each)) ?? null;
      const oneClick = /List-Unsubscribe=One-Click/iu.test(
        header(headers, "List-Unsubscribe-Post") ?? ""
      );
      const mail = links.find((each) => /^mailto:/iu.test(each));
      if (mail !== undefined) {
        const link = new URL(mail);
        const raw = yield* prepare({
          ...(account === undefined ? {} : { account }),
          body: link.searchParams.get("body") ?? "unsubscribe",
          subject: link.searchParams.get("subject") ?? "unsubscribe",
          to: [decodeURIComponent(link.pathname)],
        });
        // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
        yield* service.send({
          account,
          body: raw,
          method: "POST",
          path: `${ME}/messages/send`,
        });
        log.set({ gmail: { unsubscribe: "mailto" } });
        return {
          done: true,
          method: "mailto" as const,
          note: null,
          one_click: oneClick,
          url: web,
        };
      }
      log.set({ gmail: { unsubscribe: web === null ? "none" : "https" } });
      return web === null
        ? {
            done: false,
            method: "none" as const,
            note: "The message names no way to unsubscribe. Block the sender instead (gmail::senders::block).",
            one_click: false,
            url: null,
          }
        : {
            done: false,
            method: "https" as const,
            note: "The sender takes unsubscribes only on its website. This worker does not yet call outside websites; planned route: iii's http worker for a one-click link, the browser worker otherwise. Open url to unsubscribe.",
            one_click: oneClick,
            url: web,
          };
    })
);
