// Tickets opened, changed and answered, once the person approved exactly that call and while the
// ticket is the one they read.
import { given } from "connect/service";
import { Clock, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  areIncidents,
  areNamed,
  heldTo,
  isTicket,
  notFound,
  peopleOf,
  sameSet,
} from "./held.ts";
import type { RawTicket } from "./raw.ts";
import {
  attachmentOf,
  OneTicket,
  RawAttachment,
  ticketAt,
  ticketOf,
} from "./raw.ts";
import { service } from "./service.ts";
import {
  createComment,
  createTicket,
  updateTicket,
} from "./ticket-change-contracts.ts";
import { createUpload } from "./upload-contracts.ts";

/** The custom fields as Zendesk takes them: their titles are for the person. */
const valuesOf = (fields: typeof createTicket.input.Type.custom_fields) =>
  fields?.map(({ id, value }) => ({ id, value }));

export const createTicketLive = implement(createTicket, (input) =>
  Effect.gen(function* createTicketHandler() {
    yield* requirePersonApproval(createTicket);
    const log = yield* EvlogLogger;
    yield* areNamed(input);
    const { requester } = input;
    if (requester !== undefined && "id" in requester) {
      const [now = ""] = yield* peopleOf(input.account, "ticket", [
        requester.id,
      ]);
      yield* heldTo(
        "ticket",
        now.toLowerCase() === requester.called.toLowerCase()
      );
    }
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            assignee_id: input.assignee_id,
            comment: { body: input.body, public: input.public ?? true },
            custom_fields: valuesOf(input.custom_fields),
            group_id: input.group_id,
            priority: input.priority,
            // An id names a user Zendesk has; an email address finds or adds one.
            requester:
              requester !== undefined && "email" in requester
                ? requester
                : undefined,
            requester_id:
              requester !== undefined && "id" in requester
                ? requester.id
                : undefined,
            status: input.status,
            subject: input.subject,
            tags: input.tags,
            type: input.type,
          }),
        },
        method: "POST",
        path: "/api/v2/tickets.json",
      })
      .pipe(service.as(OneTicket));
    log.set({ zendesk: { ticket: ticket.id } });
    return ticketOf(ticket);
  })
);

const isTexts = Schema.is(Schema.Array(Schema.String));

/** A field that holds several options holds the ones the person read: a new list takes their place. */
const areTheirOptions = (
  fields: typeof updateTicket.input.Type.custom_fields,
  held: typeof RawTicket.Type.custom_fields
) =>
  Effect.forEach(
    fields ?? [],
    ({ id, value, value_now: now = [] }) => {
      const there = held?.find((one) => one.id === id)?.value;
      if (isTexts(there)) {
        return heldTo("ticket field", sameSet(now, there));
      }
      // Left out, or a list of something else: nobody can say what is cleared, or what a new list takes
      // the place of.
      return Array.isArray(there) ||
        (there === undefined && (value === null || isTexts(value)))
        ? notFound("ticket field")
        : heldTo("ticket field", now.length === 0);
    },
    { discard: true }
  );

export const updateTicketLive = implement(updateTicket, (input) =>
  Effect.gen(function* updateTicketHandler() {
    yield* requirePersonApproval(updateTicket);
    const log = yield* EvlogLogger;
    log.set({ zendesk: { ticket: input.id } });
    const before = yield* isTicket(input.id, input);
    yield* heldTo(
      "ticket",
      input.updated_at === undefined || input.updated_at === before.updated_at
    );
    yield* areIncidents(input, before, input.status === "solved");
    yield* areNamed(input);
    yield* areTheirOptions(input.custom_fields, before.custom_fields);
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            additional_tags: input.add_tags,
            assignee_id: input.assignee_id,
            custom_fields: valuesOf(input.custom_fields),
            due_at: input.due_at,
            group_id: input.group_id,
            priority: input.priority,
            remove_tags: input.remove_tags,
            // Refused (409) if anybody changed the ticket since it was read above.
            safe_update: true,
            status: input.status,
            subject: input.subject,
            type: input.type,
            updated_stamp: before.updated_at,
          }),
        },
        method: "PUT",
        ...ticketAt(input.id),
      })
      .pipe(service.as(OneTicket));
    return { ...ticketOf(ticket), before: ticketOf(before) };
  })
);

/**
 * What each file was uploaded as, by its token: Zendesk does not say it again. Kept in this process
 * alone, since a token opens its file; after a restart the file is uploaded again.
 */
const uploaded = new Map<
  string,
  { readonly at: number; readonly name: string }
>();
/** Zendesk takes a token for 60 minutes. */
const UPLOAD_LASTS = 3_600_000;

export const createCommentLive = implement(createComment, (input) =>
  Effect.gen(function* createCommentHandler() {
    yield* requirePersonApproval(createComment);
    const log = yield* EvlogLogger;
    log.set({ zendesk: { public: input.public, ticket: input.ticket_id } });
    const at = yield* Clock.currentTimeMillis;
    yield* Effect.forEach(
      input.uploads ?? [],
      ({ file_name: name, upload }) => {
        const known = uploaded.get(upload);
        return known === undefined || at - known.at > UPLOAD_LASTS
          ? notFound("file")
          : heldTo("file", known.name === name);
      },
      { discard: true }
    );
    const now = yield* isTicket(input.ticket_id, input);
    yield* areIncidents(input, now, input.status === "solved");
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            comment: given({
              body: input.body,
              public: input.public,
              uploads: input.uploads?.map(({ upload }) => upload),
            }),
            // Refused (409) if anybody changed the ticket since it was read above.
            safe_update: true,
            status: input.status,
            updated_stamp: now.updated_at,
          }),
        },
        method: "PUT",
        ...ticketAt(input.ticket_id),
      })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);

const Upload = Schema.Struct({
  upload: Schema.Struct({ attachment: RawAttachment, token: Schema.String }),
});

export const createUploadLive = implement(createUpload, (input) =>
  Effect.gen(function* createUploadHandler() {
    yield* requirePersonApproval(createUpload);
    const log = yield* EvlogLogger;
    const { upload } = yield* service
      .send({
        account: input.account,
        bytes: { base64: input.base64, content_type: input.content_type },
        method: "POST",
        path: "/api/v2/uploads.json",
        query: { filename: input.file_name },
      })
      .pipe(service.as(Upload));
    log.set({ zendesk: { attachment: upload.attachment.id } });
    const attachment = attachmentOf(upload.attachment);
    const name =
      attachment.file_name === "" ? input.file_name : attachment.file_name;
    const at = yield* Clock.currentTimeMillis;
    for (const [token, file] of uploaded) {
      if (at - file.at > UPLOAD_LASTS) {
        uploaded.delete(token);
      }
    }
    uploaded.set(upload.token, { at, name });
    return {
      attachment: { ...attachment, file_name: name },
      token: upload.token,
    };
  })
);
