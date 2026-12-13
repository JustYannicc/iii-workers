import { ServiceRefused } from "connect/service";
// Blocking senders with a filter, and unsubscribing by List-Unsubscribe (RFC 2369, RFC 8058).
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { InvalidMessage } from "./compose-contracts.ts";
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
// Exactly what gmail::senders::block makes: one address, its mail out of the inbox into Spam or
// the trash, and nothing else, so a person's own filters are not taken for blocks.
const blockTarget = (filter: typeof Filter.Type): "spam" | "trash" | null => {
  const add = filter.action?.addLabelIds ?? [];
  const remove = filter.action?.removeLabelIds ?? [];
  if (
    filter.criteria?.from === undefined ||
    add.length !== 1 ||
    remove.length !== 1 ||
    remove[0] !== "INBOX"
  ) {
    return null;
  }
  if (add[0] === "SPAM") {
    return "spam";
  }
  return add[0] === "TRASH" ? "trash" : null;
};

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
    Effect.map((filter) => ({ filter, to: "spam" as const })),
    Effect.catchIf(
      (failure) => failure instanceof ServiceRefused && failure.status === 400,
      () =>
        createBlock(account, address, "TRASH").pipe(
          Effect.map((filter) => ({ filter, to: "trash" as const }))
        )
    ),
    Effect.map(({ filter, to }) => ({ address, filter_id: filter.id, to }))
  )
);

export const listBlockedLive = implement(listBlocked, ({ account }) =>
  filtersOf(account).pipe(
    Effect.map((filters) => ({
      blocked: filters.flatMap((each) => {
        const to = blockTarget(each);
        return to === null
          ? []
          : [{ address: each.criteria?.from ?? "", filter_id: each.id, to }];
      }),
    }))
  )
);

export const unblockSenderLive = implement(
  unblockSender,
  ({ account, address }) =>
    Effect.gen(function* unblock() {
      const blocks = (yield* filtersOf(account)).filter(
        (each) =>
          blockTarget(each) !== null &&
          each.criteria?.from?.toLowerCase() === address.toLowerCase()
      );
      yield* Effect.all(
        blocks.map((each) =>
          service.send({
            account,
            method: "DELETE",
            params: { id: each.id },
            path: `${FILTERS}/{id}`,
          })
        )
      );
      return { removed: blocks.length };
    })
);

/** A mailto link's addresses, subject and body (RFC 6068); null when it cannot be read. */
const mailtoOf = (link: string) => {
  try {
    const url = new URL(link);
    const to = url.pathname
      .split(",")
      .map((each) => decodeURIComponent(each).trim())
      .filter((each) => each !== "");
    return to.length === 0
      ? null
      : {
          body: url.searchParams.get("body") ?? "unsubscribe",
          subject: url.searchParams.get("subject") ?? "unsubscribe",
          to,
        };
  } catch {
    return null;
  }
};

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
          params: { message_id },
          path: `${ME}/messages/{message_id}`,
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
        const target = mailtoOf(mail);
        if (target === null) {
          return yield* new InvalidMessage({
            reason:
              "List-Unsubscribe names an email address that cannot be used",
          });
        }
        const raw = yield* prepare({
          ...(account === undefined ? {} : { account }),
          body: target.body,
          subject: target.subject,
          to: target.to,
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
