import { ServiceRefused } from "connect/service";
// Blocking senders with a filter, and unsubscribing by List-Unsubscribe (RFC 2369, RFC 8058).
import { Effect, Equal } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo } from "./asks.ts";
import { prepare } from "./compose.ts";
import { filtersOf, GmailFilter } from "./filters.ts";
import { header, ME, Message } from "./google.ts";
import { addressesIn } from "./mime.ts";
import { outcomeOf, outcomesIn } from "./outcomes.ts";
import {
  blockSender,
  describeUnsubscribe,
  howToUnsubscribe,
  listBlocked,
  unblockSender,
  unsubscribe,
} from "./sender-contracts.ts";
import { service } from "./service.ts";
import { unsubscribeLine } from "./setting-lines.ts";
import { describing, takesAll } from "./takes.ts";

const FILTERS = `${ME}/settings/filters`;

// A block is a filter on one address whose action sends mail to Spam (or, where Gmail refuses
// SPAM in a filter, to the trash, as its "Delete it").
// Exactly what gmail::senders::block makes: one address, its mail out of the inbox into Spam or
// the trash, and nothing else, so a person's own filters are not taken for blocks.
const blockTarget = (filter: GmailFilter): "spam" | "trash" | null => {
  const add = filter.action?.addLabelIds ?? [];
  const remove = filter.action?.removeLabelIds ?? [];
  if (
    filter.criteria?.from === undefined ||
    filter.action?.forward !== undefined ||
    Object.values(filter.criteria).filter((each) => each !== undefined)
      .length !== 1 ||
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

const blocksIn = (filters: readonly GmailFilter[]) =>
  filters.flatMap((each) => {
    const to = blockTarget(each);
    return to === null
      ? []
      : [{ address: each.criteria?.from ?? "", filter_id: each.id, to }];
  });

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
    .pipe(service.as(GmailFilter));

export const blockSenderLive = implement(blockSender, (input) =>
  Effect.gen(function* block() {
    yield* takesAll(blockSender, input);
    const { account, address } = input;
    return yield* createBlock(account, address, "SPAM").pipe(
      Effect.map((filter) => ({ filter, to: "spam" as const })),
      Effect.catchIf(
        (failure) =>
          failure instanceof ServiceRefused && failure.status === 400,
        () =>
          createBlock(account, address, "TRASH").pipe(
            Effect.map((filter) => ({ filter, to: "trash" as const }))
          )
      ),
      Effect.map(({ filter, to }) => ({ address, filter_id: filter.id, to }))
    );
  })
);

export const listBlockedLive = implement(listBlocked, ({ account }) =>
  filtersOf(account).pipe(
    Effect.map((filters) => ({ blocked: blocksIn(filters) }))
  )
);

export const unblockSenderLive = implement(unblockSender, (input) =>
  Effect.gen(function* unblock() {
    yield* takesAll(unblockSender, input);
    const { account, address } = input;
    const before = blocksIn(yield* filtersOf(account)).filter(
      (each) => each.address.toLowerCase() === address.toLowerCase()
    );
    const { changed, not_changed, unknown } = yield* outcomesIn(
      yield* Effect.all(
        before.map(({ filter_id: id }) =>
          outcomeOf(
            id,
            service.send({
              account,
              method: "DELETE",
              params: { id },
              path: `${FILTERS}/{id}`,
            })
          )
        )
      )
    );
    return { before, not_changed, removed: changed, unknown };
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

/** What a message says of leaving its list. */
const waysOut = Effect.fnUntraced(function* waysOut(
  account: string | undefined,
  message_id: string
) {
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
  const target = links
    .filter((each) => /^mailto:/iu.test(each))
    .map(mailtoOf)
    .find((each) => each !== null);
  return {
    mail:
      target === undefined
        ? null
        : {
            ...target,
            from: addressesIn(header(headers, "From")).join(", ") || null,
          },
    one_click: /List-Unsubscribe=One-Click/iu.test(
      header(headers, "List-Unsubscribe-Post") ?? ""
    ),
    url: links.find((each) => /^https:/iu.test(each)) ?? null,
  };
});

export const howToUnsubscribeLive = implement(
  howToUnsubscribe,
  ({ account, message_id }) => waysOut(account, message_id)
);

export const unsubscribeLive = implement(unsubscribe, (input) =>
  Effect.gen(function* leave() {
    yield* requirePersonApproval(unsubscribe);
    yield* takesAll(unsubscribe, input);
    const { account, body, from, message_id, subject, to } = input;
    const { mail } = yield* waysOut(account, message_id);
    yield* heldTo(
      "other_unsubscribe",
      Equal.equals(mail, { body, from, subject, to })
    );
    const raw = yield* prepare({
      ...(account === undefined ? {} : { account }),
      body,
      subject,
      to,
    });
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
    const sent = yield* service
      .send({
        account,
        body: raw,
        method: "POST",
        path: `${ME}/messages/send`,
      })
      .pipe(service.as(Message));
    return {
      id: sent.id,
      label_ids: sent.labelIds ?? [],
      thread_id: sent.threadId,
    };
  })
);

export const senderFunctions = [
  blockSenderLive,
  listBlockedLive,
  unblockSenderLive,
  howToUnsubscribeLive,
  unsubscribeLive,
  describing(describeUnsubscribe, unsubscribeLine),
] as const;
