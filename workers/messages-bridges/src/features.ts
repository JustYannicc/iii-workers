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
/** L226-232 there: below 1 the network does not do it, and one that is left out is 0. */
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

/** What it says, read as `schema`; one this version cannot read is refused, never passed over. */
const readAs =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (content: RoomEvent["content"] | undefined) =>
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

const Files = Schema.Record(
  Schema.String,
  Schema.Struct({
    caption: Level,
    max_caption_length: Count,
    max_size: Most,
    mime_types: Schema.optionalKey(
      Schema.NullOr(Schema.Record(Schema.String, Schema.Finite))
    ),
  })
);
type FileFeatures = (typeof Files.Type)[string];

/** Whether the network takes a file of that type: by its whole name, without what follows, its kind, any. */
const takes = ({ mime_types }: FileFeatures, mime: string) => {
  const [plain = mime] = mime.split(";", 1);
  const level = [mime, plain.trim(), `${plain.split("/", 1)[0]}/*`, "*/*"]
    .map((each) => mime_types?.[each])
    .find((each) => each !== undefined);
  return level !== undefined && level > REJECTED;
};
/** L227 there; a level above it may still go in another form. */
const REJECTED = -2;

const MEGABYTE = 1_000_000;

/** What a message is, as the bridge judges it. */
interface Sent {
  readonly text: string;
  readonly file?: {
    readonly mime: string;
    readonly msgtype: string;
    readonly size: number;
  };
}

/** Why a caption would not arrive as it was written. */
const whyNoCaption = (features: FileFeatures, text: string) => {
  if (text === "") {
    return;
  }
  if (features.caption < 1) {
    return "the network takes no caption with a file of this type and would leave it out; send the text as a message of its own";
  }
  const most = features.max_caption_length ?? 0;
  return most > 0 && text.length > most
    ? `the network takes ${most} characters at most beside a file and would cut the rest; send the text as a message of its own`
    : undefined;
};

/** Why the network would not take a file, or not with its caption. */
const whyNoFile = (
  files: typeof Files.Type,
  { mime, msgtype, size }: NonNullable<Sent["file"]>,
  text: string
) => {
  const features = files[msgtype];
  if (features === undefined || !takes(features, mime)) {
    return "the network takes no file of this type in this chat";
  }
  const most = features.max_size ?? 0;
  return most > 0 && size > most
    ? `the network takes files of this type up to ${Math.floor((most / MEGABYTE) * 10) / 10} MB in this chat, and this one is larger`
    : whyNoCaption(features, text);
};

/**
 * Why a message would not arrive as it was approved: cut, without its file or without its caption.
 * Undefined when it would, and for a room whose bridge says nothing of it.
 */
export const whyNotWhole = (chat: string, { file, text }: Sent) =>
  Effect.gen(function* asking() {
    const content = yield* saidOf(chat);
    if (file !== undefined) {
      const read = yield* readAs(Schema.Struct({ file: Files }))(
        content !== undefined && "file" in content ? content : undefined
      );
      return read === undefined ? undefined : whyNoFile(read.file, file, text);
    }
    const most = Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.Struct({ max_text_length: Count }))(
        content
      )
    )?.max_text_length;
    return most !== undefined && most > 0 && text.length > most
      ? `the network takes ${most} characters at most in one message and would cut the rest; send it in parts`
      : undefined;
  });
