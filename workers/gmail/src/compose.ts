// Drafts: a message composed from the caller's fields (and, for a reply, from the
// message replied to), built into RFC 5322 here and handed to Gmail as `raw`.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { ServiceRefused } from "signalbox-connect/service";

import { htmlToText } from "./body.ts";
import {
  createDraft,
  deleteDraft,
  DraftNotFound,
  InvalidMessage,
  MOST_RAW_BYTES,
  sendDraft,
  TooLarge,
} from "./compose-contracts.ts";
import type { Compose } from "./compose-contracts.ts";
import { Draft, header, ME, Message, SendAsList } from "./google.ts";
import type { SendAs } from "./google.ts";
import {
  compose,
  parseAddress,
  splitAddresses,
  UnbuildableError,
} from "./mime.ts";
import type { Address } from "./mime.ts";
import { service } from "./service.ts";

// A reason names the field, never what it holds: a failure's message lands on the wide event.
const invalid = (reason: string) => new InvalidMessage({ reason });

const addresses = (field: string, written: readonly string[] | undefined) =>
  Effect.all(
    (written ?? []).map((each, index) => {
      const address = parseAddress(each);
      return address === null
        ? Effect.fail(invalid(`${field}[${index}] is not an email address`))
        : Effect.succeed(address);
    })
  );

const sendAsOf = (account: string | undefined) =>
  service.send({ account, method: "GET", path: `${ME}/settings/sendAs` }).pipe(
    service.as(SendAsList),
    Effect.map((list) => list.sendAs ?? [])
  );

/** Addresses of a header such as To or Cc, the ones that are not addresses dropped. */
const listed = (value: string | null): Address[] =>
  splitAddresses(value ?? "").flatMap((each) => {
    const address = parseAddress(each);
    return address === null ? [] : [address];
  });

