import { Clock, Duration, Effect, Option, Schema } from "effect";
import { displayName, titleOf } from "messages/backend";
import type { Account, Chat, Message, Person } from "messages/backend";

import { loginsOf } from "./bridges.ts";
import type { BridgeLogin } from "./bridges.ts";
// The messages model on Matrix: an account is a bridge's login, named `<network>:<login id>`; a
// chat is a portal room, whose bridge info state event (`m.bridge`, or `uk.half-shot.bridge` from
// older bridges) says which network it belongs to and, where the bridge splits portals per login,
// which login holds it. A room without bridge info (the bridge bot's management room, any other
// room the account is in) is not a chat of any network, and is left out.
import type { Building } from "./building.ts";
import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import type { Joined, RoomEvent } from "./matrix.ts";
import { networkOf } from "./networks/index.ts";
import { settings } from "./settings.ts";
import { ENDS } from "./sign-in-words.ts";

/** The state events a portal's bridge info comes in: bridgev2's, and older bridges'. */
export const BRIDGE_INFO = new Set(["m.bridge", "uk.half-shot.bridge"]);
/** How many participants a chat lists; participant_count says how many in all. */
const MOST_LISTED = 10;

/** The account id of a bridge's login. */
export const accountId = (network: string, login: string) =>
  `${network}:${login}`;

/** The network and login of an account id, or none. */
export const accountParts = (id: string) => {
  const at = id.indexOf(":");
  return at <= 0
    ? undefined
    : { login: id.slice(at + 1), network: id.slice(0, at) };
};

/** A bridge state in the model's words: BRIDGE_STATE events of bridgev2. */
const statusOf = (state: string | undefined): Account["status"] => {
  if (state === "CONNECTED") {
    return "connected";
  }
  if (
    state === "CONNECTING" ||
    state === "BACKFILLING" ||
    state === "TRANSIENT_DISCONNECT" ||
    state === undefined
  ) {
    return "connecting";
  }
  if (state === "BAD_CREDENTIALS" || state === "LOGGED_OUT") {
    return "needs_person";
  }
  return "disconnected";
};

/** What a bridge said of its logins, and when it was asked. */
export interface SeenLogins {
  readonly asked: number;
  readonly bridge: Bridge;
  readonly logins: readonly BridgeLogin[];
}

/** One bridge's logins, with when it was asked: a slow answer may be older than a sign-in since. */
export const seenAt = (bridge: Bridge) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((asked) =>
      loginsOf(bridge).pipe(
        Effect.map((logins): SeenLogins => ({ asked, bridge, logins }))
      )
    )
  );

/**
 * Each bridge's logins, each asked for at most foundSeconds: the hub gives this worker up after its
 * own timeout, and one bridge that hangs would take every other network with it. A bridge that does
 * not answer is left out, and said in `unanswered`.
 */
export const everyLogin = Effect.gen(function* listing() {
  const { bridges } = yield* Machine;
  const { foundSeconds } = yield* settings.get;
  const read = yield* Effect.forEach(
    bridges,
    (bridge) =>
      seenAt(bridge).pipe(
        Effect.timeout(Duration.seconds(foundSeconds)),
        Effect.result
      ),
    { concurrency: "unbounded" }
  );
  const answered: SeenLogins[] = [];
  const unanswered: string[] = [];
  for (const [index, each] of read.entries()) {
    if (each._tag === "Success") {
      answered.push(each.success);
    } else {
      unanswered.push(bridges[index]?.network ?? "a bridge");
    }
  }
  return { answered, unanswered };
});

/**
 * Whether a login needs a new sign-in. `held`: its network holds the account back (locked,
 * suspended, a check to do in its own app). The bridge says bad credentials then too, but a new
 * sign-in would not help, and one too many is what gets an account limited. It mostly passes by
 * itself; a real sign-out behind it shows once the bridge has started again.
 */
