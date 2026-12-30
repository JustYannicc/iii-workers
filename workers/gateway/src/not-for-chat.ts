// Which models of the proxy's Codex-format list are not for chatting. The proxy says so itself with
// `"visibility":"hide"`, but only for the picture, video and voice models it knows by name; it lists
// any other as if one could chat with it. The door sets the same field for those that match the
// setting. Such a model stays in the list and answers whoever asks for it by name.
import { Option, Schema } from "effect";

import { packList, unpackList } from "./list-encoding.ts";

/** What the setting starts with. Google's `tab_…` models only complete text in an editor. */
export const NOT_FOR_CHAT = [
  "*-image",
  "*-image-*",
  "*-video",
  "*-video-*",
  "*-tts",
  "*-tts-*",
  "gemini-nano-banana-*",
  "tab_*",
];

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.StructWithRest(
      Schema.Struct({
        models: Schema.Array(
          Schema.StructWithRest(
            Schema.Struct({
              display_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
              slug: Schema.String,
              visibility: Schema.optionalKey(Schema.Unknown),
            }),
            [Schema.Record(Schema.String, Schema.Unknown)]
          )
        ),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)]
    )
  )
);

/**
 * Whether `name` fits `pattern`, in which `*` stands for any text. Piece by piece rather than as a
 * regular expression, which many stars can keep busy without end.
 */
const fits = (pattern: string, name: string) => {
  const [first = "", ...rest] = pattern.split("*");
  const last = rest.pop();
  if (last === undefined) {
    return name === first;
  }
  if (!name.startsWith(first)) {
    return false;
  }
  let at = first.length;
  for (const piece of rest) {
    const found = name.indexOf(piece, at);
    if (found === -1) {
      return false;
    }
    at = found + piece.length;
  }
  return name.length - last.length >= at && name.endsWith(last);
};

/**
 * Hides what matches in a Codex-format list. A model is matched by its id, without the prefix of a
 * provider, and by its display name with hyphens for spaces, since an id can be a code name.
 * Undefined when there is nothing to change or the list cannot be read.
 */
export const hiderOf = (patterns: readonly string[]) => {
  if (patterns.length === 0) {
    return;
  }
  const wanted = patterns.map((pattern) => pattern.trim().toLowerCase());
  const matches = (name: string) =>
    wanted.some((pattern) => fits(pattern, name.toLowerCase()));
  return (body: Buffer, encoding: string, most: number) => {
    const text = unpackList(body, encoding, most);
    const list = Option.getOrUndefined(decodeList(text));
    if (list === undefined) {
      return;
    }
    let changed = false;
    const models = list.models.map((model) => {
      const { display_name: shown, slug, visibility } = model;
      const names = [slug, slug.slice(slug.indexOf("/") + 1)];
      if (shown !== undefined && shown !== null) {
        names.push(shown.trim().replaceAll(/\s+/gu, "-"));
      }
      if (visibility === "hide" || !names.some(matches)) {
        return model;
      }
      changed = true;
      return { ...model, visibility: "hide" };
    });
    return changed
      ? packList(JSON.stringify({ ...list, models }), encoding)
      : undefined;
  };
};

export type Hider = NonNullable<ReturnType<typeof hiderOf>>;
