// Wyoming 1.11: a JSON line, optional extra JSON, then raw bytes. The two
// lengths count bytes, even when the text contains non-ASCII characters.
import { Buffer, isUtf8 } from "node:buffer";

import { Option, Schema } from "effect";

const limit = 64 * 1024;
const Length = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Data = Schema.Struct({
  channels: Schema.optionalKey(Schema.Int),
  language: Schema.optionalKey(Schema.NonEmptyString),
  name: Schema.optionalKey(Schema.NonEmptyString),
  rate: Schema.optionalKey(Schema.Int),
  text: Schema.optionalKey(Schema.NonEmptyString),
  text_format: Schema.optionalKey(Schema.Literal("text")),
  voice: Schema.optionalKey(
    Schema.Struct({
      language: Schema.optionalKey(Schema.NonEmptyString),
      name: Schema.optionalKey(Schema.NonEmptyString),
      speaker: Schema.optionalKey(Schema.Never),
    })
  ),
  width: Schema.optionalKey(Schema.Int),
});
const Header = Schema.Struct({
  data: Schema.optionalKey(Data),
  data_length: Schema.optionalKey(Length),
  payload_length: Schema.optionalKey(Length),
  type: Schema.NonEmptyString,
});
const header = Schema.decodeOption(Schema.fromJsonString(Header));
const extra = Schema.decodeOption(Schema.fromJsonString(Data));

const read = (bytes: Buffer, offset: number) => {
  const newline = bytes.indexOf(10, offset);
  if (newline === -1 || newline - offset > limit) {
    return null;
  }
  const line = bytes.subarray(offset, newline);
  if (!isUtf8(line)) {
    return null;
  }
  const parsed = header(line.toString());
  if (Option.isNone(parsed)) {
    return null;
  }
  const { type, data, data_length = 0, payload_length = 0 } = parsed.value;
  const start = newline + 1;
  const binary = start + data_length;
  const end = binary + payload_length;
  const hasAudio = payload_length > 0;
  if (
    data_length > limit ||
    end > bytes.length ||
    (hasAudio && type !== "audio-chunk")
  ) {
    return null;
  }
  const more = bytes.subarray(start, binary);
  if (!isUtf8(more)) {
    return null;
  }
  const fields = extra(data_length === 0 ? "{}" : more.toString());
  if (Option.isSome(fields)) {
    return {
      data: { ...data, ...fields.value },
      end,
      payload: bytes.subarray(binary, end),
      type,
    };
  }
  return null;
};

type Frame = NonNullable<ReturnType<typeof read>>;
const mono = (data: Frame["data"]) =>
  data.rate === 16_000 && data.width === 2 && data.channels === 1;

const transcription = (bytes: Buffer, first: Frame) => {
  const start = read(bytes, first.end);
  if (
    start?.type !== "audio-start" ||
    !mono(start.data) ||
    (first.data.name !== undefined && first.data.name !== "voice")
  ) {
    return null;
  }
  const chunks: Buffer[] = [];
  let offset = start.end;
  while (offset < bytes.length && chunks.length <= 4096) {
    const frame = read(bytes, offset);
    if (
      frame?.type === "audio-stop" &&
      frame.end === bytes.length &&
      chunks.some((chunk) => chunk.length > 0)
    ) {
      const pcm = Buffer.concat(chunks);
      return {
        language: first.data.language,
        pcm,
        type: "transcribe" as const,
      };
    }
    if (
      frame?.type !== "audio-chunk" ||
      !mono(frame.data) ||
      frame.payload.length % 2 !== 0
    ) {
      return null;
    }
    chunks.push(frame.payload);
    offset = frame.end;
  }
  return null;
};

/** One complete request. No second command after the terminating event. */
export const request = (bytes: Buffer) => {
  if (bytes.length > 2 * 1024 * 1024) {
    return null;
  }
  const first = read(bytes, 0);
  if (first?.type === "transcribe") {
    return transcription(bytes, first);
  }
  if (first?.end !== bytes.length) {
    return null;
  }
  if (first.type === "describe") {
    return { type: "describe" as const };
  }
  const { text, voice } = first.data;
  if (
    first.type === "synthesize" &&
    text !== undefined &&
    text.trim().length > 0 &&
    text.length <= 4000
  ) {
    return { text, type: "synthesize" as const, voice };
  }
  return null;
};

export const event = (
  type: string,
  data: Schema.JsonObject,
  payload = Buffer.alloc(0)
) => {
  const body = Buffer.from(JSON.stringify(data));
  const line = JSON.stringify({
    data_length: body.length,
    payload_length: payload.length,
    type,
  });
  return Buffer.concat([Buffer.from(`${line}\n`), body, payload]);
};
