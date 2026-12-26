// Whether two services' items are the same film or episode. Ids are each service's own, so it is
// told by a shared catalogue id, else by the name: a film's title, or an episode's show, season
// and number. Only what is played in one sitting is compared: a show or a season is never "the
// same play".
import type { Item } from "./shapes.ts";

/** A name without case, accents, punctuation, a leading article or a closing "(2005)" or "(US)". */
export const plainName = (name: string) =>
  name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s*\([^()]*\)\s*$/u, "")
    .replaceAll("&", " and ")
    .replace(/^\s*(?:the|an|a)\s+/u, "")
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");

/** Equal names that say something: two titles of punctuation alone are not the same title. */
const sameName = (a: string, b: string) =>
  plainName(a) !== "" && plainName(a) === plainName(b);

/** True when they share a catalogue id, false when a catalogue tells them apart, else undefined. */
export const byCatalogue = (a: Item, b: Item) => {
  const shared = Object.entries(a.external_ids ?? {}).flatMap(([name, id]) => {
    const other = b.external_ids?.[name];
    return other === undefined ? [] : [other === id];
  });
  if (shared.length === 0) {
    return;
  }
  return shared.includes(true);
};

export const sameThing = (a: Item, b: Item): boolean => {
  if (a.service === b.service && a.id === b.id) {
    return true;
  }
  if (a.kind !== b.kind || (a.kind !== "movie" && a.kind !== "episode")) {
    return false;
  }
  const catalogued = byCatalogue(a, b);
  if (catalogued !== undefined) {
    return catalogued;
  }
  if (a.kind === "movie") {
    return sameName(a.title, b.title);
  }
  return (
    a.show?.season !== undefined &&
    a.show.episode !== undefined &&
    a.show.season === b.show?.season &&
    a.show.episode === b.show.episode &&
    sameName(a.show.title, b.show.title)
  );
};
