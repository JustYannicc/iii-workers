// A stand-in homeserver on loopback: the client-server API the backend uses, over rooms held in
// memory, answering only the token it was given. Every request is recorded without its token.
// Events carry a running number; a sync token is the number of the last event it covered. A sync
// since a token with nothing new waits, as a homeserver's long-poll does, until something arrives
// or its `timeout` runs out on the timer the test gives (`longPoll.on = false`: it answers at once).
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Option, Schema } from "effect";

export const SERVER = "chats.example.org";
export const USER = `@iii:${SERVER}`;
export const BOT = `@whatsappbot:${SERVER}`;
export const ALICE = `@whatsapp_41790000001:${SERVER}`;
/** The person's own WhatsApp ghost: what their phone sends appears from it. */
export const OWN_GHOST = `@whatsapp_41790000009:${SERVER}`;
export const ROOM = `!alice:${SERVER}`;
export const GROUP = `!group:${SERVER}`;
export const MANAGEMENT = `!management:${SERVER}`;
/** The space a bridge makes for each login, which holds its chats' rooms and no message. */
export const SPACE = `!space:${SERVER}`;

type Json = Schema.Json;
interface Content {
  [key: string]: Json;
}

export interface Event {
  event_id: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  content: Content;
  state_key?: string;
  room_id: string;
  unsigned?: Content;
  seq: number;
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: Json | undefined;
}

/** A file a route answers, with its type. */
class File {
  readonly data: Buffer;
  readonly type: string;
  constructor(data: Buffer, type: string) {
    this.data = data;
    this.type = type;
  }
}

/** What a route answers: JSON, a file, or not found. */
const MISSING = Symbol("not found");

/** A room this account is not in. */
const FORBIDDEN = Symbol("forbidden");

/** What a route answers: JSON, a file, nothing there, or not this account's to read. */
type Answer = Json | File | typeof MISSING | typeof FORBIDDEN;

interface AfterUpload {
  run?: () => void;
}

interface Asked {
  readonly found: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly body: Json | undefined;
  readonly raw: Buffer;
  readonly type: string;
}

/**
 * A portal's bridge info. With split portals, bridgev2 names the login holding the room in
 * `channel["fi.mau.receiver"]`, left out when the portal has none (mautrix-go v0.33.0: event/state.go L253,
 * bridgev2/portal.go L4638-4650; v0.31.0: event/state.go L253, bridgev2/portal.go L4442).
 */
const bridgeInfo = (
  room: string,
  direct: boolean,
  receiver?: string
): Omit<Event, "seq"> => {
  const kind: Content = direct ? { "com.beeper.room_type": "dm" } : {};
  return {
    content: {
      ...kind,
      bridgebot: BOT,
      channel:
        receiver === undefined
          ? { id: room }
          : { "fi.mau.receiver": receiver, id: room },
      protocol: { displayname: "WhatsApp", id: "whatsapp" },
    },
    event_id: `$info-${room}`,
    origin_server_ts: 0,
    room_id: room,
    sender: BOT,
    state_key: `fi.mau.whatsapp://whatsapp/${room}`,
    type: "m.bridge",
  };
};

const member = (
  room: string,
  user: string,
  name: string
): Omit<Event, "seq"> => ({
  content: { displayname: name, membership: "join" },
  event_id: `$member-${room}-${user}`,
  origin_server_ts: 0,
  room_id: room,
  sender: user,
  state_key: user,
  type: "m.room.member",
});

/** The invitation of this account into a room, as a bridge's bot sends it. */
const invited = (room: string, sender: string): Omit<Event, "seq"> => ({
  content: { displayname: "iii", membership: "invite" },
  event_id: `$member-${room}-${USER}`,
  origin_server_ts: 0,
  room_id: room,
  sender,
  state_key: USER,
  type: "m.room.member",
});

const created = (room: string, type?: string): Omit<Event, "seq"> => ({
  content: type === undefined ? {} : { type },
  event_id: `$create-${room}`,
  origin_server_ts: 0,
  room_id: room,
  sender: BOT,
  state_key: "",
  type: "m.room.create",
});

const membershipOf = (each: Event) => each.content.membership;

