// Reading many things by name in one request. Google takes the names as one query parameter repeated
// for each (`?resourceNames=people/c1&resourceNames=people/c2`), and a request's `query` holds one
// value for each name. So they stand in the path's own query, each a placeholder that connect fills
// from `params`: what it records of the request names the placeholders, never the values.
import type { ServiceCall } from "connect/service";
import type { Effect } from "effect";

/** What `defineService` answers, as far as this needs it. */
interface Kit<E, R> {
  readonly send: (request: ServiceCall) => Effect.Effect<unknown, E, R>;
}

/**
 * One GET of `path`, a method of the service such as `/v1/people:batchGet`, with the parameter `name`
 * once for each of `values`. How many it takes at once is on the method's own page.
 */
export const getMany = <E, R>(
  { send }: Kit<E, R>,
  {
    name,
    path,
    values,
    ...more
  }: Pick<ServiceCall, "account" | "path" | "query"> & {
    readonly name: string;
    readonly values: readonly string[];
  }
) =>
  send({
    ...more,
    method: "GET",
    params: Object.fromEntries(
      values.map((value, at) => [`${name}_${at}`, value])
    ),
    path: `${path}?${values.map((_, at) => `${name}={${name}_${at}}`).join("&")}`,
  });
