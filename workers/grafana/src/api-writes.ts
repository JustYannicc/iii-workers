// A write through grafana::api::send: which entry of the table it is, what is wrong with it, and
// what the person approving it reads. Pure.
import { ELSEWHERE, plain, TABLE } from "./api-table.ts";
import type { Entry, Fields, Kind } from "./api-table.ts";
import { itemsIn, replacing } from "./lists.ts";
import { HOLDS_MARK, holdsMark, MARK } from "./secret-names.ts";
import { fieldName, fitted, isShown, listing, whole } from "./words.ts";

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

const SLOT = /^\{(?<name>\w+)\}$/u;
const NUMBER = /^[1-9]\d{0,17}$/u;
/** A uid as Grafana takes one: https://grafana.com/docs/grafana/latest/developers/http_api/ */
const UID = /^[A-Za-z0-9_-]{1,40}$/u;

/** A segment as it reads, when it is written in its one form: encoded once, and no other way. */
const readOnce = (segment: string) => {
  let text = "";
  try {
    text = decodeURIComponent(segment);
  } catch {
    // A % that begins no character: no form of anything.
  }
  const isPlain =
    text !== "" && text !== "." && text !== ".." && !/\p{Cc}/u.test(text);
  return isPlain && encodeURIComponent(text) === segment ? text : undefined;
};

const fills = (name: string, segment: string) => {
  if (name === "name") {
    return readOnce(segment) !== undefined;
  }
  return (name === "annotation_id" ? NUMBER : UID).test(segment);
};

const filled = (template: string, path: string) => {
  const wanted = template.split("/");
  const given = path.split("/");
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
      params[name] = readOnce(segment) ?? "";
    }
  }
  return params;
};

/** The entry a call is: its path is one only in the exact form the table has it. */
export const matched = ({ method, path }: ApiWrite): Matched | undefined => {
  for (const entry of TABLE) {
    const params =
      entry.method === method ? filled(entry.path, path) : undefined;
    if (params !== undefined) {
      return { entry, params };
    }
  }
  return undefined;
};

const unknown = (path: string) => {
  const own = ELSEWHERE.find(([pattern]) => pattern.test(path))?.[1];
  return own === undefined
    ? "this write is not one grafana::api::send knows the effect of (its README lists them), or its path is not in its one form: a person does it in Grafana"
    : `use ${own}, which does this`;
};

const wrongFields = (
  { fields: takes, method, required, together }: Entry,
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
  }
  const missing = required.find((name) => !Object.hasOwn(given, name));
  if (missing !== undefined) {
    return `it needs the field ${missing}`;
  }
  if (together !== undefined) {
    const [one, other, helps] = together;
    if (Object.hasOwn(given, one) !== Object.hasOwn(given, other)) {
      return `${one} and ${other} go together: ${helps}`;
    }
  }
  return (method === "PUT" || method === "PATCH") &&
    names.length > 0 &&
    Object.keys(given).length === 0
    ? `it changes nothing: give ${names.join(", ")}`
    : undefined;
};

/** What a call names: a field that may be left out names nothing then. */
export const namedIn = (
  { entry, params }: Matched,
  fields: Fields | undefined
) =>
  entry.named.filter(
    ({ id, replacedBy }) =>
      (Object.hasOwn(params, id) || Object.hasOwn(fields ?? {}, id)) &&
      (replacedBy === undefined || Object.hasOwn(fields ?? {}, replacedBy))
  );

