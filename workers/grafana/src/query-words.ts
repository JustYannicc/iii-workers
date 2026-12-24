// Words in a query that change data, beside the line a person approves: a help to find them, never a
// verdict, since a database may change data under any name. So the line says that whatever is found,
// and nothing is refused for them. Pure.
import { fitted, isShown, SHOWN } from "./words.ts";
import type { IdShown } from "./words.ts";

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "));

/** What stands after a verb when it is one, and no column of that name: no comma, no `as`. */
const OBJECT =
  /^\s+(?!(?:and|as|asc|between|desc|end|from|in|is|like|not|on|or|over|then|using)\b)["#$'([`@{\p{L}\p{N}_]/iu;
/** A statement by its verb, and what follows that verb in one. */
const STATEMENTS = new Map<string, RegExp>([
  ["alter", OBJECT],
  ["append", /^\s+\w+\s*<\|/u],
  ["attach", /^\s+(?:database|partition|table|view|')/iu],
  ["call", /^\s+["[\]`\w.]+\s*(?:\(|;|$)/u],
  [
    "copy",
    /^\s*\(|^\s+(?:into\b|["[\]`\w.]+\s*(?:\([^)]*\)\s*)?(?:from|to)\b)/iu,
  ],
  ["create", /^\s+or\s+replace\b/iu],
  ["delete", /^\s+from\b/iu],
  ["deny", /^\s+(?:all|alter|control|delete|execute|insert|select|update)\b/iu],
  ["detach", /^\s+(?:database|partition|table|view|')/iu],
  ["do", /^\s+(?:\$|'|language\b)/iu],
  ["drop", OBJECT],
  ["exec", OBJECT],
  ["execute", OBJECT],
  ["export", /^\s+(?:data\b|\{)/iu],
  ["grant", OBJECT],
  ["import", /^\s+(?:data|foreign|into|table)\b/iu],
  ["ingest", OBJECT],
  ["insert", /^\s+(?:into|overwrite)\b/iu],
  ["kill", /^\s+(?:connection|hard|mutation|query|\d|')/iu],
  ["load", /^\s+(?:data|index|xml)\b/iu],
  ["merge", OBJECT],
  ["mutation", /^\s*(?:\{|\(|\w+\s*[({])/u],
  ["optimize", /^\s+(?:local|no_write_to_binlog|table)\b/iu],
  ["purge", OBJECT],
  ["refresh", /^\s+(?:materialized|table)\b/iu],
  ["reindex", /^\s*\(|^\s+(?:database|index|schema|system|table)\b/iu],
  ["rename", OBJECT],
  ["replace", /^\s+(?:into\b|["[\]`\w.]+\s*(?:\(|select\b|set\b|values\b))/iu],
  ["revoke", OBJECT],
  [
    "set",
    /^\s+(?:@{0,2}["`\w.]+\s*(?:=|to\b)|global\b|role\b|session\b)|^-or-/iu,
  ],
  [
    "system",
    /^\s+(?:drop|flush|kill|reload|restart|shutdown|start|stop|sync)\b/iu,
  ],
  ["truncate", OBJECT],
  ["undrop", OBJECT],
  ["unload", /^\s*\(/u],
  ["update", OBJECT],
  ["upsert", OBJECT],
  ["vacuum", /^\s*(?:$|;|\(|\w)/u],
]);
/** `delete jobs`, `create table jobs`: beside the forms above. */
const OTHERWISE = words("create delete insert");
/** What a Redis command starts with that writes; it has the whole text to itself. */
const COMMANDS =
  /^\s*(?<verb>append|config\s+set|decr(?:by)?|del|eval(?:sha)?|expire(?:at)?|flushall|flushdb|getdel|getset|hdel|hincrby|hmset|hset|incr(?:by|byfloat)?|json\.(?:del|merge|set)|lpop|lpush|lrem|lset|ltrim|mset|persist|pexpire|psetex|rename(?:nx)?|rpop|rpush|sadd|set(?:ex|nx|range)?|shutdown|smove|spop|srem|unlink|xadd|xdel|xtrim|zadd|zincrby|zrem)(?:\s+\S|\s*$)/iu;
/** A verb with its object, where a statement needs no sign before it. */
const ANYWHERE =
  /\b(?<!\bshow\s+)(?:(?<remove>delete)\s+from|(?<add>insert)\s+(?:into|overwrite)|(?<join>merge)\s+into|(?<change>update)\s+["[\]`\w.]+\s+set|(?<run>exec(?:ute)?)\s+(?:\[?dbo\b|sp_|xp_)|(?<shape>alter|create|drop|rename|truncate)\s+(?:column|continuous\s+query|database|function|index|measurement|procedure|role|schema|series|table|user|view))\b/giu;
/** `select … into jobs`: a read that writes what it found. */
const INTO = /\binto\s+["#$'[`@\w]/iu;
const IN_SQL = /\bselect\b/iu;

/** Before a statement: the start, the end of another or of a comment, a new line, or a block's word. */
const BEFORE = /(?:^|[;\n\r]|\*\/|\/\*!|\b(?:begin|else|then))\s*\.?$/iu;
/** The same without a new line, where a column may stand on its own. */
const FIRST = /(?:^|;)\s*$/u;
/** How much around a name is looked at for that. */
const NEAR = 200;

const NAME = /[\p{L}\p{N}_$][\p{L}\p{N}_$.]*/gu;
/** The words of `deleteMany` and `findOneAndUpdate`. */
const HUMPS = /\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+/gu;
const CALLED = /^["`\]]?(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*\(/u;
/** In the name of a function, they say that it changes something. */
const IN_NAMES = words(
  "alter bulk cmdshell create delete drop exec execute grant insert modify purge remove rename revoke truncate update upsert write"
);
/** Functions that write under another name. */
const WRITERS = words(
  "http.post lo_import lo_unlink mqtt.publish nextval replaceone requests.do requests.post setval"
);
/** Functions of these work on the value they are given. */
const ON_VALUES =
  /^(?:array|bit|json|jsonb|list|map|object|regexp|str|string)_/u;
/** Mongo's shell calls these by a plain word on a collection. */
const ON_COLLECTIONS = words("drop insert remove save update");
/** Flux writes with `to(…)`. */
const FLUX_TO = /(?:^|\.)(?:wide)?to$/u;
const PIPED = /(?:^|\|>|[=\n])\s*$/u;
/** Mongo's command and its stages, in JSON. */
const IN_JSON =
  /"(?:(?<verb>create|delete|drop|dropDatabase|findAndModify|insert|renameCollection|update)"\s*:\s*"|(?<stage>\$merge|\$out)"\s*:)/gu;

/** What a query looks for or answers in quotes is no statement. */
const QUOTED = /'[^']*'|"[^"]*"/gu;
/** Reads whose names hold such a word: SQL Server's own views, and Flux's rounding of times. */
const READERS = /^(?:dm_|truncatetimecolumn$)/u;

const lastOf = (name: string) => name.split(".").at(-1) ?? name;
const partsOf = (name: string) =>
  [...name.split(/[^\p{L}]+/u), ...(name.match(HUMPS) ?? [])].map((part) =>
    part.toLowerCase()
  );
const holdsOne = (name: string) =>
  partsOf(name).some((part) => IN_NAMES.has(part));

/** Whether a name that is called, or run as a statement of its own, changes something by its name. */
const isWriter = (name: string, before: string) => {
  const plain = name.toLowerCase();
  const last = lastOf(name);
  if (WRITERS.has(plain) || WRITERS.has(last.toLowerCase())) {
    return true;
  }
  if (FLUX_TO.test(plain)) {
    return PIPED.test(before);
  }
  if (IN_NAMES.has(last.toLowerCase()) || last.toLowerCase() === "save") {
    return plain.startsWith("db.") && ON_COLLECTIONS.has(last.toLowerCase());
  }
  return (
    holdsOne(last) &&
    !ON_VALUES.test(last.toLowerCase()) &&
    !READERS.test(last.toLowerCase())
  );
};

/** What one name in a text is: a statement's verb, a function that writes, or nothing. */
const heldAt = (text: string, name: string, index: number) => {
  const before = text.slice(Math.max(0, index - NEAR), index);
  const after = text.slice(index + name.length, index + name.length + NEAR);
  const verb = name.replace(/^\d+/u, "").toLowerCase();
  const follows = STATEMENTS.get(verb);
  if (follows !== undefined && BEFORE.test(before)) {
    // `/*!50000DELETE*/`: MySQL runs what stands in such a comment.
    const isRun = before.endsWith("/*!");
    if (
      isRun ||
      follows.test(after) ||
      (OTHERWISE.has(verb) && OBJECT.test(after))
    ) {
      return verb.toUpperCase();
    }
  }
  if (CALLED.test(after)) {
    return isWriter(name, before) ? `${name}()` : undefined;
  }
  // `sp_rename 'a', 'b'`: a procedure run by its name alone.
  const isRunAlone =
    name.includes("_") && FIRST.test(before) && /^\s+N?['@\d]/u.test(after);
  return isRunAlone && holdsOne(name) ? name : undefined;
};

const heldIn = (text: string): readonly string[] => {
  const command = COMMANDS.exec(text)?.groups?.verb;
  const isInto =
    IN_SQL.test(text) && INTO.test(text) && !/\binsert\b/iu.test(text);
  return [
    ...[...text.matchAll(NAME)].flatMap(
      ({ 0: name, index }) => heldAt(text, name, index) ?? []
    ),
    ...[
      ...text
        .replaceAll(QUOTED, (quoted) => `${quoted[0]}x${quoted[0]}`)
        .matchAll(ANYWHERE),
    ].flatMap(({ groups }) =>
      Object.values(groups ?? {}).flatMap((verb) => verb?.toUpperCase() ?? [])
    ),
    ...(isInto ? ["INTO"] : []),
    ...(command === undefined
      ? []
      : [command.replaceAll(/\s+/gu, " ").toUpperCase()]),
  ];
};

/** Each word in these texts that changes data, once. */
export const heldBy = (texts: readonly string[]) => [
  ...new Set(texts.flatMap(heldIn)),
];

/** The same in a query written as JSON, for what its keys say. */
export const heldByKeys = (written: string) => [
  ...new Set(
    [...written.matchAll(IN_JSON)].flatMap(
      ({ groups }) => groups?.verb?.toUpperCase() ?? groups?.stage ?? []
    )
  ),
];

/** After such a word, a name of a time or a number: `create_time`, `delete-count`. */
const OF_ITS_OWN = words("at by_id count date rate time timestamp total ts");

/** The word a part of a path is, or begins or ends with; undefined for none. */
const heldInPart = (part: string) => {
  const [first = "", ...rest] = part
    .split(/[^\p{L}]+|(?<=\p{Ll})(?=\p{Lu})/u)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
  if (IN_NAMES.has(first) && !OF_ITS_OWN.has(rest[0] ?? "")) {
    return first.toUpperCase();
  }
  const last = rest.at(-1) ?? "";
  return IN_NAMES.has(last) ? last.toUpperCase() : undefined;
};

/** The same in a path. */
export const heldByPath = (path: string) => [
  ...new Set(path.split("/").flatMap((part) => heldInPart(part) ?? [])),
];

/** The longest one of them is shown, before it is cut where it shows. */
const LONGEST = 40;
/** As many as are named at most. */
const MOST = 6;
const shortened = (word: string) =>
  word.length > LONGEST ? `${word.slice(0, LONGEST)}…` : word;

/** The ends a line may have, the one that names most first and none last. */
const endsNaming = (held: readonly string[]) => {
  const ends = [""];
  for (let named = 1; named <= Math.min(held.length, MOST); named += 1) {
    const left = held.length - named;
    ends.unshift(
      `. Holds ${held.slice(0, named).map(shortened).join(", ")}${left === 0 ? "" : ` and ${left} more`}`
    );
  }
  return ends;
};

/** How long each text may be, down to where little of it is left, and then to its least. */
const ROOMS = [
  [SHOWN, 60, 45, 36, 30, 24, 20, 16],
  [12, 8],
] as const;

/**
 * The line of a call on a data source, and as many of the words in it that change data as there is
 * room for, so nothing is refused for them. Before a text is cut or a word left out, the data source's
 * id is: Grafana has one of a name, and the name is held to it after the approval.
 */
export const lineHolding = (
  held: readonly string[],
  account: string | undefined,
  says: (room: number, id: IdShown) => string
) => {
  const ends = endsNaming([...new Set(held)]);
  let line = "";
  for (const rooms of ROOMS) {
    for (const end of ends) {
      for (const id of ["whole", "cut", "none"] as const) {
        line = fitted(
          (room) => `${says(room, id)}${end}`,
          account,
          // Whole beside a text that is whole too.
          id === "whole" ? [SHOWN] : rooms
        );
        if (isShown(line)) {
          return line;
        }
      }
    }
  }
  return line;
};
