// Changing a draft in place. Gmail replaces its message whole, so what the call does not name is taken
// over from the one there (redraft.ts). A change that takes a file, a picture, or a signature, a quoted
// mail, links or formatting of its text out for good is left to the function that asks the person.
import { Effect, Equal, Schema } from "effect";
import { callerConnection, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { AsksFirst, heldTo } from "./asks.ts";
import { resolveAttachments } from "./attachments.ts";
import type { Ready } from "./attachments.ts";
import {
  exactSizes,
  filesOf,
  htmlOf,
  isReadWhole,
  textAsWritten,
  textBesideHtml,
} from "./body.ts";
import { FormattingGoes, NotHandedBack, NotKept } from "./compose-contracts.ts";
import { counted, linesAsHtml, outgoingOf, rawOf } from "./compose.ts";
import { goneWith } from "./content-goes.ts";
import {
  describeUpdateAnyDraft,
  updateAnyDraft,
  updateDraft,
} from "./contracts.ts";
import { DRAFT, noted, withoutHidden } from "./drafts.ts";
import { filesHeld, placesGone } from "./goes.ts";
import { Draft, header, peopleHeader } from "./google.ts";
import { openIn, redrafted } from "./redraft.ts";
import { alone, gone } from "./send-approved.ts";
import { service } from "./service.ts";
import { takesAll } from "./takes.ts";
import { messageRequest } from "./upload.ts";

const RawDraft = Schema.Struct({
  message: Schema.Struct({ id: Schema.String, raw: Schema.String }),
});

/** The message a change is about to replace, or a refusal when Gmail does not give all of it. */
const beforeOf = Effect.fnUntraced(function* beforeOf(
  account: string | undefined,
  id: string
) {
  const { message } = yield* service
    .send({
      account,
      method: "GET",
      params: { id },
      path: DRAFT,
      query: { format: "full" },
    })
    .pipe(Effect.mapError(gone(id)), service.as(Draft));
  const { payload } = message;
  if (!isReadWhole(payload)) {
    return yield* new NotHandedBack({ id });
  }
  const written = (name: string) => header(payload?.headers ?? [], name);
  const people = (name: string) => peopleHeader(payload?.headers ?? [], name);
  return {
    before: {
      bcc: people("Bcc"),
      cc: people("Cc"),
      files: filesOf(payload),
      from: written("From"),
      headers: payload?.headers ?? [],
      html: htmlOf(payload),
      subject: written("Subject"),
      text: textAsWritten(payload),
      thread_id: message.threadId,
      to: people("To"),
    },
    held: filesHeld(payload),
    message_id: message.id,
    payload,
  };
});

/** Fails unless the draft's message is still the one its change was made of. */
const isStillThere = Effect.fnUntraced(function* isStillThere(
  account: string | undefined,
  id: string,
  message_id: string
) {
  const { message } = yield* service
    .send({
      account,
      method: "GET",
      params: { id },
      path: DRAFT,
      query: { format: "minimal" },
    })
    .pipe(Effect.mapError(gone(id)), service.as(Draft));
  if (message.id !== message_id) {
    return yield* new NotHandedBack({ id });
  }
});

/** The draft's message as it is written, byte by byte, while it is still `message_id`. */
const writtenOf = Effect.fnUntraced(function* writtenOf(
  account: string | undefined,
  id: string,
  message_id: string
) {
  const { message } = yield* service
    .send({
      account,
      method: "GET",
      params: { id },
      path: DRAFT,
      query: { format: "raw" },
    })
    .pipe(Effect.mapError(gone(id)), service.as(RawDraft));
  if (message.id !== message_id) {
    return yield* new NotHandedBack({ id });
  }
  return Buffer.from(message.raw, "base64url").toString("latin1");
});

/** What a change takes out of a draft for good, and which draft that is. */
interface Goes {
  readonly file_bytes?: readonly number[];
  readonly files_gone: readonly string[];
  /** What a new text takes out of the old one beside its wording, in the words of `goneWith`. */
  readonly formatting_gone: readonly string[];
  readonly message_id: string;
  readonly pictures_gone: readonly string[];
  /** The places of all that goes among the draft's files, from 1. */
  readonly places: readonly number[];
  readonly subject_now: string | null;
}

/** Changes the draft, once `allows` lets go what the change takes out of it. */
const change = <E>(
  id: string,
  asked: Ready,
  allows: (goes: Goes) => Effect.Effect<void, E>
) =>
  Effect.gen(function* changeIt() {
    yield* withoutHidden(asked);
    const { before, held, message_id, payload } = yield* beforeOf(
      asked.account,
      id
    );
    const { html } = before;
    const isTextAlone = asked.body !== undefined && asked.html === undefined;
    // A draft with HTML keeps one, made of the new text.
    const input =
      isTextAlone && html !== null
        ? { ...asked, html: linesAsHtml(asked.body ?? "") }
        : asked;
    // What a reply or a forward takes from another mail can be slow to come: it is there before the
    // draft is looked at again.
    const { message, threadId } = yield* outgoingOf(input);
    yield* counted(input, message);
    const isTextGiven = input.body !== undefined || input.html !== undefined;
    const formatting_gone = isTextGiven
      ? goneWith({ html, text: textBesideHtml(payload) }, message, isTextAlone)
      : [];
    const old = yield* writtenOf(input.account, id, message_id);
    const open = openIn(
      old,
      before,
      input,
      isTextAlone && formatting_gone.length > 0 ? html : null
    );
    if (open.length > 0) {
      return yield* new NotKept({ fields: open, id });
    }
    const written = yield* rawOf(() => redrafted(old, html, input, message));
    // Without another text or other files, the content goes over as it is.
    const isContentGiven = isTextGiven || input.attachments !== undefined;
    const places = isContentGiven
      ? placesGone(
          old,
          payload,
          Buffer.from(written, "base64url").toString("latin1")
        )
      : [];
    if (places === null) {
      return yield* new NotHandedBack({ id });
    }
    const goes = held.filter((_, at) => places.includes(at));
    yield* allows({
      ...exactSizes(payload),
      files_gone: goes.flatMap((each) => (each.in_text ? [] : [each.name])),
      formatting_gone,
      message_id,
      pictures_gone: goes.flatMap((each) => (each.in_text ? [each.name] : [])),
      places: places.map((at) => at + 1),
      subject_now: before.subject,
    });
    const thread = { threadId: threadId ?? before.thread_id };
    // Everything is ready now: only the change itself comes after this look.
    yield* isStillThere(input.account, id, message_id);
    // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/update
    const draft = yield* service
      .send(
        messageRequest({
          account: input.account,
          json: (raw) => ({ id, message: { raw, ...thread } }),
          metadata: { id, message: thread },
          method: "PUT",
          params: { id },
          path: DRAFT,
          raw: written,
        })
      )
      .pipe(Effect.mapError(gone(id)), service.as(Draft));
    yield* noted({ draft_id: draft.id, message_id: draft.message.id });
    return {
      before,
      id: draft.id,
      message_id: draft.message.id,
      thread_id: draft.message.threadId,
    };
  }).pipe(alone);

const updateDraftLive = implement(updateDraft, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updateDraft, input);
    const left = ({
      formatting_gone,
      places,
    }: Goes): Effect.Effect<void, AsksFirst | FormattingGoes> => {
      if (formatting_gone.length > 0) {
        return Effect.fail(
          new FormattingGoes({
            files: places,
            goes: formatting_gone,
            id: input.id,
          })
        );
      }
      return places.length === 0
        ? Effect.void
        : Effect.fail(
            new AsksFirst({
              function_id: updateAnyDraft.id,
              goes: places,
              reason: "draft_files",
            })
          );
    };
    const { id, ...requested } = input;
    const ready = yield* resolveAttachments(requested, yield* callerConnection);
    return yield* change(id, ready, left);
  })
);