const named = (room: string, name: string): Omit<Event, "seq"> => ({
  content: { name },
  event_id: `$name-${room}`,
  origin_server_ts: 0,
  room_id: room,
  sender: BOT,
  state_key: "",
  type: "m.room.name",
});

const Filter = Schema.fromJsonString(
  Schema.Struct({
    room: Schema.optionalKey(
      Schema.Struct({
        rooms: Schema.optionalKey(Schema.Array(Schema.String)),
        state: Schema.optionalKey(
          Schema.Struct({
            types: Schema.optionalKey(Schema.Array(Schema.String)),
          })
        ),
        timeline: Schema.optionalKey(
          Schema.Struct({
            limit: Schema.optionalKey(Schema.Int),
            types: Schema.optionalKey(Schema.Array(Schema.String)),
          })
        ),
      })
    ),
  })
);
const Relates = Schema.Struct({
  "m.relates_to": Schema.Struct({
    event_id: Schema.String,
    rel_type: Schema.optionalKey(Schema.String),
  }),
});
const SearchBody = Schema.Struct({
  search_categories: Schema.Struct({
    room_events: Schema.Struct({ search_term: Schema.String }),
  }),
});
const Body = Schema.Struct({ body: Schema.optionalKey(Schema.String) });
const AsContent = Schema.Record(Schema.String, Schema.Json);
const AnyJson = Schema.fromJsonString(Schema.Json);

const wire = ({ seq: _seq, ...each }: Event): Json => ({ ...each });
const bodyOf = (each: Event) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Body)(each.content))?.body;
const relates = (each: Event) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Relates)(each.content))?.[
    "m.relates_to"
  ];
const reactsTo = (each: Event) => relates(each)?.event_id;

const PEOPLE = [
  [ROOM, true, [[ALICE, "Alice Example"]], "Alice Example"],
  [
    GROUP,
    false,
    [
      [ALICE, "Alice Example"],
      [`@whatsapp_41790000002:${SERVER}`, "Bob Example"],
    ],
    "Climbing",
  ],
] as const;

const send = (response: ServerResponse, status: number, answer: Json) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(answer));
};

/** Calls `fire` after `ms`, unless the function it returns is called first. */
export type Timer = (ms: number, fire: () => void) => () => void;

/** The timer a homeserver holds its long-polls with when a test gives none. */
const onTheClock: Timer = (ms, fire) => {
  const timer = setTimeout(fire, ms);
  return () => {
    clearTimeout(timer);
  };
};

const SYNC = "/_matrix/client/v3/sync";

/** A held sync: how to stop its timer once something new answered it first. */
interface Hold {
  stop: (() => void) | undefined;
}

/** A refusal the stand-in gives instead of an answer: a status and the server's own body. */
interface Refusal {
  readonly status: number;
  readonly errcode?: string;
  readonly error: string;
  readonly retry_after_ms?: number;
}

/** The stand-in's refusal switch: every request is refused while `with` is set. */
interface Refusing {
  with?: Refusal;
}

/** How the stand-in answers a request it did all the same: a status and a text, or not at all. */
export type OddAnswer =
  | "lost"
  | { readonly status: number; readonly text: string };

const answerOddly = (response: ServerResponse, answer: OddAnswer) => {
  if (answer === "lost") {
    response.destroy();
    return;
  }
  response.writeHead(answer.status, { "content-type": "application/json" });
  response.end(answer.text);
};

/** The stand-in's odd-answer switch: requests whose path matches are done, then answered oddly. */
interface Odd {
  with?: { readonly answer: OddAnswer; readonly path: RegExp };
}

interface Outage {
  now: boolean;
  since?: string | undefined;
}

/** What a sync asks: its token, and what of which rooms its filter names. */
const askedOf = (query: Asked["query"]) => {
  const filter = Option.getOrUndefined(
    Schema.decodeUnknownOption(Filter)(query.filter ?? "{}")
  )?.room;
  const since = query.since === undefined ? undefined : Number(query.since);
  return {
    limit: filter?.timeline?.limit ?? 10,
    rooms: filter?.rooms,
    since,
    // A sync since a token holds no state, only what is new.
    stateTypes: since === undefined ? filter?.state?.types : [],
    types: filter?.timeline?.types,
  };
};

