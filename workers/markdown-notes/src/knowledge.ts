// A note in the Open Knowledge Format: what its header (YAML front matter) says of its kind, of who
// wrote it and of who checked it. The worker writes those two marks itself, so an agent can neither
// forget them nor say that a person has checked what nobody has. The header is parsed, never
// searched: a key may be quoted or stand in a mapping of its own. Pure.
import { Option, Schema } from "effect";
import { isMap, parseDocument, Scalar, visit, YAMLMap, YAMLSeq } from "yaml";
import type { Document } from "yaml";

/** The version of the format the notes are written in. */
export const OKF_VERSION = "0.3";

const HEADER =
  /^---[ \t]*\r?\n(?<yaml>(?:[\s\S]*?\r?\n)?)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u;

/** One mark: who, and when. */
export interface Mark {
  readonly at: string;
  readonly by: string;
}

interface Parts {
  readonly body: string;
  readonly header: Document;
}

/** Whether a header takes something from elsewhere in itself (`*name`), which not all readers follow. */
const hasAlias = (header: Document) => {
  let found = false;
  visit(header, {
    Alias: () => {
      found = true;
      return visit.BREAK;
    },
  });
  return found;
};

/** The note's header and the rest, or undefined when it has none that can be read. */
const partsOf = (text: string): Parts | undefined => {
  const found = HEADER.exec(text);
  if (found === null) {
    return undefined;
  }
  const header = parseDocument(found.groups?.yaml ?? "", { version: "1.2" });
  // `<<` takes keys from elsewhere in some readers: what it brings would not be seen here.
  const isRead =
    header.errors.length === 0 &&
    isMap(header.contents) &&
    !header.has("<<") &&
    !hasAlias(header);
  return isRead ? { body: text.slice(found[0].length), header } : undefined;
};

/** A word or a sentence of the header; empty for anything that is none. */
const textIn = Schema.decodeUnknownOption(Schema.String);
const wordOf = (header: Document, key: string) =>
  Option.getOrElse(textIn(header.get(key)), () => "")
    .replaceAll(/\s+/gu, " ")
    .trim();

const DATE =
  /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2}))?$/u;

const timeOf = (at: string) => (DATE.test(at) ? Date.parse(at) : Number.NaN);

/** A mark as the format wants it; one without a name or a time that can be read is none. */
const MarkSchema = Schema.Struct({
  at: Schema.String.check(
    Schema.makeFilter((at: string) => !Number.isNaN(timeOf(at)) || "a time")
  ),
  by: Schema.NonEmptyString,
});
const markIn = Schema.decodeUnknownOption(MarkSchema);
/** One check or several. */
const manyIn = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));

const Marks = Schema.Struct({
  generated: Schema.optionalKey(Schema.Unknown),
  verified: Schema.optionalKey(Schema.Unknown),
});
const allIn = Schema.decodeUnknownOption(Marks);
const NOTHING: typeof Marks.Type = {};

const marksOf = (header: Document) => {
  const { generated, verified } = Option.getOrElse(
    allIn(header.toJS()),
    () => NOTHING
  );
  return {
    hasGenerated: generated !== undefined && generated !== null,
    verified: Option.getOrElse(manyIn(verified), () => [verified]).flatMap(
      (check) => Option.toArray(markIn(check))
    ),
    written: Option.getOrUndefined(markIn(generated)),
  };
};

/** What a note says of itself, as the contents and the page show it. */
export interface About {
  /** Whether a person has checked it as it is now. */
  readonly checked: boolean;
  readonly description: string;
  readonly title: string;
  readonly type: string;
  /** Who wrote it as it is now, and when. */
  readonly written: Mark | undefined;
}

/** undefined when the note has no header that can be read, or no type: it is no such note. */
export const aboutOf = (text: string): About | undefined => {
  const parts = partsOf(text);
  if (parts === undefined) {
    return undefined;
  }
  const type = wordOf(parts.header, "type");
  if (type === "") {
    return undefined;
  }
  const { hasGenerated, verified, written } = marksOf(parts.header);
  // A check counts for the text it was made on: one from before the last change does not. Where the
  // time of that change cannot be read, none counts.
  const since = hasGenerated ? timeOf(written?.at ?? "") : 0;
  return {
    checked: verified.some(
      ({ at, by }) => by.startsWith("human:") && timeOf(at) >= since
    ),
    description: wordOf(parts.header, "description"),
    title: wordOf(parts.header, "title"),
    type,
    written,
  };
};

const quoted = (value: string) => {
  const node = new Scalar(value);
  node.type = Scalar.QUOTE_DOUBLE;
  return node;
};

/** `{ by: "…", at: "…" }`, on one line and quoted, so no reader takes the time for anything else. */
const markNode = ({ at, by }: Mark) => {
  const node = new YAMLMap<string, Scalar<string>>();
  node.flow = true;
  node.set("by", quoted(by));
  node.set("at", quoted(at));
  return node;
};

const setChecks = (header: Document, checks: readonly Mark[]) => {
  header.delete("verified");
  const [only, ...more] = checks;
  if (only === undefined) {
    return;
  }
  if (more.length === 0) {
    header.set("verified", markNode(only));
    return;
  }
  const list = new YAMLSeq<YAMLMap<string, Scalar<string>>>();
  for (const check of checks) {
    list.add(markNode(check));
  }
  header.set("verified", list);
};

const textOf = ({ body, header }: Parts) =>
  `---\n${header.toString({ lineWidth: 0 })}---\n${body}`;

/**
 * An agent's text as it is kept: written by `mark`, and checked by whoever had checked the note
 * `before`, whatever the text itself says. undefined when it has no header or no type.
 */
export const byAgent = (
  text: string,
  mark: Mark,
  before: string | undefined
) => {
  const parts = partsOf(text);
  if (parts === undefined || aboutOf(text) === undefined) {
    return;
  }
  const earlier = before === undefined ? undefined : partsOf(before);
  parts.header.set("generated", markNode(mark));
  setChecks(
    parts.header,
    earlier === undefined ? [] : marksOf(earlier.header).verified
  );
  return textOf(parts);
};

/** The note with a person's check on it as it is now; their earlier one goes. */
export const byPerson = (text: string, mark: Mark) => {
  const parts = partsOf(text);
  if (parts === undefined || aboutOf(text) === undefined) {
    return;
  }
  const { verified, written: last } = marksOf(parts.header);
  // A clock that was ahead when the note was written must not make the check older than the text.
  const at =
    last !== undefined && timeOf(last.at) > timeOf(mark.at) ? last.at : mark.at;
  setChecks(parts.header, [
    ...verified.filter(({ by }) => by !== mark.by),
    { at, by: mark.by },
  ]);
  return textOf(parts);
};

/** What an agent calls itself in a mark. Never `human:`, whatever its name is. */
export const agentActor = (name: string) => `agent:${name}`;

export const personActor = (name: string) => `human:${name}`;

/** A new day's note: what was said that day is added below. */
export const dayNote = (date: string, text: string) =>
  `---\ntype: Day\ntitle: "${date}"\ndescription: "What was noted on ${date}."\n---\n\n${text}`;

/** The top folder's own file, which says which version of the format the notes are in. */
export const ABOUT_ALL = `---\nokf_version: "${OKF_VERSION}"\n---\n`;

/** Whether the format gives this name a meaning of its own, so that it is no note. */
export const isReserved = (path: string) =>
  /(?:^|\/)(?:index|log)\.md$/iu.test(path);
