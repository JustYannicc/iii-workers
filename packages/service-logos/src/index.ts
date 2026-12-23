// A service's bundled mark or, for an id without one, only its title.
import type { Icon } from "./drawing.ts";
import { ICONS } from "./icons.ts";
import { SERVICES } from "./services.ts";
import type { Service } from "./services.ts";

/** A service's logo: its bundled mark, or "none" where a page draws the vendor's site icon. */
export type Logo =
  | (Icon & { readonly kind: "icon" })
  | { readonly kind: "none"; readonly title: string };

const known: Readonly<Record<string, Service>> = SERVICES;
const icons: Readonly<Record<string, Icon>> = ICONS;

/** What to call an id this package does not know: its words, capitalised. */
const titleOf = (service: string) =>
  service
    .split("-")
    .filter((word) => word !== "")
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ") || "Unknown service";

/**
 * The entry for `service`: its own, else the one of the longest id here it starts with, a
 * hyphen at a time (`google-maps-routes` takes `google-maps`'s, `plex-tv` takes `plex`'s). An
 * `exact` entry is for its own id alone.
 */
export const serviceOf = (service: string): Service | undefined => {
  const parts = service.split("-");
  for (let end = parts.length; end > 0; end -= 1) {
    const id = parts.slice(0, end).join("-");
    const entry = Object.hasOwn(known, id) ? known[id] : undefined;
    if (entry !== undefined && (entry.exact !== true || id === service)) {
      return entry;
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
    ? { kind: "none", title }
    : { ...icon, kind: "icon", title };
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
 * near-black or a white background. Pass "dark" when choosing between two variants on a dark tile.
 */
export const vanishes = (hex: string, theme?: "dark"): boolean => {
  if (!/^[0-9a-f]{6}$/iu.test(hex)) {
    return true;
  }
  const own = luminanceOf(hex);
  return (
    contrast(own, DARK) < 1.5 ||
    (theme !== "dark" && contrast(own, LIGHT) < 1.5)
  );
};

/**
 * Whether a mark in these colours is drawn in the page's text colour instead: each would vanish on
 * one of the themes, and no two stand apart from each other. Notion's black on white does, and
 * shows on both.
 */
export const takesTextColour = (hexes: readonly string[]): boolean => {
  const own = hexes.map(luminanceOf);
  return (
    hexes.every((hex) => vanishes(hex)) &&
    contrast(Math.max(...own), Math.min(...own)) < 1.5
  );
};

export { ICONS } from "./icons.ts";
export { SERVICES } from "./services.ts";
export type { Service } from "./services.ts";
