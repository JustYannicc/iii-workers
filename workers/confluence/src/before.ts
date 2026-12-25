// What a change replaces, read just before it, so that whoever asked can put it back. It is handed
// back in the answer and goes nowhere else.
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { idAt } from "./names/reads.ts";
import type { Fails, Needs, Site } from "./names/reads.ts";
import { PLACES, spaceByKey } from "./names/things.ts";
import type { Kind } from "./names/things.ts";
import { service } from "./service.ts";
import { ifNone } from "./written.ts";

type Reading = (
  at: Site,
  given: Given
) => Effect.Effect<Effect.Success<ReturnType<Site["send"]>>, Fails, Needs>;

const Thing = Schema.Record(Schema.String, Schema.Json);

/** Those of `fields` that a thing has now: `read` asks Confluence for it. */
export const kept =
  (read: Reading, fields: readonly string[]) => (given: Given, at: Site) =>
    read(at, given).pipe(
      service.as(Thing),
      Effect.map((thing) =>
        Object.fromEntries(
          fields.flatMap((field) => {
            const { [field]: value } = thing;
            return value === undefined ? [] : [[field, value]];
          })
        )
      )
    );

/** `read`, and `none` when there is none, a 404. */
export const orElse = <A, B, R>(read: Effect.Effect<A, Fails, R>, none: B) =>
  ifNone(read, () => Effect.succeed(none));

/** The whole answer; null when there is none. */
export const whatItIs = (read: Reading) => (given: Given, at: Site) =>
  orElse(read(at, given).pipe(service.as(Schema.Json)), null);

/** What hangs on a thing, below its own address: its permissions, its classification level. */
export const partOf =
  (
    kind: Kind,
    part: string,
    query: Readonly<Record<string, number>> = {}
  ): Reading =>
  (at, given) =>
    at.send({
      method: "GET",
      params: { id: idAt(given, "id"), part, place: PLACES[kind] },
      path: `${at.v2}/{place}/{id}/{part}`,
      query,
    });

/** What hangs on a space, by the key a call has. */
export const ofSpace =
  (part: string): Reading =>
  (at, given) =>
    at.send({
      method: "GET",
      params: { key: idAt(given, "spaceKey"), part },
      path: `${at.v1}/space/{key}/{part}`,
    });

/** A space as it is: what a change of it replaces. */
export const spaceNow = (given: Given, at: Site) =>
  spaceByKey(at, idAt(given, "spaceKey")).pipe(
    // A key nobody has asks for the space 0, which Confluence does not find either.
    Effect.flatMap((space) =>
      kept(
        (site) =>
          site.send({
            method: "GET",
            params: { id: space?.id ?? "0" },
            path: `${site.v2}/spaces/{id}`,
            query: { "description-format": "plain" },
          }),
        ["name", "description", "homepageId", "status"]
      )(given, at)
    )
  );