const without = (list: readonly Address[], drop: ReadonlySet<string>) => {
  const seen = new Set(drop);
  return list.filter((each) => {
    const key = each.email.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

const mayUse = (alias: SendAs) =>
  alias.isPrimary === true || alias.verificationStatus === "accepted";

const addressOf = (alias: SendAs, name?: string | null): Address => {
  const shown = name ?? alias.displayName ?? "";
  return { email: alias.sendAsEmail, name: shown === "" ? null : shown };
};

/** The reply's recipients, subject and threading, from the message replied to. */
const replyTo = (
  account: string | undefined,
  id: string,
  all: boolean,
  own: readonly SendAs[]
) =>
  Effect.gen(function* reply() {
    const original = yield* service
      .send({
        account,
        method: "GET",
        path: `${ME}/messages/${encodeURIComponent(id)}`,
        query: { format: "metadata" },
      })
      .pipe(service.as(Message));
    const headers = original.payload?.headers ?? [];
    const mine = new Set(own.map((each) => each.sendAsEmail.toLowerCase()));
    const sender = listed(header(headers, "From"));
    const fromMe = sender.some((each) => mine.has(each.email.toLowerCase()));
    const to = listed(header(headers, "To"));
    // A reply to one's own message goes to whom it was sent; any other to its Reply-To or sender.
    const answer = fromMe
      ? to
      : listed(header(headers, "Reply-To") ?? header(headers, "From"));
    const others = all ? [...answer, ...(fromMe ? [] : to)] : answer;
    const recipients = without(others, mine);
    const primary = recipients.length > 0 ? recipients : sender;
    const cc = all
      ? without(
          listed(header(headers, "Cc")),
          new Set([...mine, ...primary.map((each) => each.email.toLowerCase())])
        )
      : [];
    // Reply from the alias the message was sent to, as Gmail does; the default needs no From.
    const received = new Set(
      [...to, ...listed(header(headers, "Cc"))].map((each) =>
        each.email.toLowerCase()
      )
    );
    const alias = fromMe
      ? undefined
      : own.find(
          (each) =>
            mayUse(each) &&
            each.isDefault !== true &&
            received.has(each.sendAsEmail.toLowerCase())
        );
    const messageId = header(headers, "Message-ID");
    const subject = header(headers, "Subject") ?? "";
    const references = [
      ...(header(headers, "References") ?? "")
        .split(/\s+/u)
        .filter((each) => each !== ""),
      ...(messageId === null ? [] : [messageId]),
    ];
    return {
      cc,
      references,
      subject: /^re:/iu.test(subject.trim()) ? subject : `Re: ${subject}`,
      thread_id: original.threadId,
      to: primary,
      ...(alias === undefined ? {} : { from: addressOf(alias) }),
      ...(messageId === null ? {} : { in_reply_to: messageId }),
    };
  });

const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/u;

/** The files' bytes, from base64 in either alphabet. */
const files = (given: Compose["attachments"]) =>
  Effect.all(
    (given ?? []).map((file, index) => {
      const data = file.data.replaceAll(/\s/gu, "");
      return BASE64.test(data)
        ? Effect.succeed({
            bytes: Buffer.from(data, "base64"),
            filename: file.filename,
            mime_type: file.mime_type,
          })
        : Effect.fail(invalid(`attachments[${index}].data is not base64`));
    })
  );

/** The From address: one of the account's own, as Gmail's settings name it. */
const senderOf = (written: string, own: readonly SendAs[]) => {
  const wanted = parseAddress(written);
  const allowed = own.filter(mayUse);
  const alias = allowed.find(
    (each) => each.sendAsEmail.toLowerCase() === wanted?.email.toLowerCase()
  );
  if (alias === undefined) {
    return Effect.fail(
      new InvalidMessage({
        allowed: allowed.map((each) => each.sendAsEmail),
        reason:
          "from is not one of the account's own addresses or verified send-as aliases, which allowed lists",
      })
    );
  }
  return Effect.succeed(addressOf(alias, wanted?.name));
};

/** The message as Gmail takes it: `raw`, and the conversation a reply stays in. */
export const prepare = (input: Compose) =>
  Effect.gen(function* prepared() {
    const log = yield* EvlogLogger;
    const reply = input.reply_to_message_id;
    const own =
      input.from === undefined && reply === undefined
        ? []
        : yield* sendAsOf(input.account);
    const threading =
      reply === undefined
        ? undefined
        : yield* replyTo(input.account, reply, input.reply_all === true, own);
    const from =
      input.from === undefined
        ? threading?.from
        : yield* senderOf(input.from, own);
    const to =
      input.to === undefined
        ? (threading?.to ?? [])
        : yield* addresses("to", input.to);
    const cc =
      input.cc === undefined
        ? (threading?.cc ?? [])
        : yield* addresses("cc", input.cc);
    const bcc = yield* addresses("bcc", input.bcc);
    const attachments = yield* files(input.attachments);
    const text =
      input.body ?? (input.html === undefined ? "" : htmlToText(input.html));
    const built = yield* Effect.try({
      catch: (error) =>
        invalid(
          error instanceof UnbuildableError ? error.message : String(error)
        ),
      try: () =>
        compose({
          attachments,
          bcc,
          cc,
          subject: input.subject ?? threading?.subject ?? "",
          text,
          to,
          ...(from === undefined ? {} : { from }),
          ...(input.html === undefined ? {} : { html: input.html }),
          ...(threading?.in_reply_to === undefined
            ? {}
            : { in_reply_to: threading.in_reply_to }),
          ...(threading === undefined
            ? {}
            : { references: threading.references }),
        }),
    });
    const raw = Buffer.from(built, "utf-8").toString("base64url");
    // Counts only: never who, nor what the message says.
    log.set({
      gmail: {
        attachments: attachments.length,
        bytes: raw.length,
        recipients: to.length + cc.length + bcc.length,
        reply: reply !== undefined,
      },
    });
    if (raw.length > MOST_RAW_BYTES) {
      return yield* new TooLarge({ bytes: raw.length, most: MOST_RAW_BYTES });
    }
    return {
      raw,
      ...(threading === undefined ? {} : { threadId: threading.thread_id }),
    };
  });

const sent = (message: typeof Message.Type) => ({
  id: message.id,
  label_ids: message.labelIds ?? [],
  thread_id: message.threadId,
});

const noted = (fields: Record<string, string>) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ gmail: fields });
  });

export const createDraftLive = implement(createDraft, (input) =>
  Effect.gen(function* create() {
    const message = yield* prepare(input);
    const draft = yield* service
      .send({
        account: input.account,
        body: { message },
        method: "POST",
        path: `${ME}/drafts`,
      })
      .pipe(service.as(Draft));
    yield* noted({ draft_id: draft.id, message_id: draft.message.id });
    return {
      id: draft.id,
      message_id: draft.message.id,
      thread_id: draft.message.threadId,
    };
  })
);

/** Gmail's 404 for a draft is the draft being gone; every other refusal stays what it is. */
const gone =
  (id: string) =>
  <E>(error: E): E | DraftNotFound =>
    error instanceof ServiceRefused && error.status === 404
      ? new DraftNotFound({ id })
      : error;

export const sendDraftLive = implement(sendDraft, ({ account, id }) =>
  service
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/send
    .send({ account, body: { id }, method: "POST", path: `${ME}/drafts/send` })
    .pipe(
      Effect.mapError(gone(id)),
      service.as(Message),
      Effect.tap((message) => noted({ draft_id: id, message_id: message.id })),
      Effect.map(sent)
    )
);

export const deleteDraftLive = implement(deleteDraft, ({ account, id }) =>
  service
    .send({
      account,
      method: "DELETE",
      path: `${ME}/drafts/${encodeURIComponent(id)}`,
    })
    .pipe(
      Effect.mapError(gone(id)),
      Effect.tap(() => noted({ draft_id: id })),
      Effect.as({ id })
    )
);
