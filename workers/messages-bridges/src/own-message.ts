// The message an edit or a deletion is about, read before either is sent: that the account sent it,
// and that the network would carry the change to everybody who has the message, and to nothing else.
// The homeserver takes both in any case, and says nothing of what the bridge then makes of them.
import { Clock, Effect, Schema } from "effect";
import { Refused } from "messages/backend";

import { isEdit } from "./history-map.ts";
import { BACKEND } from "./http.ts";
import { Machine } from "./machine.ts";
import { around, editsOf, event, MESSAGE_TYPES, sync } from "./matrix.ts";
import type { RoomEvent } from "./matrix.ts";
import { networkOf } from "./networks/index.ts";
import { selfOf } from "./portals.ts";
import type { PortalInfo } from "./portals.ts";
import { onePortal, refuse } from "./shared.ts";

/** What a bridge writes into each of its rooms of what the network does there. */
const FEATURES = "com.beeper.room_features";
const Age = Schema.optionalKey(Schema.Finite);
/** mautrix-go v0.34.0 event/capabilities.go L50-58, L226-232: one that is left out is 0, not done. */
const Level = Schema.Finite.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(0))
);
const Features = Schema.Struct({
  delete: Level,
  delete_max_age: Age,
  edit: Level,
  edit_max_age: Age,
  edit_max_count: Schema.optionalKey(Schema.Int),
  max_text_length: Schema.optionalKey(Schema.Int),
});

/** What the bridge says of a room; undefined for one it says nothing of. */
const featuresOf = (chat: string) =>
  sync({
    filter: {
      account_data: { types: [] },
      presence: { types: [] },
      room: {
        account_data: { types: [] },
        ephemeral: { types: [] },
        rooms: [chat],
        state: { types: [FEATURES] },
        timeline: { limit: 1, types: [FEATURES] },
      },
    },
    fullState: true,
    seconds: 0,
    since: undefined,
  }).pipe(
    Effect.flatMap(({ rooms }) => {
      const room = rooms?.join?.[chat];
      // One the timeline holds is not in the state beside it.
      const [said] = [
        ...(room?.timeline?.events ?? []),
        ...(room?.state?.events ?? []),
      ]
        .filter(
          (each) => each.type === FEATURES && each.state_key !== undefined
        )
        .toSorted((a, b) => b.origin_server_ts - a.origin_server_ts);
      return said === undefined
        ? Effect.succeed(undefined)
        : Schema.decodeUnknownEffect(Features)(said.content).pipe(
            Effect.mapError(
              () =>
                new Refused({
                  backend: BACKEND,
                  reason:
                    "the bridge says what this chat allows in a shape this version does not know, so the message is left as it is",
                })
            )
          );
    })
  );

type Change = "delete" | "edit";
interface Target {
  readonly chat: string;
  /** What an edit makes of the message. */
  readonly text?: string;
}

interface Why {
  readonly route: "another_route" | "not_possible";
  readonly why: string;
}

const DAY = 86_400;
const HOUR = 3600;
const MINUTE = 60;
/** The largest whole unit of a limit: 15 minutes, 24 hours, 2 days. */
const limitSaid = (seconds: number) => {
  if (seconds >= 2 * DAY) {
    return `${Math.floor(seconds / DAY)} days`;
  }
  return seconds >= 2 * HOUR
    ? `${Math.floor(seconds / HOUR)} hours`
    : `${Math.floor(seconds / MINUTE)} minutes`;
};

/** Nothing does it, the network's own app included. */
const notPossible = (why: string): Why => ({ route: "not_possible", why });

/**
 * Why the network would not carry the change to the others in this chat. X, for one, deletes only
 * the person's own copy in a chat without its encryption (mautrix-twitter v0.2612.0
 * pkg/connector/handlematrix.go L1048-1054), and WhatsApp takes no deletion after two days.
 */
const whyNotCarried = (
  change: Change,
  original: RoomEvent,
  { chat, text = "" }: Target
) =>
  Effect.gen(function* asking() {
    const features = yield* featuresOf(chat);
    if (features === undefined) {
      return;
    }
    if (features[change] < 1) {
      return notPossible(
        change === "delete"
          ? "in this chat the network does not delete a message for everyone, at most the person's own copy"
          : "in this chat the network changes no message once it is sent"
      );
    }
    const most = features[`${change}_max_age`] ?? 0;
    const age = (yield* Clock.currentTimeMillis) - original.origin_server_ts;
    if (most > 0 && age > most * 1000) {
      return notPossible(
        `the network takes ${change === "delete" ? "a deletion for everyone" : "an edit"} only within ${limitSaid(most)}, and the message is older`
      );
    }
    const longest = features.max_text_length ?? 0;
    if (longest > 0 && text.length > longest) {
      return notPossible(
        `the network takes ${longest} characters at most, and the bridge would cut the new text`
      );
    }
    const times = features.edit_max_count ?? 0;
    if (change === "delete" || times <= 0) {
      return;
    }
    const { chunk } = yield* editsOf(chat, original.event_id);
    return chunk.length >= times
      ? notPossible(
          `the network lets a message be edited ${times} times, and this one was`
        )
      : undefined;
  });

