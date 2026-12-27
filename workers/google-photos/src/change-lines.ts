// The lines a person approves for what this app changes in its own albums and items. Google does not
// tell an app whether an album is shared, so each says that others may see the change.
import {
  approvalLine,
  count,
  cutName,
  cutSized,
  exact,
  joined,
  line,
  nothing,
  own,
  shown,
} from "person-approval/line";
import type { Said } from "person-approval/line";

interface OfAlbum {
  readonly account?: string | undefined;
  readonly album_title: string;
  readonly id: string;
}
interface Named {
  readonly filename: string;
  readonly id: string;
}
interface Place {
  readonly latitude?: number | undefined;
  readonly longitude?: number | undefined;
  readonly name: string;
}

const SEEN = own("Whoever the album is shared with sees it");
/** The line with the album's whole title, or, where that does not fit, with the title cut. */
const titled = (title: string, lineWith: (title: Said) => Said): Said => {
  const whole = lineWith(exact(title));
  return shown(whole) === undefined ? lineWith(cutName(title)) : whole;
};

/** The line of a change to an album, named by its title. */
const ofAlbum = (
  { account, album_title, id }: OfAlbum,
  what: (album: Said) => Said
) =>
  titled(album_title, (title) =>
    approvalLine(what(line`the Google Photos album ${title}`), { account, id })
  );

const nameOf = ({ filename }: Named) =>
  filename === "" ? own("one without a name") : exact(filename);

type OfItems = OfAlbum & { readonly items: readonly Named[] };

/**
 * The line with how many items there are and as many of their names as it takes, each whole. Their
 * ids are in the call. File names are left out before the title is cut; with one name and a cut
 * title it may still not fit: then the call is refused.
 */
const withItems = (
  input: OfItems,
  what: (items: Said, album: Said) => Said
): Said => {
  const names = input.items.map(nameOf);
  const naming = (title: Said, many: number) => {
    const more = names.length - many;
    const items = line`${count(names.length, "item")} (${joined(names.slice(0, many))}${more === 0 ? nothing : line` and ${more} more`})`;
    return approvalLine(what(items, line`the Google Photos album ${title}`), {
      account: input.account,
      id: input.id,
    });
  };
  return titled(input.album_title, (title) => {
    let many = names.length;
    while (many > 1 && shown(naming(title, many)) === undefined) {
      many -= 1;
    }
    return naming(title, many);
  });
};

export const addItemsLine = (input: OfItems) =>
  withItems(input, (items, album) => line`Put ${items} into ${album}. ${SEEN}`);

export const removeItemsLine = (input: OfItems) =>
  withItems(
    input,
    (items, album) =>
      line`Take ${items} out of ${album}; they stay in the library. Whoever the album is shared with loses them`
  );

export const updateAlbumLine = (
  input: OfAlbum & {
    readonly cover?: Named | undefined;
    readonly title?: string | undefined;
  }
) => {
  const title =
    input.title === undefined
      ? nothing
      : line`rename it to ${cutName(input.title)}`;
  const cover =
    input.cover === undefined
      ? nothing
      : line`make ${nameOf(input.cover)} its cover`;
  const and =
    input.title === undefined || input.cover === undefined
      ? nothing
      : own(" and ");
  return ofAlbum(
    input,
    (album) => line`Change ${album}: ${title}${and}${cover}. ${SEEN}`
  );
};

const placeOf = ({ latitude, longitude, name }: Place) =>
  latitude === undefined || longitude === undefined
    ? cutName(name)
    : line`${cutName(name)} (${latitude}, ${longitude})`;

type Enrichment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "location"; readonly place: Place }
  | { readonly from: Place; readonly kind: "map"; readonly to: Place };

const enrichmentOf = (enrichment: Enrichment) => {
  switch (enrichment.kind) {
    case "text": {
      return line`the text ${cutSized(enrichment.text)}`;
    }
    case "location": {
      return line`the place ${placeOf(enrichment.place)}`;
    }
    case "map": {
      return line`a map from ${placeOf(enrichment.from)} to ${placeOf(enrichment.to)}`;
    }
    default: {
      return enrichment satisfies never;
    }
  }
};

interface Position {
  readonly after_enrichment_id?: string | undefined;
  readonly after_item?: Named | undefined;
  readonly at_start?: boolean | undefined;
}

/** Where it goes. Google names no enrichment to an app, so after one it is only a place in it. */
const positionOf = (input: Position) => {
  if (input.after_item !== undefined) {
    return line`after ${nameOf(input.after_item)}`;
  }
  if (input.after_enrichment_id !== undefined) {
    return own("at a place in the album");
  }
  return input.at_start === true ? own("at the start") : own("at the end");
};

export const addEnrichmentLine = (
  input: OfAlbum & Position & { readonly enrichment: Enrichment }
) =>
  ofAlbum(
    input,
    (album) =>
      line`Add ${enrichmentOf(input.enrichment)} to ${album}, ${positionOf(input)}. ${SEEN}`
  );

export const updateItemLine = (input: {
  readonly account?: string | undefined;
  readonly description: string;
  readonly description_now: string;
  readonly filename: string;
  readonly id: string;
}) =>
  approvalLine(
    line`Change the description of ${nameOf(input)} in Google Photos from ${cutSized(input.description_now)} to ${cutSized(input.description)}. Whoever it is shared with can see it`,
    { account: input.account, id: input.id }
  );
