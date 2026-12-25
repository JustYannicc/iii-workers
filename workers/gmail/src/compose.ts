// Composing: a message built from the caller's fields (and, for a reply, from the
// message replied to), built into RFC 5322 here and handed to Gmail as `raw`.
import { given } from "connect/service";
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { InvalidMessage, TooLarge } from "./compose-contracts.ts";
import type { Compose } from "./compose-contracts.ts";
import { forwardOf } from "./forward.ts";
import { everyHeader, header, ME, Message, SendAsList } from "./google.ts";
import type { Header, SendAs } from "./google.ts";
import { readHtml } from "./html-text.ts";
import {
  compose,
  parseAddress,
  splitAddresses,
  UnbuildableError,
} from "./mime.ts";
import type { Address, Outgoing } from "./mime.ts";
import { lower, onePerson } from "./people.ts";
import { answeredText } from "./raw-head.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** A name in quotes of its own before one address, whatever the name says. */
const QUOTED_NAME = /^"(?:[^"\\]|\\.)*"\s*<[^<>]+>$/su;

/** The address of an entry in which nobody else can stand; null for any other. */
const surelyOne = (entry: string): Address | null => {
  const written = entry.trim();
  const address = parseAddress(written);
  const named = QUOTED_NAME.test(written) ? address?.email : written;
  return named !== undefined && onePerson(named) !== undefined ? address : null;
};

// A reason names the field, never what it holds: a failure's message lands on the wide event.
const invalid = (reason: string) => new InvalidMessage({ reason });

/** Everyone a call names: one address to an entry, since of several only the last would get the mail. */
const addresses = (field: string, written: readonly string[] | undefined) =>
  Effect.all(
    (written ?? []).map((each, index) => {
      const address = surelyOne(each);
      return address === null
        ? Effect.fail(
            invalid(
              `${field}[${index}] is not surely one email address: give one entry for each person`
            )
          )
        : Effect.succeed(address);
    })
  );

const sendAsOf = (account: string | undefined) =>
  service.send({ account, method: "GET", path: `${ME}/settings/sendAs` }).pipe(
    service.as(SendAsList),
    Effect.map((list) => list.sendAs ?? [])
  );

/** Somebody of another mail, with their name as people read it, to be written anew. */
const asRead = ({ email, name }: Address): Address => ({
  email,
  name: name === null ? null : answeredText(name),
});

