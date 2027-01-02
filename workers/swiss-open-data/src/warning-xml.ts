// MeteoAlarm's two smaller forms of the same warnings: its Atom list, which has every current warning
// with its outline and no text, and one warning in full, in CAP 1.2. Both are written by one program
// in one fixed form, so they are read by their tags; whatever doesn't fit that form is undefined, and
// the whole feed is read instead.
import type { Alert } from "./warnings.ts";

/** One warning as the list has it. */
export interface Listed {
  readonly id: string;
  /** Its own id at MeteoAlarm, where it can be read in full. */
  readonly page: string;
  readonly area: string;
  readonly event: string;
  readonly level: number;
  readonly expires: string;
  readonly cancelled: boolean;
  readonly polygons: readonly string[];
}

const ENTITIES = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["quot", '"'],
]);

const plain = (text: string): string =>
  text
    .replaceAll(
      /&(?:#x(?<hex>[\da-f]+)|#(?<decimal>\d+)|(?<name>[a-z]+));/giu,
      (whole: string, hex?: string, decimal?: string, name?: string) => {
        if (name !== undefined) {
          return ENTITIES.get(name) ?? whole;
        }
        const code =
          hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
        return code <= 0x10_ff_ff ? String.fromCodePoint(code) : whole;
      }
    )
    .trim();

/** Every element with this tag, by what is inside it. */
const inside = (xml: string, tag: string): string[] => {
  const found: string[] = [];
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  let from = xml.indexOf(open);
  while (from !== -1) {
    const end = xml.indexOf(close, from);
    if (end === -1) {
      break;
    }
    found.push(xml.slice(from + open.length, end));
    from = xml.indexOf(open, end);
  }
  return found;
};

const textOf = (xml: string, tag: string): string | undefined => {
  const [first] = inside(xml, tag);
  return first === undefined ? undefined : plain(first);
};

/** MeteoAlarm's colours, which the list names instead of the level. */
const LEVELS = new Map([
  ["Green", 1],
  ["Yellow", 2],
  ["Orange", 3],
  ["Red", 4],
]);

const PAGE =
  /href="https:\/\/feeds\.meteoalarm\.org\/api\/v1\/warnings\/feeds-switzerland\/(?<page>[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})"/u;

const listedOf = (entry: string): Listed | undefined => {
  const id = textOf(entry, "cap:identifier");
  const area = textOf(entry, "cap:areaDesc");
  const event = textOf(entry, "cap:event");
  const expires = textOf(entry, "cap:expires");
  const level = LEVELS.get((textOf(entry, "title") ?? "").split(" ")[0] ?? "");
  const page = PAGE.exec(entry)?.groups?.page;
  const polygons = inside(entry, "cap:polygon");
  if (
    id === undefined ||
    area === undefined ||
    event === undefined ||
    expires === undefined ||
    Number.isNaN(Date.parse(expires)) ||
    level === undefined ||
    page === undefined ||
    polygons.length === 0
  ) {
    return undefined;
  }
  return {
    area,
    cancelled: textOf(entry, "cap:message_type") === "Cancel",
    event,
    expires,
    id,
    level,
    page,
    polygons,
  };
};

/**
 * The list's warnings. Undefined when it isn't in the form known here, and also when it is empty: a
 * list nobody keeps up any more looks just like a day without warnings.
 */
export const listedWarnings = (xml: string): Listed[] | undefined => {
  const entries = inside(xml, "entry");
  const listed = entries.flatMap((entry) => listedOf(entry) ?? []);
  return xml.trimEnd().endsWith("</feed>") &&
    entries.length > 0 &&
    listed.length === entries.length
    ? listed
    : undefined;
};

/** The fields of an element that are there, each by its tag. */
const fields = <K extends string>(xml: string, tags: readonly K[]) => {
  const found: Partial<Record<K, string>> = {};
  for (const tag of tags) {
    const text = textOf(xml, tag);
    if (text !== undefined) {
      found[tag] = text;
    }
  }
  return found;
};

const numberIn = (xml: string, tag: string): number | null => {
  const text = textOf(xml, tag);
  const value = text === undefined || text === "" ? Number.NaN : Number(text);
  return Number.isFinite(value) ? value : null;
};

/** One warning in full; undefined when it isn't in the form known here. */
export const alertOf = (xml: string): Alert | undefined => {
  const identifier = textOf(xml, "identifier");
  const info = inside(xml, "info").map((each) => ({
    ...fields(each, [
      "certainty",
      "description",
      "expires",
      "headline",
      "instruction",
      "onset",
      "senderName",
      "severity",
    ]),
    area: inside(each, "area").map((area) => ({
      altitude: numberIn(area, "altitude"),
      areaDesc: textOf(area, "areaDesc") ?? "",
      ceiling: numberIn(area, "ceiling"),
      polygon: inside(area, "polygon"),
    })),
    event: textOf(each, "event") ?? "",
    language: textOf(each, "language") ?? "",
    parameter: inside(each, "parameter").map((parameter) => ({
      value: textOf(parameter, "value") ?? "",
      valueName: textOf(parameter, "valueName") ?? "",
    })),
  }));
  const whole =
    identifier !== undefined &&
    info.length > 0 &&
    info.every(
      ({ area, event, language }) =>
        area.length > 0 && event !== "" && language !== ""
    );
  return whole ? { identifier, info } : undefined;
};
