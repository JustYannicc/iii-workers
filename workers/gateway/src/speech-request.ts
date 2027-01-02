// The text to read in a request to `/v1/audio/speech`, in the shape of OpenAI's speech API. Which voice
// reads is Voice's to say, so the request's own `model`, `voice` and `instructions` are left out.
// `agreed` is the one field that API does not have: who the person said yes to.
import { Option, Schema } from "effect";

import { requestFields } from "./cap-json.ts";
import type { Refusal } from "./cleanup-request.ts";
import { present } from "./fields.ts";

export interface Reading {
  /** The services that may get the text. Without it, nobody is asked. */
  readonly agreed?: readonly string[];
  readonly speed?: number;
  readonly text: string;
}

/** As long a text as Voice reads in one call unless it is set otherwise (`tts.max_speak_chars`). */
export const MOST_CHARACTERS = 4000;
/** With `u` an emoji counts as one character, as it does for Voice. */
const FITS = new RegExp(`^.{1,${MOST_CHARACTERS}}$`, "su");

const refused = (code: string, message: string) => ({
  refused: { code, message, status: 400 } satisfies Refusal,
});
const UNREADABLE = refused(
  "invalid_request",
  "The request is not one for speech: it needs a text in input, a speed from 0.25 to 4 if it has one, and names in agreed if it has that."
);
const EMPTY = refused("no_text", "There is no text to read.");
const TOO_LONG = refused(
  "text_too_long",
  `The text is too long to read at once. Send at most ${MOST_CHARACTERS} characters, and the rest after it.`
);
const RAW_SOUND = refused(
  "format_unsupported",
  "Sound without a header (pcm) is not available. Ask for another format."
);
const EVENTS = refused(
  "stream_unsupported",
  "The sound comes as one file, not as events."
);

const decodeBody = Schema.decodeUnknownOption(
  Schema.Struct({
    agreed: Schema.optionalKey(
      Schema.NullOr(
        Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(
          Schema.isMaxLength(50)
        )
      )
    ),
    input: Schema.String,
    response_format: Schema.optionalKey(Schema.NullOr(Schema.String)),
    speed: Schema.optionalKey(
      Schema.NullOr(
        Schema.Finite.check(Schema.isBetween({ maximum: 4, minimum: 0.25 }))
      )
    ),
    stream_format: Schema.optionalKey(Schema.NullOr(Schema.String)),
  })
);

/** What to read, or why there is nothing to read. */
export const readingOf = (
  body: Buffer
): Reading | { readonly refused: Refusal } => {
  const request = Option.getOrUndefined(decodeBody(requestFields(body)));
  if (request === undefined) {
    return UNREADABLE;
  }
  if (request.stream_format === "sse") {
    return EVENTS;
  }
  // A caller that asks for it plays the bytes as they are, and would play a header as noise.
  if (request.response_format === "pcm") {
    return RAW_SOUND;
  }
  const text = request.input.trim();
  if (text === "") {
    return EMPTY;
  }
  if (!FITS.test(text)) {
    return TOO_LONG;
  }
  return {
    text,
    ...present({
      agreed: request.agreed ?? undefined,
      speed: request.speed ?? undefined,
    }),
  };
};