export const signInAt = (
  network: string,
  login: BridgeLogin | undefined
): "good" | "needed" | "held" => {
  if (login === undefined) {
    return "needed";
  }
  if (statusOf(login.state?.state_event) !== "needs_person") {
    return "good";
  }
  const error = login.state?.error;
  return error !== undefined && networkOf(network).heldBack.has(error)
    ? "held"
    : "needed";
};

/** How long WhatsApp keeps a linked device after the bridge's warning: it warns after 12 days
 * without the phone, and WhatsApp unlinks after about 14
 * (https://github.com/mautrix/whatsapp/blob/main/pkg/connector/phoneping.go). */
const PHONE_WARNING_MS = 2 * 86_400_000;

/** When the network ends a login unless the person opens its app on their phone, if it said so. */
export const endsAtOf = (login: BridgeLogin | undefined) =>
  login?.state?.error === "wa-phone-offline" &&
  login.state.timestamp !== undefined
    ? new Date(login.state.timestamp * 1000 + PHONE_WARNING_MS).toISOString()
    : undefined;

/**
 * How a login is, as a status read or Check now finds it: it works (connected, or warned that its
 * network will end it, which the bridge says in place of connected), it needs a new sign-in, its
 * network holds the account back, or neither can be said: it is on its way, or has a fault the
 * bridge cannot name.
 */
export const healthOf = (
  network: string,
  login: BridgeLogin | undefined
): "works" | "sign_in_again" | "held" | "on_its_way" | "fault" => {
  if (login?.state?.state_event === "CONNECTED") {
    return "works";
  }
  const signIn = signInAt(network, login);
  if (signIn !== "good") {
    return signIn === "held" ? "held" : "sign_in_again";
  }
  if (endsAtOf(login) !== undefined) {
    return "works";
  }
  return statusOf(login?.state?.state_event) === "connecting"
    ? "on_its_way"
    : "fault";
};

/**
 * Whether a login gets nothing now: signed out, gone from its bridge, held back, failing, or between
 * two connections. One that is fetching older messages is connected.
 */
export const isCutOff = (network: string, login: BridgeLogin | undefined) =>
  login?.state?.state_event !== "BACKFILLING" &&
  healthOf(network, login) !== "works";

/** A login as an account of the model. One held back needs the person too: in the network's app. */
export const accountOf = (network: string, login: BridgeLogin): Account => {
  const status = statusOf(login.state?.state_event);
  const reason = login.state?.reason;
  const account: Building<Account> = {
    backend: "bridges",
    id: accountId(network, login.id),
    network: networkName(network),
    status,
  };
  if (status !== "connected" && reason !== undefined) {
    account.note = `the ${network} bridge says ${reason}`;
  }
  if (signInAt(network, login) === "held") {
    account.note = ENDS.heldBack(networkOf(network).label);
  }
  // The person's own number or handle, as the bridge names the login: what the hub's approval line
  // says a write is sent from.
  const name = networkOf(network).nameOf(login);
  if (name !== undefined && name !== "") {
    account.self = {
      id: login.id,
      is_self: true,
      name,
    };
  }
  return account;
};

/** A network's name as people know it. */
export const networkName = (network: string) => networkOf(network).label;

const Info = Schema.Struct({
  channel: Schema.optionalKey(
    Schema.Struct({
      "fi.mau.receiver": Schema.optionalKey(Schema.String),
      id: Schema.optionalKey(Schema.String),
    })
  ),
  "com.beeper.room_type": Schema.optionalKey(Schema.String),
  "com.beeper.room_type.v2": Schema.optionalKey(Schema.String),
  protocol: Schema.Struct({ id: Schema.String }),
});

/**
 * Spaces hold rooms, never messages, and carry bridge info as a chat does: the bridge's own space
 * for each login (mautrix-go v0.34.0 bridgev2/space.go L136-146, v0.33.0 L158-170), and a portal that
 * is one, such as a WhatsApp community (bridgev2/portal.go L4953).
 */
const SPACES = new Set(["personal_filtering_space", "space"]);

