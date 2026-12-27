// A write through zendesk::api::write: which entry of the table it is, what is wrong with it, and
// what the person approving it reads. Pure.
import { ELSEWHERE, plain, TABLE } from "./api-table.ts";
import type { Entry, Fields, Named } from "./api-table.ts";
import { personSaid, PLACEHOLDER } from "./on-ticket.ts";
import { cut, fieldName, fittedOrBrief, listing, whole } from "./words.ts";

export interface ApiWrite {
  readonly account?: string | undefined;
  readonly fields?: Fields | undefined;
  readonly method: Entry["method"];
  readonly now?: Readonly<Record<string, string>> | undefined;
  readonly path: string;
}

/** An entry of the table, and what a call's path fills it with. */
export interface Matched {
  readonly entry: Entry;
  readonly params: Readonly<Record<string, string>>;
}

const PREFIX = "/api/v2/";
const SLOT = /^\{(?<name>\w+)\}$/u;
const NUMBER = /^[1-9]\d{0,17}$/u;
/** A side conversation's id is a UUID or a ULID. */
const CODE = /^[0-9A-Za-z-]{20,40}$/u;

const fills = (name: string, segment: string) =>
  (name === "side_conversation_id" ? CODE : NUMBER).test(segment);

const filled = (template: string, path: string) => {
  const wanted = template.slice(1).split("/");
  const given = path.slice(PREFIX.length).split("/");
  if (wanted.length !== given.length) {
    return;
  }
  const params: Record<string, string> = {};
  for (const [at, part] of wanted.entries()) {
    const segment = given[at] ?? "";
    const name = SLOT.exec(part)?.groups?.name;
    if (name === undefined ? part !== segment : !fills(name, segment)) {
      return;
    }
    if (name !== undefined) {
      params[name] = segment;
    }
  }
  return params;
};

/** The entry a call is: its path is one only in the exact form the table has it. */
export const matched = ({ method, path }: ApiWrite): Matched | undefined => {
  if (!path.startsWith(PREFIX)) {
    return undefined;
  }
  for (const entry of TABLE) {
    const params =
      entry.method === method ? filled(entry.path, path) : undefined;
    if (params !== undefined) {
      return { entry, params };
    }
  }
  return undefined;
};

const unknown = ({ method, path }: ApiWrite) => {
  if (matched({ method, path: path.replace(/\.json$/u, "") }) !== undefined) {
    return "write the path without .json";
  }
  const own = ELSEWHERE.find(([pattern]) =>
    pattern.test(path.slice(PREFIX.length).replace(/\.json$/u, ""))
  )?.[1];
  return own === undefined
    ? "this write is not one zendesk::api::write knows the effect of (its README lists them, each path without .json): a person does it in Zendesk"
    : `use ${own}, which does this`;
};