/** A list that names nobody, such as `undisclosed-recipients:;`. */
const NOBODY = /^[^:;<>@"]*:\s*;$/u;

/**
 * Everyone a header of another mail names, to answer them. An entry that is not surely one address
 * is refused rather than dropped or answered in part; no failure says who it is.
 */
const everyoneIn = (
  headers: readonly Header[],
  name: string,
  give: "cc" | "to"
) =>
  Effect.forEach(
    // Each header by itself: half a quote in one takes in nobody of the next.
    everyHeader(headers, name)
      .flatMap(splitAddresses)
      .filter((each) => !NOBODY.test(each)),
    (each) => {
      const address = surelyOne(each);
      return address === null
        ? Effect.fail(
            invalid(
              `${name} of the mail answered has an entry that cannot be read as one address, so the reply may leave somebody out: read its headers with gmail::messages::original and give ${give}`
            )
          )
        : Effect.succeed(asRead(address));
    }
  );

/** Addresses of a header such as To or Cc, the ones that are not addresses dropped. */
const listed = (headers: readonly Header[], name: string): Address[] =>
  everyHeader(headers, name)
    .flatMap(splitAddresses)
    .flatMap((each) => {
      const address = parseAddress(each);
      return address === null ? [] : [asRead(address)];
    });

const without = (list: readonly Address[], drop: ReadonlySet<string>) => {
  const seen = new Set(drop);
  return list.filter((each) => {
    const key = lower(each.email);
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
  { account, cc: givenCc, reply_all: all = false, to: givenTo }: Compose,
  id: string,
  own: readonly SendAs[]
) =>
  Effect.gen(function* reply() {
    const original = yield* service
      .send({
        account,
        method: "GET",
        params: { id },
        path: `${ME}/messages/{id}`,
        query: { format: "metadata" },
      })
      .pipe(service.as(Message));
    const headers = original.payload?.headers ?? [];
    const mine = new Set(own.map((each) => lower(each.sendAsEmail)));
    const sender = listed(headers, "From");
    const fromMe = sender.some((each) => mine.has(lower(each.email)));
    // What the call gives itself is not worked out from the mail.
    const everyone = (name: string, give: "cc" | "to") =>
      (give === "to" ? givenTo : givenCc) === undefined
        ? everyoneIn(headers, name, give)
        : Effect.succeed([]);
    // A reply to one's own message goes to whom it was sent; any other to its Reply-To or sender.
    const answered =
      everyHeader(headers, "Reply-To").length === 0 ? "From" : "Reply-To";
    const answer = yield* everyone(fromMe ? "To" : answered, "to");
    const others =
      all && !fromMe ? [...answer, ...(yield* everyone("To", "to"))] : answer;
    const recipients = without(others, mine);
    const primary = recipients.length > 0 ? recipients : sender;
    if (primary.length === 0 && givenTo === undefined) {
      return yield* invalid(
        "the mail answered names nobody to answer: read its headers with gmail::messages::original and give to"
      );
    }
    const cc = all
      ? without(
          yield* everyone("Cc", "cc"),
          new Set([...mine, ...primary.map((each) => lower(each.email))])
        )
      : [];
    // Reply from the alias the message was sent to, as Gmail does; the default needs no From.
    const received = new Set(
      ["To", "Cc"]
        .flatMap((name) => listed(headers, name))
        .map((each) => lower(each.email))
    );
    const alias = fromMe
      ? undefined
      : own.find(
          (each) =>
            mayUse(each) &&
            each.isDefault !== true &&
            received.has(lower(each.sendAsEmail))
        );
    // Some programs write it on a line of its own, folded.
    const messageId = (header(headers, "Message-ID") ?? "").trim();
    const subject = answeredText(header(headers, "Subject") ?? "");
    const references = [
      ...(header(headers, "References") ?? "")
        .split(/\s+/u)
        .filter((each) => each !== ""),
      ...(messageId === "" ? [] : [messageId]),
    ];
    return {
      cc,
      references,
      subject: /^re:/iu.test(subject.trim()) ? subject : `Re: ${subject}`,
      thread_id: original.threadId,
      to: primary,
      ...(alias === undefined ? {} : { from: addressOf(alias) }),
      ...(messageId === "" ? {} : { in_reply_to: messageId }),
    };
  });

const BASE64 = /^[A-Za-z0-9+/_-]*={0,2}$/u;

/** The files' bytes, from base64 in either alphabet. */
const files = (attachments: Compose["attachments"]) =>
  Effect.all(
    (attachments ?? []).map((file, index) => {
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
    (each) =>
      lower(each.sendAsEmail) ===
      (wanted === null ? undefined : lower(wanted.email))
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

/** Text as HTML that shows it line by line with its blanks, and without a style to do so. */
const asHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\t", "    ")
    .replaceAll(/^ | (?= )/gmu, "&nbsp;")
    .replaceAll(/\r?\n/gu, "<br>");

/** A text as the HTML Gmail makes of one by itself: its lines, and nothing else. */
export const linesAsHtml = (text: string) =>
  `<div dir="ltr">${asHtml(text)}</div>`;

/** The message's text and files: the caller's, and a forwarded message's below them. */
const contentOf = (input: Compose) =>
  Effect.gen(function* content() {
    if (
      input.reply_to_message_id !== undefined &&
      input.forward_message_id !== undefined
    ) {
      return yield* invalid(
        "reply_to_message_id and forward_message_id cannot both be given"
      );
    }
    const forwarded =
      input.forward_message_id === undefined
        ? undefined
        : yield* forwardOf(input.account, input.forward_message_id);
    const own =
      input.body ?? (input.html === undefined ? "" : readHtml(input.html).text);
    return {
      attachments: [
        ...(yield* files(input.attachments)),
        ...(forwarded?.files ?? []),
      ],
      forwarded,
      // The forwarded message goes into the HTML too, where mail programs that show HTML read it.
      html:
        input.html === undefined || forwarded === undefined
          ? input.html
          : `${input.html}<br><br><div>${asHtml(forwarded.text)}</div>`,
      text:
        forwarded === undefined
          ? own
          : `${own}${own === "" ? "" : "\n\n"}${forwarded.text}`,
    };
  });

/** A call's message before it is written, and the conversation a reply stays in. */
export const outgoingOf = (input: Compose) =>
  Effect.gen(function* outgoing() {
    const reply = input.reply_to_message_id;
    const own =
      input.from === undefined && reply === undefined
        ? []
        : yield* sendAsOf(input.account);
    const threading =
      reply === undefined ? undefined : yield* replyTo(input, reply, own);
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
    const { attachments, forwarded, html, text } = yield* contentOf(input);
    const message: Outgoing = {
      attachments,
      bcc,
      cc,
      subject: input.subject ?? threading?.subject ?? forwarded?.subject ?? "",
      text,
      to,
      ...given({
        from,
        html,
        in_reply_to: threading?.in_reply_to,
        references: threading?.references,
      }),
    };
    return { message, threadId: threading?.thread_id };
  });

/** A message as Gmail takes it, from how it is written: refused when it is too large. */
export const rawOf = Effect.fnUntraced(function* rawOf(write: () => string) {
  const log = yield* EvlogLogger;
  const built = yield* Effect.try({
    catch: (error) =>
      invalid(
        error instanceof UnbuildableError ? error.message : String(error)
      ),
    try: () => {
      const written = write();
      // Every character is a byte: mime.ts writes bytes, and what was there is taken byte by byte.
      // Another would lose its upper half and become some other letter.
      if (/[^\p{ASCII}\u0080-\u00FF]/u.test(written)) {
        throw new UnbuildableError("it is not written in bytes");
      }
      return Buffer.from(written, "latin1");
    },
  });
  const raw = built.toString("base64url");
  log.set({ gmail: { bytes: raw.length } });
  const { maxMessageMegabytes } = yield* settings.get;
  const most = Math.floor(maxMessageMegabytes * 1_000_000);
  if (built.length > most) {
    return yield* new TooLarge({ bytes: built.length, most });
  }
  return raw;
});

/** Counts only: never who, nor what the message says. */
export const counted = (input: Compose, message: Outgoing) =>
  Effect.gen(function* count() {
    const log = yield* EvlogLogger;
    log.set({
      gmail: {
        attachments: message.attachments.length,
        forward: input.forward_message_id !== undefined,
        recipients: message.to.length + message.cc.length + message.bcc.length,
        reply: input.reply_to_message_id !== undefined,
      },
    });
  });

/** The message as Gmail takes it: `raw`, and the conversation a reply stays in. */
export const prepare = (input: Compose) =>
  Effect.gen(function* prepared() {
    const { message, threadId } = yield* outgoingOf(input);
    yield* counted(input, message);
    const raw = yield* rawOf(() => compose(message));
    return { raw, ...(threadId === undefined ? {} : { threadId }) };
  });
