// The homeserver's client-server API, as much as the backend uses: a sync, a room's state and
// history, one event, relations, sending, redacting, read markers, and media up and down.
// https://spec.matrix.org/v1.16/client-server-api/
import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { OutcomeUnknown, Refused } from "messages/backend";

import { actJson, askJson, BACKEND, bytes, part } from "./http.ts";
import type { Request } from "./http.ts";
import { homeserver } from "./machine.ts";
import type { Profile } from "./rooms-noted.ts";

/** How long any one request but a sync waits. */
const SECONDS = 30;

const Content = Schema.Record(Schema.String, Schema.Unknown);

/** A room event as the client-server API gives it. */
export const ClientEvent = Schema.Struct({
  content: Content,
  event_id: Schema.String,
  origin_server_ts: Schema.Finite,
  room_id: Schema.optionalKey(Schema.String),
  sender: Schema.String,
  state_key: Schema.optionalKey(Schema.String),
  type: Schema.String,
  unsigned: Schema.optionalKey(
    Schema.Struct({
      "m.relations": Schema.optionalKey(Schema.Unknown),
      redacted_because: Schema.optionalKey(Schema.Unknown),
    })
  ),
});
export type RoomEvent = typeof ClientEvent.Type;

const Events = Schema.Struct({
  events: Schema.Array(ClientEvent).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
});

export const JoinedRoom = Schema.Struct({
  state: Schema.optionalKey(Events),
  summary: Schema.optionalKey(
    Schema.Struct({
      "m.heroes": Schema.optionalKey(Schema.Array(Schema.String)),
      "m.joined_member_count": Schema.optionalKey(Schema.Int),
    })
  ),
  timeline: Schema.optionalKey(
    Schema.Struct({
      events: Schema.Array(ClientEvent).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed([]))
      ),
      limited: Schema.optionalKey(Schema.Boolean),
    })
  ),
  unread_notifications: Schema.optionalKey(
    Schema.Struct({ notification_count: Schema.optionalKey(Schema.Int) })
  ),
});
export type Joined = typeof JoinedRoom.Type;

export const SyncAnswer = Schema.Struct({
  next_batch: Schema.String,
  rooms: Schema.optionalKey(
    Schema.Struct({
      // Read one at a time (invitations.ts): anyone on the homeserver may invite this account, and
      // one invitation in an unknown shape must not cost the whole sync.
      invite: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      join: Schema.optionalKey(Schema.Record(Schema.String, JoinedRoom)),
      leave: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    })
  ),
});
export type Synced = typeof SyncAnswer.Type;

const MessagesAnswer = Schema.Struct({
  chunk: Schema.Array(ClientEvent),
  end: Schema.optionalKey(Schema.String),
  start: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.Array(ClientEvent)),
});

const Searched = Schema.Struct({
  search_categories: Schema.Struct({
    room_events: Schema.Struct({
      next_batch: Schema.optionalKey(Schema.String),
      results: Schema.Array(Schema.Struct({ result: ClientEvent })).pipe(
        Schema.withDecodingDefaultKey(Effect.succeed([]))
      ),
    }),
  }),
});

const Relations = Schema.Struct({ chunk: Schema.Array(ClientEvent) });
const Sent = Schema.Struct({ event_id: Schema.String });
const Uploaded = Schema.Struct({ content_uri: Schema.String });

/** The event types a chat's history and the look read: messages and stickers, and reactions. */
export const MESSAGE_TYPES = ["m.room.message", "m.sticker"] as const;

const UNREADABLE =
  "the homeserver answered in a shape this version does not know";

/** Decodes an answer; one this version does not know is `Refused`. */
const decoded =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (body: Schema.Json) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(
        () =>
          new Refused({
            backend: BACKEND,
            reason: UNREADABLE,
          })
      )
    );

const ask = <A, I>(request: Request, schema: Schema.Codec<A, I>) =>
  homeserver.pipe(
    Effect.flatMap((where) => askJson(where, request)),
    Effect.flatMap(decoded(schema))
  );

/**
 * Asks for something the bridge passes on to the network. The homeserver took it when it answers
 * at all, so an answer this version does not know leaves it `OutcomeUnknown`, not refused.
 */
