// Where a search stopped, as text the caller hands back: the id to continue before, and a mark of
// the search it belongs to, so a cursor used with another search is refused, not followed.
import { createHash } from "node:crypto";

import { isRecord } from "./facts.ts";

/** The same value with every object's keys in order, so equal questions are written equally. */
const ordered = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(ordered);
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, ordered(value[key])])
    );
  }
  return value;
};

/** A short mark of what a search asks: its conditions and its time window, as they were given. */
export const markOf = (asked: {
  readonly where?: unknown;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}): string =>
  createHash("sha1")
    .update(
      JSON.stringify(
        ordered({
          from: asked.from ?? null,
          to: asked.to ?? null,
          where: asked.where ?? [],
        })
      )
    )
    .digest("hex")
    .slice(0, 8);

/** The cursor for continuing the search marked `mark` before `id`. */
export const cursorOf = (id: number, mark: string): string =>
  `${id.toString(36)}-${mark}`;

/**
 * The id a cursor continues before, `foreign` when it belongs to another search, `malformed` when
 * it is not a cursor.
 */
export const readCursor = (
  cursor: string,
  mark: string
): number | "foreign" | "malformed" => {
  const parts = /^(?<id>[0-9a-z]{1,11})-(?<mark>[0-9a-f]{8})$/u.exec(
    cursor
  )?.groups;
  const id = Number.parseInt(parts?.id ?? "", 36);
  if (parts === undefined || !Number.isSafeInteger(id)) {
    return "malformed";
  }
  return parts.mark === mark ? id : "foreign";
};
