// What is attached to a card. Adding a link and removing one wait for the person's approval, then
// check the card or attachment is the one they read about.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { asAccount, isAttachment, isCard, quoted } from "./approved.ts";
import {
  Attachment,
  createAttachment,
  deleteAttachment,
  describeCreateAttachment,
  describeDeleteAttachment,
  fieldsOf,
  listAttachments,
} from "./contracts.ts";
import { note, service } from "./service.ts";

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

export const createAttachmentLive = implement(
  createAttachment,
  ({ account, card_id, card_name, name, url }) =>
    Effect.gen(function* attaching() {
      yield* requirePersonApproval(createAttachment);
      yield* note({ card_id });
      yield* isCard({ account, id: card_id, name: card_name });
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
      return (
        added ??
        (yield* new UnexpectedAnswer({
          reason: "Trello answered a new attachment with nothing.",
          service: "Trello",
        }))
      );
    })
);

export const deleteAttachmentLive = implement(
  deleteAttachment,
  ({ account, card_id, id, name_now }) =>
    Effect.gen(function* deleting() {
      yield* requirePersonApproval(deleteAttachment);
      yield* note({ card_id });
      yield* isAttachment({ account, card: card_id, id, name: name_now });
      yield* service.send({
        account,
        method: "DELETE",
        params: { attachment: id, card: card_id },
        path: "/1/cards/{card}/attachments/{attachment}",
      });
      return { id };
    })
);

export const describeCreateAttachmentLive = implementDescription(
  describeCreateAttachment,
  ({
    account,
    card_id,
    card_name,
    name,
    url,
  }: typeof createAttachment.input.Type) =>
    `Attach the link ${url}${name === undefined ? "" : `, called ${quoted(name)},`} to the Trello card ${quoted(card_name)} (${card_id}), as ${asAccount(account)}`
);

export const describeDeleteAttachmentLive = implementDescription(
  describeDeleteAttachment,
  ({ account, card_id, name_now }: typeof deleteAttachment.input.Type) =>
    `Remove the attachment ${quoted(name_now)} from Trello card ${card_id} for good, as ${asAccount(account)}, for everyone on the board`
);

export const attachmentsLive = [
  listAttachmentsLive,
  createAttachmentLive,
  deleteAttachmentLive,
  describeCreateAttachmentLive,
  describeDeleteAttachmentLive,
] as const;