/**
 * How many other messages here are parts of the same message on the network. A bridge makes one of
 * each file and of the text, all of one moment (mautrix-go v0.34.0 bridgev2/portal.go L3308-3350),
 * and a change of one is a change of all there.
 */
const otherParts = (original: RoomEvent, chat: string) =>
  around(chat, original.event_id).pipe(
    Effect.map(
      (events) =>
        events.filter(
          (each) =>
            MESSAGE_TYPES.some((type) => type === each.type) &&
            each.event_id !== original.event_id &&
            each.sender === original.sender &&
            each.origin_server_ts === original.origin_server_ts &&
            each.unsigned?.redacted_because === undefined &&
            !isEdit(each)
        ).length
    )
  );

/**
 * The kinds of message an edit replaces, keeping the kind. Anything else would lose what it is or
 * carries (an image, a video, audio, a file, a sticker, a location), since the replacement holds
 * text alone; and a notice is what a bridge writes for a message it could not show, whose edit the
 * bridge drops while the homeserver accepts it (mautrix-go v0.34.0 bridgev2/portal.go L1299-1301,
 * with `bridge_notices` off as shipped).
 */
const TEXT_KINDS: ReadonlySet<unknown> = new Set(["m.text", "m.emote"]);
/** What bridges mark that they write as text though it is none. */
const NO_TEXT = [
  "fi.mau.telegram.contact",
  "fi.mau.telegram.dice",
  "fi.mau.whatsapp.invite",
  "org.matrix.msc3381.poll.start",
];
/** Telegram's polls and games have no mark (v0.2612.0 pkg/connector/tomatrix.go L1312, L1429). */
const UNMARKED =
  /^(?:Poll: .*\nOpen the Telegram app to vote\.|Game: .*\. Open the Telegram app to play\.)$/su;

/** Why the event itself is none that the change is made of, if so. */
const whyNotThis = (change: Change, original: RoomEvent): Why | undefined => {
  if (original.unsigned?.redacted_because !== undefined) {
    return notPossible("the message was deleted");
  }
  if (isEdit(original)) {
    return notPossible(
      "this is an edit of another message; name the message it changed"
    );
  }
  const plainText =
    original.type === "m.room.message" &&
    TEXT_KINDS.has(original.content.msgtype) &&
    !NO_TEXT.some((mark) => mark in original.content) &&
    !UNMARKED.test(String(original.content.body));
  return change === "delete" || plainText
    ? undefined
    : {
        route: "another_route",
        why: "only plain text is edited here; a message with a file, a location, a poll or anything else is edited in the network's own app",
      };
};

const whyNot = (
  change: Change,
  original: RoomEvent,
  target: Target,
  info: PortalInfo
) =>
  Effect.gen(function* asking() {
    const refusal =
      whyNotThis(change, original) ??
      (yield* whyNotCarried(change, original, target));
    if (refusal !== undefined || !networkOf(info.network).sendsAsOne) {
      return refusal;
    }
    const others = yield* otherParts(original, target.chat);
    return others === 0
      ? undefined
      : ({
          route: "another_route",
          why: `it was sent as one message with ${others} more here, a file or a text, and the network ${change === "delete" ? "deletes" : "changes"} them together; the person does that in the network's own app`,
        } as const);
  });

/**
 * The message a write changes, once it surely can be. Reading reaches nobody. A bridge hands a
 * deletion on under the message's own sender, and where the person is a group's admin WhatsApp then
 * deletes what somebody else wrote: so only one the account sent.
 */
export const ownMessage = (
  change: Change,
  input: Target & { readonly account: string; readonly message: string }
) =>
  Effect.gen(function* reading() {
    const { user } = yield* Machine;
    const original = yield* event(input.chat, input.message);
    if (!selfOf(user, input.account)(original.sender)) {
      return yield* new Refused({
        backend: BACKEND,
        reason:
          "this account did not send that message, as far as its bridge says, so it is left as it is",
      });
    }
    const { info } = yield* onePortal(input.chat);
    const refusal = yield* whyNot(change, original, input, info);
    return refusal === undefined
      ? original
      : yield* refuse(change, refusal.route, refusal.why, info.network);
  });
