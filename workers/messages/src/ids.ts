// Ids the hub gives out carry their backend: `<backend>:<the network's id>`. Accounts, chats and
// attachments stand alone and carry it; a message is always named with its chat, and a person
// with an account, so theirs are the network's as they are.
import { Effect, Option, Schema } from "effect";

import { personLabel, titleOf } from "./display.ts";
import { BACKEND_NAME, BackendName, BadId } from "./model.ts";
import type {
  Account,
  Attachment,
  Chat,
  Message,
  MessageEvent,
} from "./model.ts";

const BACKEND_AND_NATIVE = new RegExp(
  `^(?<backend>${BACKEND_NAME}):(?<native>.+)$`,
  "su"
);

/** The backend an id belongs to and the network's own id, or `BadId`. */
export const split = (
  id: string
): Effect.Effect<
  { readonly backend: string; readonly native: string },
  BadId
> => {
  const found = BACKEND_AND_NATIVE.exec(id)?.groups;
  return found?.backend === undefined || found.native === undefined
    ? Effect.fail(
        new BadId({
          id,
          reason: "it should start with its backend, as in bridges:…",
        })
      )
    : Effect.succeed({ backend: found.backend, native: found.native });
};

/** Splits several ids that must share one backend, such as a chat and its account. */
export const splitSame = (
  ids: readonly string[]
): Effect.Effect<
  { readonly backend: string | undefined; readonly natives: readonly string[] },
  BadId
> =>
  Effect.all(ids.map((id) => split(id))).pipe(
    Effect.flatMap((parts) => {
      const backend = parts[0]?.backend;
      const other = parts.find((part) => part.backend !== backend);
      return other === undefined || backend === undefined
        ? Effect.succeed({ backend, natives: parts.map((part) => part.native) })
        : Effect.fail(
            new BadId({
              id: ids.join(", "),
              reason: `they belong to different backends (${backend}, ${other.backend})`,
            })
          );
    })
  );

export const join = (backend: string, native: string) => `${backend}:${native}`;

/** Puts the backend in front of every id that stands alone. */
export const tag = (backend: string) => {
  const id = (native: string) => join(backend, native);
  const attachment = (each: Attachment): Attachment => ({
    ...each,
    id: id(each.id),
  });
  const message = (each: Message): Message => ({
    ...each,
    account: id(each.account),
    attachments: each.attachments.map(attachment),
    chat: id(each.chat),
    sender: personLabel(each.sender),
  });
  return {
    account: (each: Account): Account => ({
      ...each,
      backend,
      id: id(each.id),
    }),
    attachment,
    chat: (each: Chat): Chat => {
      const chat = {
        ...each,
        account: id(each.account),
        id: id(each.id),
        title: titleOf(each),
        participants: each.participants.map(personLabel),
      };
      return each.last_message === undefined
        ? chat
        : { ...chat, last_message: message(each.last_message) };
    },
    event: (each: Omit<MessageEvent, "backend">): MessageEvent => ({
      ...each,
      account: id(each.account),
      backend,
      chat: id(each.chat),
      event_id: id(each.event_id),
    }),
    id,
    message,
  };
};

/**
 * One cursor in the joined form, for a call that asked only one: of a backend, or of one account
 * where the backend was asked account by account (route.ts).
 */
export const cursorOf = (key: string, cursor: string) =>
  Buffer.from(JSON.stringify({ [key]: cursor })).toString("base64url");

/**
 * One cursor for a call that asked several backends: each backend's own cursor, by name, in
 * base64url JSON. A backend that has no more is left out; none left means no cursor.
 */
export const joinCursors = (
  cursors: Readonly<Record<string, string | undefined>>
) => {
  const kept = Object.fromEntries(
    Object.entries(cursors).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  );
  return Object.keys(kept).length === 0
    ? undefined
    : Buffer.from(JSON.stringify(kept)).toString("base64url");
};

/** A name in a cursor that is no backend's or account's makes it no cursor: left out, its page would be lost. */
const EVERY_NAME = { onExcessProperty: "error" } as const;

const cursorsOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(BackendName, Schema.String)),
  EVERY_NAME
);

/**
 * The one backend a cursor of `cursorOf` names, and its own cursor; none for anything else, a
 * cursor that names several backends included.
 */
export const backendCursor = (cursor: string) =>
  cursorsOf(Buffer.from(cursor, "base64url").toString("utf-8")).pipe(
    Option.flatMap((cursors) => {
      const entries = Object.entries(cursors);
      const [only] = entries;
      return entries.length === 1 && only !== undefined
        ? Option.some({ backend: only[0], cursor: only[1] })
        : Option.none();
    })
  );

/** A joined cursor: by backend, or by account's id where a backend was asked account by account. */
const joinedCursorsOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String.check(
        Schema.isPattern(new RegExp(`^${BACKEND_NAME}(?::.+)?$`, "su"))
      ),
      Schema.String
    ).check(Schema.isMinProperties(1))
  ),
  EVERY_NAME
);

/** Each backend's or account's cursor from a joined one; a cursor that is not one is `BadId`. */
export const splitCursors = (
  cursor: string
): Effect.Effect<Readonly<Record<string, string>>, BadId> =>
  Option.match(
    joinedCursorsOf(Buffer.from(cursor, "base64url").toString("utf-8")),
    {
      onNone: () =>
        Effect.fail(
          new BadId({
            id: cursor,
            reason: "not a cursor this function gave out",
          })
        ),
      onSome: Effect.succeed,
    }
  );