export const homeserver = (
  token: string,
  options: {
    /** How a held sync's timeout runs out. */
    readonly timer?: Timer | undefined;
    /**
     * The login the stand-in's own rooms name as their receiver, as a bridge with split portals
     * writes them; without it they name none.
     */
    readonly receiver?: string | undefined;
  } = {}
) => {
  const timer = options.timer ?? onTheClock;
  let seq = 0;
  /** The syncs held until something new arrives or their timeout runs out. */
  const waiting = new Set<() => void>();
  /** Whether a sync since a token with nothing new waits up to its timeout, as a homeserver does. */
  const longPoll = { on: true };
  /**
   * What a room joined since a token gives: only what came after that token, as Tuwunel answers, or
   * (`recent`) its recent history too, as others do.
   */
  const joins = { lost: false, most: 0, now: 0, recent: false };
  /** The rooms whose invitation cannot be accepted, and what the homeserver says instead. */
  const refusedJoins = new Map<string, Refusal>();
  /** What reached the bridge as this account's own doing, not marked as the bridge's. */
  const seenByBridge: string[] = [];
  const state = new Map<string, Event[]>();
  const timeline = new Map<string, Event[]>();
  const media = new Map<string, File>();
  const recorded: Recorded[] = [];
  /** Who whoami says the token is, and whether the homeserver hangs up instead of answering. */
  const account = { down: false, user: USER };
  const add = (
    room: string,
    each: Omit<Event, "seq">,
    where: Map<string, Event[]>
  ) => {
    seq += 1;
    const event = { ...each, seq };
    where.set(room, [
      ...(where.get(room) ?? []).filter(
        (one) =>
          where === timeline ||
          one.type !== event.type ||
          one.state_key !== event.state_key
      ),
      event,
    ]);
    if (where === timeline || event.state_key === USER) {
      for (const release of waiting) {
        release();
      }
    }
    return event;
  };
  for (const [room, direct, others, name] of PEOPLE) {
    add(room, bridgeInfo(room, direct, options.receiver), state);
    add(room, invited(room, BOT), state);
    for (const [who, shown] of [[BOT, "WhatsApp bridge bot"], ...others]) {
      add(room, member(room, who, shown), state);
    }
    add(room, named(room, name), state);
  }
  add(MANAGEMENT, member(MANAGEMENT, BOT, "WhatsApp bridge bot"), state);
  add(MANAGEMENT, invited(MANAGEMENT, BOT), state);
  // bridgev2 gives a login's space bridge info of its own, with the login as its receiver.
  add(SPACE, created(SPACE, "m.space"), state);
  add(
    SPACE,
    {
      ...bridgeInfo(SPACE, false, "41790000009"),
      content: {
        ...bridgeInfo(SPACE, false, "41790000009").content,
        "com.beeper.room_type.v2": "personal_filtering_space",
      },
    },
    state
  );
  add(SPACE, member(SPACE, BOT, "WhatsApp bridge bot"), state);
  add(SPACE, invited(SPACE, BOT), state);

  /** A direct portal room held by one login, as a bridge with split portals makes it. */
  const portal = (
    room: string,
    receiver: string,
    title: string,
    inviter = BOT
  ) => {
    add(room, bridgeInfo(room, true, receiver), state);
    for (const [who, shown] of [
      [BOT, "WhatsApp bridge bot"],
      [ALICE, "Alice Example"],
    ] as const) {
      add(room, member(room, who, shown), state);
    }
    add(room, named(room, title), state);
    add(room, invited(room, inviter), state);
  };

  /** A message arriving in a room; its event. */
  /** A message arriving in a room, sent at `at` (milliseconds); its event. */
  const arriveAt = (
    at: number,
    room: string,
    sender: string,
    content: Content,
    type = "m.room.message"
  ) =>
    add(
      room,
      {
        content,
        event_id: `$e${seq + 1}`,
        origin_server_ts: at,
        room_id: room,
        sender,
        type,
      },
      timeline
    );

  /** A message arriving in a room; its event. */
  const arrive = (
    room: string,
    sender: string,
    content: Content,
    type = "m.room.message"
  ) =>
    arriveAt(
      Date.parse("2026-12-01T10:00:00.000Z") + seq * 1000,
      room,
      sender,
      content,
      type
    );

  const all = () =>
    [...timeline.values()]
      .flat()
      .filter((each) => each.type !== "m.room.member")
      .toSorted((a, b) => a.seq - b.seq);
  const find = (id: string) => all().find((each) => each.event_id === id);
  const stateOf = (room: string) => state.get(room) ?? [];
  /** This account's own member event in a room: invited, joined or gone. */
  const own = (room: string) =>
    stateOf(room).find(
      (each) => each.type === "m.room.member" && each.state_key === USER
    );
  const isJoined = (room: string) => {
    const mine = own(room);
    return mine !== undefined && membershipOf(mine) === "join";
  };
  /** Another account changes this one's membership: a new invitation, or a removal. */
  const setMembership = (
    room: string,
    membership: "invite" | "leave",
    sender = BOT
  ) => add(room, { ...invited(room, sender), content: { membership } }, state);

  const joinedOf = (
    room: string,
    events: readonly Event[],
    limit: number,
    stateTypes: readonly string[] | undefined,
    types: readonly string[] | undefined,
    joinedSince: boolean
  ): Json => {
    // As Tuwunel does: the newest events of any type first, and only then the types asked for.
    const newest = limit === 0 ? [] : events.slice(-limit);
    const shown = newest.filter((each) => types?.includes(each.type) ?? true);
    return {
      state: {
        events: stateOf(room)
          .filter((each) => stateTypes?.includes(each.type) ?? true)
          .map(wire),
      },
      summary: {
        "m.joined_member_count": stateOf(room).filter(
          (each) =>
            each.type === "m.room.member" && membershipOf(each) === "join"
        ).length,
      },
      timeline: {
        events: shown.map(wire),
        limited: joinedSince || newest.length < events.length,
      },
      unread_notifications: { notification_count: room === ROOM ? 1 : 0 },
    };
  };

  /** A room this account is not in, as a sync gives it: an invitation, or one it is gone from. */
  const notJoined = (room: string, mine: Event) =>
    membershipOf(mine) === "invite"
      ? {
          invite: {
            [room]: {
              invite_state: {
                events: [
                  ...stateOf(room).filter((each) =>
                    ["m.room.create", "m.room.name"].includes(each.type)
                  ),
                  mine,
                ].map(({ content, sender, state_key, type }) => ({
                  content,
                  sender,
                  state_key: state_key ?? "",
                  type,
                })),
              },
            },
          },
          leave: {},
        }
      : { invite: {}, leave: { [room]: {} } };

  const syncAnswer = ({ query }: Pick<Asked, "query">) => {
    const { limit, rooms, since, stateTypes, types } = askedOf(query);
    const join: Content = {};
    const invite: Content = {};
    const leave: Content = {};
    for (const room of new Set([...state.keys(), ...timeline.keys()])) {
      const asked = rooms?.includes(room) ?? true;
      const mine = own(room);
      const changed = (mine?.seq ?? 0) > (since ?? 0);
      if (mine === undefined || membershipOf(mine) !== "join") {
        if (asked && changed && mine !== undefined) {
          const gone = notJoined(room, mine);
          Object.assign(invite, gone.invite);
          Object.assign(leave, since === undefined ? {} : gone.leave);
        }
        continue;
      }
      const joinedSince = since !== undefined && changed;
      const events = (timeline.get(room) ?? []).filter(
        (each) =>
          since === undefined ||
          each.seq > since ||
          (joinedSince && joins.recent)
      );
      const wanted = events.some((each) => types?.includes(each.type) ?? true);
      if (asked && (since === undefined || joinedSince || wanted)) {
        join[room] = joinedOf(
          room,
          events,
          limit,
          stateTypes,
          types,
          joinedSince
        );
      }
    }
    return { next_batch: String(seq), rooms: { invite, join, leave } };
  };
  const syncOf = (asked: Asked): Answer => syncAnswer(asked);

  /** Whether a sync waits: one since a token, asking to wait, with nothing new for it yet. */
  const holds = (
    method: string | undefined,
    path: string,
    query: Asked["query"]
  ) =>
    longPoll.on &&
    method === "GET" &&
    path === SYNC &&
    query.since !== undefined &&
    Number(query.timeout ?? "0") > 0 &&
    Object.values(syncAnswer({ query }).rooms).every(
      (rooms) => Object.keys(rooms).length === 0
    );

  const historyOf = ({ found, query }: Asked): Answer => {
    const room = found.room ?? "";
    const events = (timeline.get(room) ?? []).filter((each) =>
      ["m.room.message", "m.sticker", "m.reaction"].includes(each.type)
    );
    const limit = Number(query.limit ?? "10");
    const from = query.from === undefined ? events.length : Number(query.from);
    const forward = query.dir === "f";
    const chunk = forward
      ? events.slice(from, from + limit)
      : events.slice(Math.max(0, from - limit), from).toReversed();
    const end = forward ? from + chunk.length : from - chunk.length;
    const senders = new Set(chunk.map((each) => each.sender));
    const more = end > 0 && end < events.length ? { end: String(end) } : {};
    return {
      ...more,
      chunk: chunk.map(wire),
      start: String(from),
      state: stateOf(room)
        .filter(
          (each) =>
            each.type === "m.room.member" && senders.has(each.state_key ?? "")
        )
        .map(wire),
    };
  };

  const redact = ({ found }: Asked): Answer => {
    const target = find(found.event ?? "");
    if (target !== undefined) {
      target.unsigned = { redacted_because: { sender: USER } };
      target.content = {};
    }
    return { event_id: `$redaction${seq}` };
  };

  const search = ({ body }: Asked): Answer => {
    const words =
      Schema.decodeUnknownSync(SearchBody)(body).search_categories.room_events
        .search_term;
    const results = all()
      .filter(
        (each) =>
          each.type === "m.room.message" &&
          isJoined(each.room_id) &&
          (bodyOf(each) ?? "").includes(words)
      )
      .toReversed()
      .map((each) => ({ result: wire(each) }));
    return { search_categories: { room_events: { results } } };
  };

  const one = ({ found }: Asked): Answer => {
    const event = find(found.event ?? "");
    return event === undefined ? MISSING : wire(event);
  };

  /** The events of a room next to one, any type, as many on each side as asked for in all. */
  const context = ({ found, query }: Asked): Answer => {
    const events = timeline.get(found.room ?? "") ?? [];
    const at = events.findIndex((each) => each.event_id === found.event);
    if (at === -1) {
      return MISSING;
    }
    const each = Math.floor(Number(query.limit ?? "10") / 2);
    return {
      event: events.slice(at, at + 1).map(wire)[0] ?? {},
      events_after: events.slice(at + 1, at + 1 + each).map(wire),
      events_before: events
        .slice(Math.max(0, at - each), at)
        .toReversed()
        .map(wire),
    };
  };

  const reactions = ({ found }: Asked): Answer => ({
    chunk: all()
      .filter(
        (each) =>
          each.type === "m.reaction" &&
          each.unsigned === undefined &&
          reactsTo(each) === found.event
      )
      .map(wire),
  });

  const edits = ({ found }: Asked): Answer => ({
    chunk: all()
      .filter((each) => {
        const related = relates(each);
        return (
          related?.rel_type === "m.replace" && related.event_id === found.event
        );
      })
      .toReversed()
      .map(wire),
  });

  const sent = ({ body, found }: Asked): Answer => ({
    event_id: arrive(
      found.room ?? "",
      USER,
      Schema.decodeUnknownSync(AsContent)(body),
      found.type
    ).event_id,
  });

  const joinedBy = new Map<string, () => void>();
  /** Settles once this account is in a room, now or by a join to come. */
  const whenJoined = async (room: string) => {
    if (!isJoined(room)) {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      joinedBy.set(room, () => {
        resolve(undefined);
      });
      await promise;
    }
  };

  /** Accepts an invitation, as this account's own member event. */
  const joined = ({ body, found }: Asked): Answer => {
    const room = found.room ?? "";
    const mine = own(room);
    const content = Schema.decodeUnknownSync(AsContent)(body);
    if (
      found.user !== USER ||
      content.membership !== "join" ||
      mine === undefined ||
      membershipOf(mine) === "leave"
    ) {
      return FORBIDDEN;
    }
    // A bridge drops only what carries its own name; anything else it handles as this person's doing.
    const [, network] =
      /^@(?<network>[a-z]+)(?:bot:|_)/u.exec(mine.sender) ?? [];
    if (content["fi.mau.double_puppet_source"] !== `mautrix-${network}`) {
      seenByBridge.push(room);
    }
    const event = add(room, { ...mine, content, sender: USER }, state);
    // The join is an event of the room as any other, its newest one now.
    timeline.set(room, [...(timeline.get(room) ?? []), event]);
    joinedBy.get(room)?.();
    return { event_id: event.event_id };
  };

  /** Change room state after the upload reaches the server, before it answers. */
  const afterUpload: AfterUpload = {};
  const upload = ({ raw, type }: Asked): Answer => {
    const id = `m${media.size + 1}`;
    media.set(id, new File(raw, type));
    afterUpload.run?.();
    return { content_uri: `mxc://${SERVER}/${id}` };
  };

  const downloaded = ({ found }: Asked): Answer =>
    media.get(found.media ?? "") ?? MISSING;

  const ROOMS = "/_matrix/client/v3/rooms/(?<room>[^/]+)";
  const routes: readonly (readonly [
    string,
    RegExp,
    (asked: Asked) => Answer,
  ])[] = [
    ["GET", new RegExp(`^${SYNC}$`, "u"), syncOf],
    [
      "GET",
      /^\/_matrix\/client\/v3\/account\/whoami$/u,
      () => ({ user_id: account.user }),
    ],
    ["GET", new RegExp(`^${ROOMS}/messages$`, "u"), historyOf],
    ["GET", new RegExp(`^${ROOMS}/event/(?<event>[^/]+)$`, "u"), one],
    ["GET", new RegExp(`^${ROOMS}/context/(?<event>[^/]+)$`, "u"), context],
    [
      "GET",
      /^\/_matrix\/client\/v1\/rooms\/(?<room>[^/]+)\/relations\/(?<event>[^/]+)\/m\.annotation\/m\.reaction$/u,
      reactions,
    ],
    [
      "GET",
      /^\/_matrix\/client\/v1\/rooms\/(?<room>[^/]+)\/relations\/(?<event>[^/]+)\/m\.replace$/u,
      edits,
    ],
    [
      "PUT",
      new RegExp(`^${ROOMS}/send/(?<type>[^/]+)/(?<txn>[^/]+)$`, "u"),
      sent,
    ],
    [
      "PUT",
      new RegExp(`^${ROOMS}/state/m\\.room\\.member/(?<user>[^/]+)$`, "u"),
      joined,
    ],
    [
      "PUT",
      new RegExp(`^${ROOMS}/redact/(?<event>[^/]+)/(?<txn>[^/]+)$`, "u"),
      redact,
    ],
    ["POST", new RegExp(`^${ROOMS}/read_markers$`, "u"), () => ({})],
    ["POST", /^\/_matrix\/media\/v3\/upload$/u, upload],
    [
      "GET",
      /^\/_matrix\/client\/v1\/media\/download\/(?<server>[^/]+)\/(?<media>[^/]+)$/u,
      downloaded,
    ],
    ["POST", /^\/_matrix\/client\/v3\/search$/u, search],
  ];

  const answerTo = (
    method: string | undefined,
    asked: Omit<Asked, "found">,
    path: string
  ): Answer => {
    for (const [wanted, pattern, route] of routes) {
      const found = wanted === method ? pattern.exec(path) : null;
      if (found !== null) {
        const parts = Object.fromEntries(
          Object.entries(found.groups ?? {}).map(([key, value]) => [
            key,
            decodeURIComponent(value),
          ])
        );
        // A room's content is only for who is in it.
        return parts.room !== undefined &&
          parts.user === undefined &&
          !isJoined(parts.room)
          ? FORBIDDEN
          : route({ ...asked, found: parts });
      }
    }
    return MISSING;
  };

  /** While `now` is true, the homeserver answers every request 503, as one that is down. */
  const down: Outage = { now: false };
  const isDown = (query: Asked["query"]) =>
    down.now || (down.since !== undefined && query.since === down.since);
  /** When set, every request is refused with this status and body (a server's own words). */
  const refusing: Refusing = {};
  /** While set, what matches is done and its answer comes in another shape, or never. */
  const odd: Odd = {};

  const handle = (
    request: IncomingMessage,
    raw: Buffer,
    response: ServerResponse
  ) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const query = Object.fromEntries(url.searchParams);
    const type = request.headers["content-type"] ?? "application/octet-stream";
    const body =
      type.includes("json") && raw.length > 0
        ? Schema.decodeUnknownSync(AnyJson)(raw.toString("utf-8"))
        : undefined;
    recorded.push({
      body,
      method: request.method ?? "",
      path: url.pathname,
      query,
    });
    if (account.down) {
      response.destroy();
      return;
    }
    if (isDown(query)) {
      send(response, 503, { errcode: "M_UNKNOWN", error: "Not now" });
      return;
    }
    if (refusing.with !== undefined) {
      const { status, ...said } = refusing.with;
      send(response, status, said);
      return;
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      send(response, 401, {
        errcode: "M_UNKNOWN_TOKEN",
        error: "Unknown access token",
      });
      return;
    }
    if (odd.with?.path.test(url.pathname) === true) {
      answerTo(request.method, { body, query, raw, type }, url.pathname);
      answerOddly(response, odd.with.answer);
      return;
    }
    const refusedJoin = [...refusedJoins].find(
      ([room]) =>
        request.method === "PUT" &&
        url.pathname.includes(`/${encodeURIComponent(room)}/state/`)
    )?.[1];
    if (refusedJoin !== undefined) {
      const { status, ...said } = refusedJoin;
      send(response, status, said);
      return;
    }
    const joining =
      request.method === "PUT" &&
      url.pathname.includes("/state/m.room.member/");
    if (joining) {
      joins.now += 1;
      joins.most = Math.max(joins.most, joins.now);
    }
    const respond = () => {
      if (joining) {
        joins.now -= 1;
      }
      const answer = answerTo(
        request.method,
        { body, query, raw, type },
        url.pathname
      );
      if (answer === MISSING) {
        send(response, 404, { errcode: "M_NOT_FOUND", error: "Not found" });
      } else if (answer === FORBIDDEN) {
        send(response, 403, { errcode: "M_FORBIDDEN", error: "Not in it" });
      } else if (answer instanceof File) {
        response.writeHead(200, { "content-type": answer.type });
        response.end(answer.data);
      } else {
        send(response, 200, answer);
      }
    };
    if (joining && joins.lost) {
      // It is done, and the answer never comes back.
      joins.now -= 1;
      answerTo(request.method, { body, query, raw, type }, url.pathname);
      send(response, 504, { error: "Took too long" });
      return;
    }
    if (joining) {
      // Answered a turn later, so requests made together are here together.
      setImmediate(respond);
      return;
    }
    if (!holds(request.method, url.pathname, query)) {
      respond();
      return;
    }
    // Held until something new arrives or the sync's own timeout runs out, then answered.
    const hold: Hold = { stop: undefined };
    const release = () => {
      if (waiting.delete(release)) {
        hold.stop?.();
        respond();
      }
    };
    waiting.add(release);
    hold.stop = timer(Number(query.timeout), release);
  };

  /** Puts a file into the media store, as an upload would. */
  const store = (id: string, data: Buffer, type: string) => {
    media.set(id, new File(data, type));
  };

  /** How many syncs are held now. */
  const held = () => waiting.size;

  /**
   * What a bridge writes into a room of what the network does there. The newest event of a room is in
   * a sync's timeline, and then not in its state.
   */
  const features = (room: string, content: Content, where = state) =>
    add(
      room,
      {
        content,
        event_id: `$features${seq + 1}`,
        origin_server_ts: seq + 1,
        room_id: room,
        sender: BOT,
        state_key: `features-${seq + 1}`,
        type: "com.beeper.room_features",
      },
      where
    );

  return {
    account,
    afterUpload,
    features,
    all,
    arrive,
    arriveAt,
    down,
    find,
    stateOf,
    refusing,
    handle,
    held,
    isJoined,
    joins,
    longPoll,
    media,
    odd,
    portal,
    recorded,
    refusedJoins,
    seenByBridge,
    setMembership,
    timeline,
    whenJoined,
    setPortal: (room: string, network: string, receiver: string) => {
      const info = stateOf(room).find((each) => each.type === "m.bridge");
      assert.ok(info !== undefined);
      info.content = {
        ...bridgeInfo(room, true, receiver).content,
        protocol: { id: network },
      };
    },
    store,
  };
};

export type Homeserver = ReturnType<typeof homeserver>;