const act = <A, I>(request: Request, schema: Schema.Codec<A, I>) =>
  homeserver.pipe(
    Effect.flatMap((where) => actJson(where, request)),
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(schema)(body).pipe(
        Effect.mapError(
          () => new OutcomeUnknown({ backend: BACKEND, reason: UNREADABLE })
        )
      )
    )
  );

const room = (id: string) => `/_matrix/client/v3/rooms/${part(id)}`;

/** A sync: since a token (none: where the homeserver is now), filtered, waiting `seconds`. */
export const sync = (options: {
  readonly since: string | undefined;
  readonly filter: Schema.Json;
  readonly seconds: number;
  readonly fullState?: boolean;
}) =>
  ask(
    {
      method: "GET",
      path: "/_matrix/client/v3/sync",
      query: {
        filter: JSON.stringify(options.filter),
        full_state: options.fullState === true ? true : undefined,
        // Reading is not being there: without this a sync shows the account online.
        set_presence: "offline",
        since: options.since,
        timeout: options.seconds * 1000,
      },
      // A long-poll answers within its own timeout; the margin is for the answer itself.
      seconds: options.seconds + SECONDS,
    },
    SyncAnswer
  );

/** A room's whole current state. */
export const roomState = (id: string) =>
  ask(
    { method: "GET", path: `${room(id)}/state`, seconds: SECONDS },
    Schema.Array(ClientEvent)
  );

/** A page of a room's history, from a token in a direction, with the members its senders need. */
export const messages = (
  id: string,
  options: {
    readonly from: string | undefined;
    readonly dir: "b" | "f";
    readonly limit: number;
  }
) =>
  ask(
    {
      method: "GET",
      path: `${room(id)}/messages`,
      query: {
        dir: options.dir,
        filter: JSON.stringify({
          lazy_load_members: true,
          types: [...MESSAGE_TYPES, "m.reaction"],
        }),
        from: options.from,
        limit: options.limit,
      },
      seconds: SECONDS,
    },
    MessagesAnswer
  );

/** Messages holding words, newest first, in the rooms named or every room. */
export const searchRooms = (options: {
  readonly words: string;
  readonly rooms: readonly string[] | undefined;
  readonly limit: number;
  readonly cursor: string | undefined;
}) => {
  const only = options.rooms === undefined ? {} : { rooms: [...options.rooms] };
  const filter = { ...only, limit: options.limit, types: [...MESSAGE_TYPES] };
  return ask(
    {
      json: {
        search_categories: {
          room_events: {
            filter,
            keys: ["content.body"],
            order_by: "recent",
            search_term: options.words,
          },
        },
      },
      method: "POST",
      path: "/_matrix/client/v3/search",
      query: { next_batch: options.cursor },
      seconds: SECONDS,
    },
    Searched
  ).pipe(
    Effect.map(({ search_categories }) => ({
      next: search_categories.room_events.next_batch,
      results: search_categories.room_events.results.map(({ result }) => ({
        result,
        room: result.room_id ?? "",
      })),
    }))
  );
};

/** One event of a room. */
export const event = (roomId: string, eventId: string) =>
  ask(
    {
      method: "GET",
      path: `${room(roomId)}/event/${part(eventId)}`,
      seconds: SECONDS,
    },
    ClientEvent
  );

const Context = Schema.Struct({
  events_after: Schema.Array(ClientEvent).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  events_before: Schema.Array(ClientEvent).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
});

/** The events next to one in its room, up to 50 on either side. */
export const around = (roomId: string, eventId: string) =>
  ask(
    {
      method: "GET",
      path: `${room(roomId)}/context/${part(eventId)}`,
      query: { limit: 100 },
      seconds: SECONDS,
    },
    Context
  ).pipe(
    Effect.map(({ events_after, events_before }) => [
      ...events_before,
      ...events_after,
    ])
  );

/** The reactions to one event. */
export const reactionsTo = (roomId: string, eventId: string) =>
  ask(
    {
      method: "GET",
      path: `/_matrix/client/v1/rooms/${part(roomId)}/relations/${part(eventId)}/m.annotation/m.reaction`,
      query: { limit: 100 },
      seconds: SECONDS,
    },
    Relations
  );