/** Whether two lists name the same, in any order: a file named twice goes twice. */
const isSameList = (one: readonly string[], other: readonly string[]) =>
  Equal.equals(one.toSorted(), other.toSorted());

const updateAnyDraftLive = implement(updateAnyDraft, (input) =>
  Effect.gen(function* updateAny() {
    yield* requirePersonApproval(updateAnyDraft);
    const {
      drop_formatting: _,
      file_bytes,
      files_gone,
      id,
      // The contract takes it with drop_formatting alone, and that not without it.
      formatting_gone = [],
      message_id,
      pictures_gone,
      subject_now,
      ...asked
    } = input;
    const ready = yield* resolveAttachments(asked, undefined);
    return yield* change(id, ready, (goes) =>
      heldTo(
        "other_draft",
        goes.message_id === message_id &&
          goes.subject_now === subject_now &&
          Equal.equals(goes.file_bytes, file_bytes) &&
          isSameList(goes.files_gone, files_gone) &&
          isSameList(goes.formatting_gone, formatting_gone) &&
          isSameList(goes.pictures_gone, pictures_gone)
      )
    );
  })
);

export const draftChangeFunctions = [
  updateDraftLive,
  updateAnyDraftLive,
  implementDescription(describeUpdateAnyDraft, describeUpdateAnyDraft.line),
] as const;
