// The text of one message of ChatGPT's export: which contents and parts this reader knows, which of
// them it leaves out on purpose, and the canvas documents the assistant wrote whole.

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/** Parts that stand for a recording or a video: its transcript, where there is one, is a part too. */
const RECORDINGS = new Set([
  "audio_asset_pointer",
  "real_time_user_audio_video_asset_pointer",
  "video_container_asset_pointer",
]);

/** Contents that are not what the two wrote to each other: context, reasoning, tools' results. */
const NOT_SAID = new Set([
  "execution_output",
  "model_editable_context",
  "reasoning_recap",
  "system_error",
  "tether_browsing_code",
  "tether_browsing_display",
  "tether_quote",
  "thoughts",
  "user_editable_context",
]);

/** A part's text, or undefined for one this reader does not know. */
const partText = (part: unknown): string | undefined => {
  const words = text(part);
  if (words !== null) {
    return words;
  }
  const type = isObject(part) ? text(part.content_type) : null;
  if (!isObject(part) || type === null) {
    return undefined;
  }
  if (type === "text" || type === "audio_transcription") {
    return text(part.text) ?? undefined;
  }
  if (type === "image_asset_pointer") {
    return "[image]";
  }
  return RECORDINGS.has(type) ? "" : undefined;
};

/**
 * The text of a message's content, null for one left out on purpose, undefined for one this reader
 * does not know.
 */
export const contentText = ({ content }: Json): string | null | undefined => {
  if (!isObject(content)) {
    return undefined;
  }
  const type = text(content.content_type) ?? "";
  if (NOT_SAID.has(type)) {
    return null;
  }
  if (type === "code") {
    return text(content.text) ?? undefined;
  }
  if (
    (type !== "text" && type !== "multimodal_text") ||
    !Array.isArray(content.parts)
  ) {
    return undefined;
  }
  const parts = content.parts.map(partText);
  return parts.includes(undefined)
    ? undefined
    : parts.filter((part) => part !== undefined && part !== "").join("\n");
};

const parsedObject = (body: string): Json => {
  try {
    const value: unknown = JSON.parse(body);
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
};

/**
 * The text of a canvas document in the call that wrote it: a new one, or one rewritten whole (the
 * pattern `.*`). Null for a change to a part of one, and for any other call.
 */
export const documentIn = (recipient: string, body: string): string | null => {
  const sent = parsedObject(body);
  if (recipient === "canmore.create_textdoc") {
    const written = text(sent.content);
    return written === null
      ? null
      : `[document: ${text(sent.name) ?? "untitled"}]\n${written}`;
  }
  if (recipient !== "canmore.update_textdoc" || !Array.isArray(sent.updates)) {
    return null;
  }
  const updates: readonly unknown[] = sent.updates;
  const [update] = updates;
  const written =
    updates.length === 1 && isObject(update) && update.pattern === ".*"
      ? text(update.replacement)
      : null;
  return written === null ? null : `[document, rewritten]\n${written}`;
};
