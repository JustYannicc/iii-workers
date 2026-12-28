// What a bridge writes into each of its rooms of what the network does there: which changes it takes
// and for how long, how long a text may be, and which files it takes. The homeserver takes every event;
// what the network does not, the bridge then drops or cuts, and nobody who sent it is told.
import { Effect, Option, Schema } from "effect";
import { Refused } from "messages/backend";

import { BACKEND } from "./http.ts";
import { sync } from "./matrix.ts";
import type { RoomEvent } from "./matrix.ts";

/** mautrix-go v0.34.0 event/capabilities.go L21-76. */
const FEATURES = "com.beeper.room_features";
/** L226-232 there: below 0 it is refused or lost, 0 or left out not done as such, from 1 on done. */
const Level = Schema.Finite.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(0))
);
const Most = Schema.optionalKey(Schema.Finite);
const Count = Schema.optionalKey(Schema.Int);

/** What the bridge says of a room; undefined for one it says nothing of. */
const saidOf = (chat: string) =>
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
    Effect.map(({ rooms }) => {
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
      return said?.content;
    })
  );

/** A part of what it says, read as `schema`; one this version cannot read is refused. */
const readAs =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (content: RoomEvent["content"][string]) =>
    content === undefined
      ? Effect.succeed(undefined)
      : Schema.decodeUnknownEffect(schema)(content).pipe(
          Effect.mapError(
            () =>
              new Refused({
                backend: BACKEND,
                reason:
                  "the bridge says what this chat allows in a shape this version does not know, so nothing was sent or changed",
              })
          )
        );

/** What it says of changing a message. */
export const changesIn = (chat: string) =>
  saidOf(chat).pipe(
    Effect.flatMap(
      readAs(
        Schema.Struct({
          delete: Level,
          delete_max_age: Most,
          edit: Level,
          edit_max_age: Most,
          edit_max_count: Count,
          max_text_length: Count,
        })
      )
    )
  );

/** What it says of files, by what they are sent as; left out, the bridge takes none. */
const filesIn = (chat: string) =>
  saidOf(chat).pipe(
    Effect.flatMap(
      readAs(
        Schema.Struct({
          file: Schema.optionalKey(
            Schema.Record(Schema.String, Schema.Unknown)
          ),
        })
      )
    )
  );

/** What it says of one kind of file. */
const OneKind = Schema.Struct({
  caption: Level,
  max_caption_length: Count,
  max_size: Most,
  mime_types: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Finite))
  ),
});
type FileFeatures = typeof OneKind.Type;

/** L227-231 there: refused in any form; one above it and below 0 is lost, from 0 on it goes. */
const REJECTED = -2;

/** How the network takes a type: by its whole name, without what follows, its kind, any. */
const levelOf = ({ mime_types }: FileFeatures, mime: string) => {
  const [plain = mime] = mime.split(";", 1);
  return [mime, plain.trim(), `${plain.split("/", 1)[0]}/*`, "*/*"]
    .map((each) => mime_types?.[each])
    .find((each) => each !== undefined);
};

const MEGABYTE = 1_000_000;
const number = new Intl.NumberFormat("en");

/** Why a file is too large for what it would be sent as. */
const whyTooLarge = ({ max_size: largest = 0 }: FileFeatures, size: number) =>
  largest > 0 && size > largest
    ? `the network takes files of this type up to ${(largest / MEGABYTE).toFixed(1)} MB (${number.format(largest)} bytes) in this chat, and this one has ${number.format(size)}`
    : undefined;

/** Why the caption of a file would not arrive as it was approved. */
const whyNoCaption = (features: FileFeatures, text: string) => {
  // Below 0 it is lost; 0, or nothing said, is a caption that goes in another form (Signal, audio).
  if (text !== "" && features.caption < 0) {
    return "the network takes no caption with a file of this type and would leave it out; send the text as a message of its own";
  }
  const longest = features.max_caption_length ?? 0;
  return longest > 0 && text.length > longest
    ? `the network takes ${number.format(longest)} characters at most beside a file; send the text as a message of its own`
    : undefined;
};

/**
 * How a file goes out: as what it is (`msgtype`), or as a plain file where that is too large or of a
 * type the network does not know as a picture, a video or sound (WhatsApp: a HEIC photo). Or why it
 * would not arrive as it was approved: one of a type the bridge refuses by name goes in no form, since
 * its converter treats it the same in each (WhatsApp: a GIF without ffmpeg). As what it is in a room
 * whose bridge says nothing.
 */
export const goingOut = (
  chat: string,
  {
    mime,
    msgtype,
    size,
    text,
  }: {
    readonly mime: string;
    readonly msgtype: string;
    readonly size: number;
    readonly text: string;
  }
) =>
  Effect.gen(function* asking() {
    const said = yield* filesIn(chat);
    if (said === undefined) {
      return { msgtype };
    }
    let why = "the network takes no file of this type in this chat";
    for (const sentAs of new Set([msgtype, "m.file"])) {
      const features = yield* readAs(OneKind)(said.file?.[sentAs]);
      const level =
        features === undefined ? undefined : levelOf(features, mime);
      if (level !== undefined && level <= REJECTED) {
        break;
      }
      if (features === undefined || level === undefined || level < 0) {
        continue;
      }
      const tooLarge = whyTooLarge(features, size);
      if (tooLarge === undefined) {
        const noCaption = whyNoCaption(features, text);
        return noCaption === undefined
          ? { msgtype: sentAs }
          : { why: noCaption };
      }
      why = tooLarge;
    }
    return { why };
  });

/** Why a text would not arrive whole: the bridge says how long one may be. */
export const whyTooLong = (chat: string, text: string) =>
  saidOf(chat).pipe(
    Effect.map((content) => {
      const most =
        Option.getOrUndefined(
          Schema.decodeUnknownOption(Schema.Struct({ max_text_length: Count }))(
            content
          )
        )?.max_text_length ?? 0;
      return most > 0 && text.length > most
        ? `the network takes ${number.format(most)} characters at most in one message, and this one has ${number.format(text.length)}; send it in parts`
        : undefined;
    })
  );
