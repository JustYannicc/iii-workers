// Blacking out passages of a page or a post. The call names each by its place in the text, and a line
// that repeated the words would write down what has to go: so it says how many there are and how long.
// https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-redactions/
// https://support.atlassian.com/security-and-access-policies/docs/redact-sensitive-data-from-confluence/
import { cut, listAt, textAt, valueAt, whole } from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { firstOf, lacks } from "../lacks.ts";
import { asks } from "../names/reads.ts";
import type { Written } from "../names/stored.ts";
import { read, titled } from "../names/things.ts";
import { hasOnly } from "../shows.ts";
import { markOf } from "../storage-holds.ts";
import { isYes, the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

/** How many characters one passage is long; undefined when the call does not say from where to where. */
const lengthOf = (passage: Schema.Json) => {
  const from = valueAt({ passage }, "passage", "from");
  const to = valueAt({ passage }, "passage", "to");
  return hasOnly(passage, ["from", "pointer", "reason", "to"]) &&
    Predicate.isString(passage.pointer) &&
    Predicate.isNumber(from) &&
    Predicate.isNumber(to) &&
    to > from
    ? to - from
    : undefined;
};

const PARTS = ["body", "title"] as const;
const passagesOf = (given: Given, part: (typeof PARTS)[number]) =>
  listAt(given, "body", part, "redactions");

const eachSaysHowLong = (given: Given) => {
  const wrong = PARTS.find((part) => {
    const value = valueAt(given, "body", part);
    return (
      value !== undefined &&
      (!hasOnly(value, ["redactions"]) ||
        !Array.isArray(value.redactions) ||
        passagesOf(given, part).some((each) => lengthOf(each) === undefined))
    );
  });
  if (wrong !== undefined) {
    return `body.${wrong}.redactions has to say of each passage its pointer, from and to`;
  }
  return PARTS.every((part) => passagesOf(given, part).length === 0)
    ? "it names nothing to black out"
    : undefined;
};

const inWords = (lengths: readonly string[]) =>
  lengths.length < 2
    ? lengths.join("")
    : `${lengths.slice(0, -1).join(", ")} and ${lengths.at(-1) ?? ""}`;

/** How many passages stand where, and how long each is, in the order of the call. */
const passagesSaid = (given: Given) => {
  const parts = PARTS.flatMap((part) => {
    const passages = passagesOf(given, part);
    return passages.length === 0 ? [] : [{ part, passages }];
  });
  const counts = parts.map(({ part, passages }, at) => {
    const what = passages.length === 1 ? " passage" : " passages";
    return `${passages.length}${at === 0 ? what : ""} in the ${part === "body" ? "text" : "title"}`;
  });
  const lengths = parts.flatMap(({ passages }) =>
    passages.map((each) => String(lengthOf(each) ?? ""))
  );
  return `${counts.join(" and ")} (${inWords(lengths)} characters)`;
};
const LENGTH_OF_A_MARK = 8;
/** The shortest texts a line is tried with: there the date stands in the mark alone. */
const NO_ROOM = 12;
/** A mark of where they all are and of the text they are in, which tells two calls apart. */
const markIn = (given: Given) => {
  const places = PARTS.map((part) =>
    passagesOf(given, part).map((each) =>
      ["pointer", "from", "to"].map((at) => textAt(each, at))
    )
  );
  return markOf(
    JSON.stringify([places, textAt(given, "body", "createdAt")])
  ).slice(0, LENGTH_OF_A_MARK);
};

const reasonsSaid = ({
  given,
  most,
}: Pick<LineOf<string>, "given" | "most">) => {
  const reasons = new Set(
    PARTS.flatMap((part) =>
      passagesOf(given, part).map((each) => textAt(each, "reason") ?? "")
    ).filter((reason) => reason !== "")
  );
  return reasons.size === 0
    ? ""
    : `. Reason: ${[...reasons].map((reason) => cut(reason, most)).join(", ")}`;
};

const redacting = (kind: Written, what: string) =>
  ({
    asks: asks({
      names: titled(read(kind)),
      said: [
        "body.body",
        "body.cleanHistory",
        "body.createdAt",
        "body.title",
        "body.versionNumber",
        "id",
      ],
      says: (call) => {
        const { given } = call;
        const version = call.text("body.versionNumber");
        const history = isYes(given, "body", "cleanHistory")
          ? "and DELETE FOR GOOD every old version that holds them"
          : "but not in old versions";
        const date = `as of ${whole(call.text("body.createdAt"))} (mark ${markIn(given)})`;
        return `Black out ${passagesSaid(given)} of ${the(what, call)}${version === "" ? "" : `, version ${version}`}, ${call.most > NO_ROOM ? date : `mark ${markIn(given)}`}, ${history}${reasonsSaid(call)}`;
      },
    }),
    mark: "sends",
    refusedFor: firstOf(
      lacks("body.createdAt", "has to be when the text was last changed"),
      eachSaysHowLong
    ),
    why: "Takes words from everyone who reads the page, and deletes every old version that holds them when asked to.",
  }) as const;

export const redactions: ConfluenceMarks = {
  "api::post-redact-blog": redacting("blog-post", "blog post"),
  "api::post-redact-page": redacting("page", "page"),
};
