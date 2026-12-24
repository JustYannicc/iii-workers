// The lines a person approves for what this app changes in its own albums and items. Google does not
// tell an app whether an album is shared, so each says that others may see the change.
import {
  approvalLine,
  count,
  cut,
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

const SEEN = own("If the album is shared, its members see it");
/** A title up to this long is never shortened: file names are left out first. */
const TITLE = 60;

const albumOf = ({ album_title }: OfAlbum) =>
  line`the Google Photos album ${album_title.length > TITLE ? cut(album_title) : exact(album_title)}`;

const nameOf = ({ filename }: Named) =>
  filename === "" ? own("one without a name") : exact(filename);

/**
 * The line with how many items there are and as many of their names as it takes, each whole. Their
 * ids are in the call. With one name it may still not fit: then the call is refused.
 */
const withItems = (
  items: readonly Named[],
  lineWith: (items: Said) => Said
): Said => {
  const names = items.map(nameOf);
  const naming = (many: number) => {
    const more = names.length - many;
    return lineWith(
      line`${count(items.length, "item")} (${joined(names.slice(0, many))}${more === 0 ? nothing : line` and ${more} more`})`
    );
  };
  let many = names.length;
  while (many > 1 && shown(naming(many)) === undefined) {
    many -= 1;
  }
  return naming(many);
};

type OfItems = OfAlbum & { readonly items: readonly Named[] };

export const addItemsLine = (input: OfItems) =>
  withItems(input.items, (items) =>
    approvalLine(line`Put ${items} into ${albumOf(input)}. ${SEEN}`, {
      account: input.account,
      id: input.id,
    })
  );

export const removeItemsLine = (input: OfItems) =>
  withItems(input.items, (items) =>
    approvalLine(
      line`Take ${items} out of ${albumOf(input)}; they stay in the library. If the album is shared, its members lose them`,
      { account: input.account, id: input.id }
    )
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
      : line`rename it to ${cut(input.title)}`;
  const cover =
    input.cover === undefined
      ? nothing
      : line`make ${nameOf(input.cover)} its cover`;
  const and =
    input.title === undefined || input.cover === undefined
      ? nothing
      : own(" and ");
  return approvalLine(
    line`Change ${albumOf(input)}: ${title}${and}${cover}. ${SEEN}`,
    { account: input.account, id: input.id }
  );
};

const placeOf = ({ latitude, longitude, name }: Place) =>
  latitude === undefined || longitude === undefined
    ? cut(name)
    : line`${cut(name)} (${latitude}, ${longitude})`;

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
  approvalLine(
    line`Add ${enrichmentOf(input.enrichment)} to ${albumOf(input)}, ${positionOf(input)}. ${SEEN}`,
    { account: input.account, id: input.id }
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