const wrongNames = (
  named: Entry["named"],
  now: Readonly<Record<string, string>>
) => {
  const missing = named.filter(({ thing }) => (now[thing] ?? "") === "");
  if (missing.length > 0) {
    const asked = missing.map(
      ({ by, replacedBy, thing }) =>
        `now["${thing}"] (its ${by}${replacedBy === undefined ? "" : ', the whole list as a JSON text such as ["a","b"], since the new one takes its place'})`
    );
    return `give ${asked.join(" and ")} as Grafana has it now, which the person reads when approving`;
  }
  const unread = named.find(
    ({ replacedBy, thing }) =>
      replacedBy !== undefined && itemsIn(now[thing] ?? "") === undefined
  );
  if (unread !== undefined) {
    return `now["${unread.thing}"] takes the whole list as Grafana gives it, as a JSON text such as ["a","b"]`;
  }
  const untold = named.find(
    ({ replacedBy, thing }) =>
      replacedBy !== undefined && holdsMark(now[thing] ?? "")
  );
  if (untold !== undefined) {
    return `${untold.thing} hold ${MARK}, so what falls away cannot be told whole: a person does this in Grafana`;
  }
  const things = named.map(({ thing }) => thing);
  return Object.keys(now).every((thing) => things.includes(thing))
    ? undefined
    : `now takes ${things.length === 0 ? "nothing" : `only ${things.join(" and ")}`} for this write`;
};

/** What is wrong with a write that no approval helps, or undefined for one that may run. */
export const wrongWrite = (call: ApiWrite): string | undefined => {
  const found = matched(call);
  if (found === undefined) {
    return unknown(call.path);
  }
  return holdsMark(JSON.stringify([call.fields, call.path]))
    ? HOLDS_MARK
    : (wrongFields(found.entry, call.fields ?? {}) ??
        wrongNames(namedIn(found, call.fields), call.now ?? {}));
};

const FILLED = /\{(?:name|now:(?<thing>[^}]+))\}/gu;

/** What the person approving the write reads. */
export const writeLine = (call: ApiWrite) => {
  const found = matched(call);
  if (found === undefined) {
    return unknown(call.path);
  }
  const { entry, params } = found;
  const { fields = {} } = call;
  const idOf = (thing: string) => {
    const id = entry.named.find((one) => one.thing === thing)?.id ?? "";
    return params[id] ?? plain(call.fields?.[id] ?? "");
  };
  // Two names of one thing say its id once.
  const called = (thing: string) => {
    const said = call.now?.[thing];
    const none = entry.named.find((one) => one.thing === thing)?.none;
    if (none !== undefined && said === "none") {
      return none;
    }
    const id = idOf(thing);
    const first = entry.named.find((one) => idOf(one.thing) === id)?.thing;
    const beside = [
      first === thing ? id : "",
      holdsMark(said ?? "") ? `${MARK} is a part left out here` : "",
    ].filter((one) => one !== "");
    return `${whole(said ?? "")}${beside.length === 0 ? "" : ` (${beside.join("; ")})`}`;
  };
  // In one go, so nothing in a name is filled in itself.
  const does = entry.says.replaceAll(FILLED, (_, thing?: string) =>
    thing === undefined ? whole(params.name ?? "") : called(thing)
  );
  // An id that is named is said beside its name.
  const beside = namedIn(found, call.fields)
    .filter(
      ({ replacedBy, thing }) =>
        replacedBy === undefined && !entry.says.includes(`{now:${thing}}`)
    )
    .map(({ thing }) => `${thing} ${called(thing)}`);
  /** A field as the person reads it, with what goes for it. */
  const told = (field: string, kind: Kind, most: number, isBrief: boolean) => {
    const value = fields[field] ?? null;
    const list = entry.named.find(({ replacedBy }) => replacedBy === field);
    const loses = entry.loses?.[field];
    const shown =
      list === undefined
        ? kind.shown(value, most)
        : replacing(call.now?.[list.thing] ?? "", value, isBrief);
    return `${field.replaceAll("_", " ")} ${shown}${loses === undefined ? "" : `, ${loses}`}`;
  };
  const says = (isBrief: boolean) => (most: number) => {
    const given = listing(
      ...beside,
      // In the table's order, whatever the caller's.
      ...Object.entries(entry.fields)
        .filter(
          ([name]) =>
            Object.hasOwn(fields, name) &&
            !entry.named.some(({ id }) => id === name)
        )
        .map(([name, kind]) => told(name, kind, most, isBrief))
    );
    const effect = isBrief ? (entry.brief ?? entry.effect) : entry.effect;
    return `Grafana: ${does}${given === "" ? "" : `: ${given}`}. ${effect}`;
  };
  const full = fitted(says(false), call.account);
  return isShown(full) ? full : fitted(says(true), call.account);
};