/** The edits of one event, newest first, `most` of them. */
export const editsOf = (roomId: string, eventId: string, most = 10) =>
  ask(
    {
      method: "GET",
      path: `/_matrix/client/v1/rooms/${part(roomId)}/relations/${part(eventId)}/m.replace`,
      query: { limit: most },
      seconds: SECONDS,
    },
    Relations
  );

/** Sends an event into a room; its id. A new transaction each time: a retry is a new send. */
export const sendEvent = (
  roomId: string,
  type: string,
  content: { readonly [key: string]: Schema.Json }
) =>
  act(
    {
      json: content,
      method: "PUT",
      path: `${room(roomId)}/send/${part(type)}/${part(randomUUID())}`,
      seconds: SECONDS,
    },
    Sent
  ).pipe(Effect.map(({ event_id }) => event_id));

/** How long accepting one invitation waits. */
const JOIN_SECONDS = 5;

/**
 * Accepts an invitation of a network's bridge, as the bridge itself does for an account whose token
 * it holds (mautrix-go v0.34.0 appservice/intent.go L330-336 and L187-240): the account's own member
 * event, marked with the bridge's name. The bridge drops an event with its own mark before anything
 * reaches the network (bridgev2/matrix/matrix.go L33 and L211-223; the same in v0.33.0). Without the
 * mark (`/join`), a Signal group's bridge sends Signal a change of the group, accepting an
 * invitation that may still be open there (mautrix-signal v0.2612.0 pkg/connector/handlematrix.go
 * L567-573 and L655). The mark is the program's name, `mautrix-<network>`.
 */
export const acceptInvitation = (
  roomId: string,
  user: string,
  network: string,
  profile: Profile
) =>
  ask(
    {
      json: {
        ...profile,
        "fi.mau.double_puppet_source": `mautrix-${network}`,
        membership: "join",
      },
      method: "PUT",
      path: `${room(roomId)}/state/m.room.member/${part(user)}`,
      seconds: JOIN_SECONDS,
    },
    Sent
  );

/** Redacts an event: for a message, unsending it for everyone. */
export const redact = (roomId: string, eventId: string) =>
  act(
    {
      json: {},
      method: "PUT",
      path: `${room(roomId)}/redact/${part(eventId)}/${part(randomUUID())}`,
      seconds: SECONDS,
    },
    Sent
  );

/** Marks a room read up to an event, which the bridge passes on as a read receipt. */
export const readUpTo = (roomId: string, eventId: string) =>
  act(
    {
      json: { "m.fully_read": eventId, "m.read": eventId },
      method: "POST",
      path: `${room(roomId)}/read_markers`,
      seconds: SECONDS,
    },
    Schema.Unknown
  );

/** Puts a file into the homeserver's media store; its mxc:// address. */
export const upload = (file: {
  readonly data: Uint8Array;
  readonly name: string;
  readonly type: string;
}) =>
  ask(
    {
      bytes: { data: file.data, type: file.type },
      method: "POST",
      path: "/_matrix/media/v3/upload",
      query: { filename: file.name },
      seconds: SECONDS,
    },
    Uploaded
  ).pipe(Effect.map(({ content_uri }) => content_uri));

const MXC = /^mxc:\/\/(?<server>[^/]+)\/(?<media>[^/]+)$/u;

/** A file of the media store by its mxc:// address, through the authenticated media API. */
export const download = (mxc: string, most: number) =>
  Effect.gen(function* downloading() {
    const found = MXC.exec(mxc)?.groups;
    if (found?.server === undefined || found.media === undefined) {
      return yield* new Refused({
        backend: BACKEND,
        reason:
          "the message names its file in a way this version does not know",
      });
    }
    const where = yield* homeserver;
    return yield* bytes(
      where,
      {
        method: "GET",
        path: `/_matrix/client/v1/media/download/${part(found.server)}/${part(found.media)}`,
        seconds: SECONDS,
      },
      most
    );
  });
