// The logo of each service a worker of ours offers, by its service id: Simple Icons' mark where it
// has one we may carry, a monogram where it does not, and a monogram for an id it does not know.
import { ICONS } from "./icons.ts";
import type { Icon } from "./icons.ts";
import { SERVICES } from "./services.ts";
import type { Service } from "./services.ts";

/** A service's logo: its brand mark, or its initials when there is none to draw. */
export type Logo =
  | {
      readonly kind: "icon";
      readonly title: string;
      readonly hex: string;
      readonly path: string;
    }
  | {
      readonly kind: "monogram";
      readonly title: string;
      readonly letters: string;
    };

const known: Readonly<Record<string, Service>> = SERVICES;
const icons: Readonly<Record<string, Icon>> = ICONS;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A text as what a reader sees as single characters, an emoji with its parts included. */
export const charactersOf = (text: string): string[] =>
  [...graphemes.segment(text)].map(({ segment }) => segment);

/** Up to two letters for a name: the first of its first two words, or its first two letters. */
export const lettersOf = (title: string): string => {
  const words = title
    .split(/[\s-]+/u)
    .filter((word) => word !== "")
    .map((word) => [...graphemes.segment(word)].map(({ segment }) => segment));
  const [first = ["?"], second] = words;
  const letters =
    second === undefined
      ? first.slice(0, 2).join("")
      : `${first[0] ?? ""}${second[0] ?? ""}`;
  return letters.toUpperCase();
};

/** What to call an id this package does not know: its words, capitalised. */
const titleOf = (service: string) =>
  service
    .split("-")
    .filter((word) => word !== "")
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ") || "Unknown service";

/**
 * The entry for `service`: its own, else the one of the longest id here it starts with, a
 * hyphen at a time (`google-maps-routes` takes `google-maps`'s, `plex-tv` takes `plex`'s).
 */
export const serviceOf = (service: string): Service | undefined => {
  const parts = service.split("-");
  for (let end = parts.length; end > 0; end -= 1) {
    const id = parts.slice(0, end).join("-");
    if (Object.hasOwn(known, id)) {
      return known[id];
    }
  }
  return undefined;
};

/**
 * The logo of `service`, a service id such as `todoist` or `google-drive`. `name`, the name the
 * service registered under, titles an id this package does not know, in place of the id's words.
 */
export const logoOf = (service: string, name?: string): Logo => {
  const entry = serviceOf(service);
  const given = name?.trim() ?? "";
  const title = entry?.title ?? (given === "" ? titleOf(service) : given);
  const icon = entry?.icon === undefined ? undefined : icons[entry.icon];
  return icon === undefined
    ? { kind: "monogram", letters: entry?.letters ?? lettersOf(title), title }
    : { hex: icon.hex, kind: "icon", path: icon.path, title };
};

/** Relative luminance of a six-digit hex colour, as WCAG defines it. */
const luminanceOf = (hex: string): number => {
  const channel = (at: number) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};

const contrast = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** A near-black page and a white one, the two a logo must show on. */
const DARK = luminanceOf("121212");
const LIGHT = 1;

/**
 * Whether a brand colour would all but vanish on one of the two themes: under 1.5:1 against a
 * near-black or a white background, as black and near-black marks are on a dark page. Such a mark
 * is drawn in the text colour instead. The service's name always stands beside its logo, so a
 * mark is never the only way to read it.
 */
export const vanishes = (hex: string): boolean => {
  if (!/^[0-9a-f]{6}$/iu.test(hex)) {
    return true;
  }
  const own = luminanceOf(hex);
  return contrast(own, DARK) < 1.5 || contrast(own, LIGHT) < 1.5;
};

export { SERVICES } from "./services.ts";
export type { Service } from "./services.ts";
