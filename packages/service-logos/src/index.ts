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

export type { Icon } from "./drawing.ts";
export { takesTextColour, vanishes } from "./colour.ts";
export { ICONS } from "./icons.ts";
export { SERVICES } from "./services.ts";
export type { Service } from "./services.ts";
