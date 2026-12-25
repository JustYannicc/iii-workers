// What a call holds that no line can show whatever it is told of names. Its own reason comes before a
// name that is missing: giving the name would not help.
import { Option, Predicate, Schema } from "effect";

import { listAt, textAt, valueAt } from "./given.ts";
import type { Given } from "./given.ts";
import type { LineOf } from "./marks.ts";
import type { Show } from "./shows.ts";
import { SHOWN } from "./words.ts";

/** Why a call is refused that has something at `path` a line cannot show. */
export const cannotShow = (path: string) =>
  `${path} holds something no line can show the person`;

const documentIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject)
);
const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);
/** What the mentions in `value` call each person, by account id, in a document as a JSON string too. */
const writtenNames = (
  value: Schema.Json
): readonly (readonly [string, string])[] => {
  if (Predicate.isString(value)) {
    return value.trimStart().startsWith("{")
      ? writtenNames(Option.getOrNull(documentIn(value)))
      : [];
  }
  if (Array.isArray(value)) {
    return listAt({ value }, "value").flatMap(writtenNames);
  }
  if (!isRecord(value)) {
    return [];
  }
  const id = textAt(value, "attrs", "id");
  const text = textAt(value, "attrs", "text");
  return [
    ...(value.type === "mention" && id !== undefined && text !== undefined
      ? [[id, text.replace(/^@/u, "")] as const]
      : []),
    ...Object.values(value).flatMap(writtenNames),
  ];
};

/**
 * The first field of `also` that shows nothing though everybody is called what its own mentions call
 * them; undefined where there is none, or where the field looked at another name of the call, which
 * may be what is wrong. With `counts`, only one that a line with numbers in place of names cannot
 * show either.
 */
export const unshowableField = (
  given: Given,
  also: readonly (readonly [string, Show])[],
  counts: boolean
): string | undefined => {
  let hasAsked = false;
  const asked = <A>(value: A) => {
    hasAsked = true;
    return value;
  };
  const { names, ...rest } = given;
  const call: Given = Object.defineProperty({ ...rest }, "names", {
    get: () => asked(names),
  });
  return also.find(([path, show]) => {
    const value = valueAt(given, ...path.split("."));
    if (value === undefined) {
      return false;
    }
    const written = new Map(writtenNames(value));
    const called = (id: string) => written.get(id) ?? "Somebody";
    const line = (counted: boolean): LineOf<string> => ({
      called,
      counted,
      given: call,
      holder: called,
      most: SHOWN,
      name: () => asked(""),
      names: () => asked([]),
      person: called,
      text: (at) => textAt(rest, ...at.split(".")) ?? "",
    });
    hasAsked = false;
    const isUnshown = (counts ? [false, true] : [false]).every(
      (counted) => show(value, line(counted)) === undefined
    );
    return isUnshown && !hasAsked;
  })?.[0];
};
