// What is attached to a card. Adding a link and removing one wait for the person's approval, then
// check the card or attachment is the one they read about; on a board only the person can see
// a link goes on without asking.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  asAsked,
  isAttachment,
  isCard,
  isSeenBy,
  seenByNow,
} from "./approved.ts";
import { AsksFirst } from "./asks-first.ts";
import {
  Attachment,
  createAttachment,
  createOwnAttachment,
  deleteAttachment,
  describeCreateAttachment,
  describeDeleteAttachment,
  fieldsOf,
  listAttachments,
} from "./contracts.ts";
import { cardOf } from "./lines.ts";
import { note, service } from "./service.ts";
import { SEERS, seenBy } from "./visibility.ts";
import { boardOfCard, isAloneOn } from "./who.ts";
import { fitted, quoted } from "./words.ts";

export const listAttachmentsLive = implement(
  listAttachments,
  ({ account, card_id }) =>
    note({ card_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          params: { card: card_id },
          path: "/1/cards/{card}/attachments",
          query: { fields: fieldsOf(Attachment) },
        })
      ),
      service.as(Schema.Array(Attachment)),
      Effect.tap((attachments) => note({ attachments: attachments.length })),
      Effect.map((attachments) => ({ attachments }))
    )
);

// Trello's reference shows a new attachment inside a list, while everything else it makes comes
// back by itself: either is read.
const Added = Schema.Union([Attachment, Schema.Array(Attachment)]);

/** An address in one form, so the closing slash a bare site gets is no difference. */
const addressOf = (url: string) => URL.parse(url)?.href ?? url;

/** Attaches the link and holds Trello's answer to it. */
const attach = Effect.fnUntraced(function* attach({
  account,
  card_id,
  name,
  url,
}: typeof createOwnAttachment.input.Type) {
  const answer = yield* service
    .send({
      account,
      body: given({ name, url }),
      method: "POST",
      params: { card: card_id },
      path: "/1/cards/{card}/attachments",
    })
    .pipe(service.as(Added));
  const added = "id" in answer ? answer : answer.at(-1);
  if (added === undefined) {
    return yield* new UnexpectedAnswer({
      reason: "Trello answered a new attachment with nothing.",
      service: "Trello",
    });
  }
  yield* asAsked(
    "attachment",
    added.id,
    {
      address: [addressOf(url), addressOf(added.url)],
      name: [name, added.name],
    },
    "made"
  );
  return added;
});

export const createAttachmentLive = implement(
  createAttachment,
  ({ board_name, card_name, to_public_board, to_workspace_board, ...link }) =>
    Effect.gen(function* attaching() {
      yield* requirePersonApproval(createAttachment);
      yield* note({ card_id: link.card_id });
      const { idBoard } = yield* isCard({ ...link, board_name, card_name });
      yield* isSeenBy(
        link.account,
        idBoard,
        seenBy({ to_public_board, to_workspace_board })
      );
      return yield* attach(link);
    })
);

export const createOwnAttachmentLive = implement(createOwnAttachment, (link) =>
  Effect.gen(function* attaching() {
    const { account, card_id } = link;
    yield* note({ card_id });
    const board = yield* boardOfCard(account, card_id);
    const level = yield* seenByNow(account, board);
    // Trello's reference calls a board its members alone see private in one place, board in another.
    const isPrivate = level === "private" || level === "board";
    if (!isPrivate || !(yield* isAloneOn(account, board))) {
      return yield* new AsksFirst({
        function_id: createAttachment.id,
        id: card_id,
        reason: "shared_board",
      });
    }
    return yield* attach(link);
  })
);

export const deleteAttachmentLive = implement(
  deleteAttachment,
  ({ id, name_now, ...card }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteAttachment);
      yield* note({ card_id: card.card_id });
      yield* isAttachment({ ...card, id, name: name_now });
      yield* service.send({
        account: card.account,
        method: "DELETE",
        params: { attachment: id, card: card.card_id },
        path: "/1/cards/{card}/attachments/{attachment}",
      });
      return { id };
    })
);

export const describeCreateAttachmentLive = implementDescription(
  describeCreateAttachment,
  ({ account, name, url, ...card }: typeof createAttachment.input.Type) =>
    fitted(
      (most) =>
        `Attach the link ${quoted(url, most)}${name === undefined ? "" : `, called ${quoted(name, most)},`} to ${cardOf(card, most)}: ${SEERS[seenBy(card)]} can then see it`,
      account,
      card.card_id
    )
);

export const describeDeleteAttachmentLive = implementDescription(
  describeDeleteAttachment,
  ({ account, id, name_now, ...card }: typeof deleteAttachment.input.Type) =>
    fitted(
      (most) =>
        `Remove the attachment ${quoted(name_now, most)} from ${cardOf(card, most)} for good, for everyone on the board`,
      account,
      id
    )
);

export const attachmentsLive = [
  listAttachmentsLive,
  createAttachmentLive,
  createOwnAttachmentLive,
  deleteAttachmentLive,
  describeCreateAttachmentLive,
  describeDeleteAttachmentLive,
] as const;