/**
 * What a portal room's bridge info says: its network, the login holding it, the network's id for the
 * chat, and whether it is with one person. The first type is "dm" for a group without a name too,
 * which only the second tells (mautrix-go v0.34.0 bridgev2/portal.go L4953-4957). How many members a
 * room has says nothing, since a bridge does not put everybody who sees a chat into it (`peopleIn`).
 */
export const portalInfo = (state: readonly RoomEvent[]) => {
  const info = state
    .flatMap((each) =>
      BRIDGE_INFO.has(each.type)
        ? [Schema.decodeUnknownOption(Info)(each.content)]
        : []
    )
    .find(Option.isSome);
  return info === undefined ||
    SPACES.has(info.value["com.beeper.room_type.v2"] ?? "")
    ? undefined
    : {
        channel: info.value.channel?.id,
        direct:
          info.value["com.beeper.room_type"] === "dm" &&
          info.value["com.beeper.room_type.v2"] !== "group_dm",
        network: info.value.protocol.id,
        receiver: info.value.channel?.["fi.mau.receiver"],
      };
};
export type PortalInfo = NonNullable<ReturnType<typeof portalInfo>>;

/**
 * The account holding a portal: its receiver (`fi.mau.receiver`, which every portal names when the
 * bridge splits portals per login), else the one login the bridge itself lists for the network
 * (`atBridge`, filtered by eligibility in shared.ts). bridgev2 sends into a room with no receiver from
 * the first logged-in login of the user in that room, picked from that same list (mautrix-go
 * v0.33.0 bridgev2/portal.go L672-702, user.go L173-177; v0.31.0 portal.go L653-683): while the
 * bridge lists more than one, or did not say, any of them could send, so the room is no account's
 * rather than a guess, and is neither listed nor raised. The bridge list matters too:
 * a login the bridge holds that no name keeps (a scan not yet done, a logout that failed) could be
 * the one that sends.
 */
export const accountOfPortal = (
  info: PortalInfo,
  atBridge: ReadonlyMap<string, readonly BridgeLogin[]>
) => {
  if (info.receiver !== undefined) {
    return accountId(info.network, info.receiver);
  }
  const listed = atBridge.get(info.network);
  const [only] = listed ?? [];
  return listed?.length === 1 && only !== undefined
    ? accountId(info.network, only.id)
    : undefined;
};

const Member = Schema.Struct({
  displayname: Schema.optionalKey(Schema.NullOr(Schema.String)),
  membership: Schema.optionalKey(Schema.String),
});
const RoomName = Schema.Struct({ name: Schema.optionalKey(Schema.String) });

/** A member event's name and membership, as far as they are there. */
const memberOf = (each: RoomEvent) =>
  Option.getOrElse(Schema.decodeUnknownOption(Member)(each.content), () => ({
    displayname: undefined,
    membership: undefined,
  }));

/** Members' names, by their Matrix ids, from member state events. */
export const namesOf = (state: readonly RoomEvent[]) => {
  const names = new Map<string, string>();
  for (const each of state) {
    if (each.type !== "m.room.member" || each.state_key === undefined) {
      continue;
    }
    const name = displayName(
      memberOf(each).displayname ?? undefined,
      each.state_key
    );
    if (name !== undefined) {
      names.set(each.state_key, name);
    }
  }
  return names;
};

/** The bridge bot of a network, which every portal of it holds. */
export const botOf = (network: string) => (id: string) =>
  id.startsWith(`@${network}bot:`);

/** Who counts as the account's owner in a chat: the worker's user, and the login's own ghost. */
export const selfOf = (user: string, account: string) => {
  const parts = accountParts(account);
  const ghost =
    parts === undefined
      ? undefined
      : `@${networkOf(parts.network).ghost(parts.login)}:`;
  return (sender: string) =>
    sender === user || (ghost !== undefined && sender.startsWith(ghost));
};

/** A person by their Matrix id, named where the room says. */
export const personOf = (
  id: string,
  names: ReadonlyMap<string, string>,
  self: (sender: string) => boolean
): Person => {
  const person: Building<Person> = { id };
  const name = names.get(id);
  if (name !== undefined) {
    person.name = name;
  }
  if (self(id)) {
    person.is_self = true;
  }
  return person;
};