/** Whether a text shows nothing, which Zendesk may take for no text at all. */
const isBlank = (text: string) =>
  !/[^\s\u2800\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(text);

const wrongFields = (
  { fields: takes, method, required, words = {} }: Entry,
  given: Fields
) => {
  const names = Object.keys(takes);
  for (const [name, value] of Object.entries(given)) {
    const kind = Object.hasOwn(takes, name) ? takes[name] : undefined;
    if (kind === undefined) {
      return `it takes no field ${fieldName(name)} here, ${names.length === 0 ? "and no other" : `only ${names.join(", ")}`}`;
    }
    if (!kind.is(value)) {
      return `its field ${name} takes ${kind.takes}`;
    }
    if (PLACEHOLDER.test(plain(value))) {
      return `its field ${name} holds a {{placeholder}} or a {% tag %}, which Zendesk replaces after the person approved: write what it should say`;
    }
  }
  const missing = required.find((name) => !Object.hasOwn(given, name));
  if (missing !== undefined) {
    return `it needs the field ${missing}`;
  }
  const unsaid = Object.entries(words).find(
    ([flag, text]) => given[flag] === true && isBlank(plain(given[text] ?? " "))
  );
  if (unsaid !== undefined) {
    return `it needs the field ${unsaid[1]} when ${unsaid[0]} is true: without it Zendesk may show an older comment instead`;
  }
  return method === "PUT" && names.length > 0 && Object.keys(given).length === 0
    ? `it changes nothing: give ${names.join(", ")}`
    : undefined;
};

const FILES =
  'files, the oldest first, as "a.png, b.pdf (internal)" with (internal) after one on an internal note, none (a file) for one called none, or none (zendesk::api::read of its /comments with include_inline_images true gives them)';

/** What `now` calls a ticket's files, when this call shows them to others. */
export const filesOf = ({ files }: Named, fields: Fields) =>
  files !== undefined && fields[files.when] === true ? files.thing : undefined;

/** What `now` has to say of each thing a call names, and what of it that is. */
export const asksOf = ({ named }: Entry, fields: Fields = {}) =>
  named.flatMap((one) => {
    const { by, people, thing } = one;
    const files = filesOf(one, fields);
    return [
      { its: by, thing },
      ...(people === undefined
        ? []
        : [
            {
              its: "requester, by email address, or by name when Zendesk has none",
              thing: people.requester,
            },
          ]),
      ...(people?.others === undefined
        ? []
        : [
            {
              its: 'CCs, by email address with ", " between them, or nobody',
              thing: people.others,
            },
          ]),
      ...(files === undefined ? [] : [{ its: FILES, thing: files }]),
    ];
  });

const wrongNames = (
  entry: Entry,
  { fields, now = {} }: Pick<ApiWrite, "fields" | "now">
) => {
  const asks = asksOf(entry, fields);
  const missing = asks.find(({ thing }) => (now[thing] ?? "") === "");
  if (missing !== undefined) {
    return `give now["${missing.thing}"]: its ${missing.its}, as Zendesk has it now, which the person reads when approving`;
  }
  const things = asks.map(({ thing }) => thing);
  return Object.keys(now).every((thing) => things.includes(thing))
    ? undefined
    : `now takes ${things.length === 0 ? "nothing" : `only ${things.join(", ")}`} for this write`;
};

/** The people `now` names in one text, none for nobody. */
export const peopleIn = (text: string | undefined) =>
  text === undefined || text === "nobody" ? [] : text.split(", ");

/** What is wrong with a write that no approval helps, or undefined for one that may run. */
export const wrongWrite = (call: ApiWrite): string | undefined => {
  const entry = matched(call)?.entry;
  return entry === undefined
    ? unknown(call)
    : (wrongFields(entry, call.fields ?? {}) ?? wrongNames(entry, call));
};

const NOW = /\{now:(?<thing>[^}]+)\}/gu;

/** A ticket's requester, its CCs and, where the call shows them to others, its files. */
const onIt = (
  one: Named,
  { fields = {}, now = {} }: ApiWrite,
  most: number
) => {
  if (one.people === undefined) {
    return "";
  }
  const others = peopleIn(now[one.people.others ?? ""]);
  const files = now[filesOf(one, fields) ?? ""] ?? "none";
  return [
    ` of ${personSaid(now[one.people.requester] ?? "", most)}`,
    others.length === 0
      ? ""
      : ` with ${others.map((person) => personSaid(person, most)).join(", ")}`,
    files === "none" ? "" : `, files ${whole(files)}`,
  ].join("");
};

/** What a thing is called and its number, once when it has two names; a ticket with what is on it. */
const calledIn = (
  call: ApiWrite,
  { entry, params }: Matched,
  thing: string,
  most: number
) => {
  const one = entry.named.find((each) => each.thing === thing);
  if (one === undefined) {
    return "";
  }
  const name = call.now?.[thing] ?? "";
  const isFirst = entry.named.find((each) => each.id === one.id) === one;
  // A subject may be cut: its number and its people say which ticket it is.
  const other = one.people === undefined ? whole(name) : cut(name, most);
  return [
    one.isPerson === true ? personSaid(name, most) : other,
    isFirst ? ` (${params[one.id] ?? plain(call.fields?.[one.id] ?? "")})` : "",
    onIt(one, call, most),
  ].join("");
};

/** What the person approving the write reads. */
export const writeLine = (call: ApiWrite) => {
  const found = matched(call);
  if (found === undefined) {
    return unknown(call);
  }
  const { entry, params } = found;
  const called = (thing: string, most: number) =>
    calledIn(call, found, thing, most);
  return fittedOrBrief((most, isBrief) => {
    const fields = call.fields ?? {};
    const given =
      entry.told?.(fields, most, params, isBrief) ??
      listing(
        // In the table's order, whatever the caller's.
        ...Object.entries(entry.fields)
          .filter(([name]) => Object.hasOwn(fields, name))
          .map(
            ([name, kind]) =>
              `${name.replaceAll("_", " ")} ${kind.shown(fields[name] ?? null, most)}`
          )
      );
    const does = entry.says.replaceAll(NOW, (_, thing: string) =>
      called(thing, most)
    );
    return `Zendesk: ${does}${given === "" ? "" : `: ${given}`}. ${isBrief ? (entry.brief?.(fields) ?? entry.effect) : entry.effect}`;
  }, call.account);
};