/**
 * Who is in a chat besides the bridge's bot: the account's owner once, and the others; `unseen` how
 * many more there surely are. A direct chat's id says whom it is with. Where they are in the room, a
 * second id the network gives the owner is the owner's; where they are not, they see it all the same.
 * So does somebody whom an id that cannot be read does not tell: a chat is one with oneself only
 * where its id says so.
 */
const peopleIn = (
  { channel, direct, network }: PortalInfo,
  account: string,
  all: readonly string[],
  self: (id: string) => boolean
) => {
  const { ghost, notAnother, otherIn, secondId } = networkOf(network);
  const prefix = `@${ghost("")}`;
  const userOf = (id: string) =>
    id.startsWith(prefix) ? id.slice(prefix.length).split(":")[0] : undefined;
  const login = accountParts(account)?.login;
  const named =
    direct && channel !== undefined && login !== undefined
      ? otherIn(channel, login)
      : undefined;
  const other = named === login ? undefined : named;
  const isThere = other !== undefined && all.some((id) => userOf(id) === other);
  const isOwner = (id: string) => {
    const user = userOf(id);
    return (
      self(id) ||
      (isThere && user !== undefined && user !== other && secondId(user))
    );
  };
  // By the id the worker itself has, where that is in the room.
  const owner = all.find(self) ?? all.find(isOwner);
  const others = all.filter(
    (id) =>
      !isOwner(id) &&
      !(channel !== undefined && notAnother(channel, userOf(id) ?? ""))
  );
  const isMissing =
    named === undefined
      ? direct && others.length === 0
      : other !== undefined && !isThere;
  return {
    isOwner,
    people: owner === undefined ? others : [owner, ...others],
    unseen: isMissing ? 1 : 0,
  };
};

/** A portal room as a chat of the model. */
export const chatOf = (room: {
  readonly id: string;
  readonly info: PortalInfo;
  readonly account: string;
  readonly joined: Joined;
  readonly bot: (id: string) => boolean;
  readonly self: (sender: string) => boolean;
  readonly last: Message | undefined;
}): Chat => {
  const state = room.joined.state?.events ?? [];
  const names = namesOf(state);
  const members = state
    .filter(
      (each) =>
        each.type === "m.room.member" &&
        memberOf(each).membership === "join" &&
        each.state_key !== undefined &&
        !room.bot(each.state_key)
    )
    .flatMap((each) => (each.state_key === undefined ? [] : [each.state_key]));
  const heroes = room.joined.summary?.["m.heroes"] ?? [];
  const all = [...new Set([...members, ...heroes])].filter(
    (each) => !room.bot(each)
  );
  const { isOwner, people, unseen } = peopleIn(
    room.info,
    room.account,
    all,
    room.self
  );
  // The bridge bot is a member of every portal; nobody in the chat sees it.
  const joined =
    (room.joined.summary?.["m.joined_member_count"] ?? all.length + 1) - 1;
  const twice = all.length - people.length;
  const named = state.find((each) => each.type === "m.room.name");
  const roomName =
    named === undefined
      ? undefined
      : Option.getOrUndefined(
          Schema.decodeUnknownOption(RoomName)(named.content)
        )?.name;
  const network = networkName(room.info.network);
  const participants = people
    .slice(0, MOST_LISTED)
    .map((each) => personOf(each, names, isOwner));
  const kind = room.info.direct ? "direct" : "group";
  const chat: Building<Chat> = {
    account: room.account,
    id: room.id,
    kind,
    network,
    participant_count: Math.max(people.length, joined - twice) + unseen,
    participants,
    title: titleOf({
      id: room.id,
      network,
      participants,
      title: roomName ?? "",
    }),
    unread_count: room.joined.unread_notifications?.notification_count ?? 0,
  };
  if (room.last !== undefined) {
    chat.last_message = room.last;
    chat.last_activity = room.last.sent_at;
  }
  return chat;
};
