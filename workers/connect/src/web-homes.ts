import { Effect, Option } from "effect";
import type { Duration } from "effect";
import { call } from "iii-effect";

import { webAccountsList } from "./callees.ts";
import { servedByKeeper } from "./web-keepers.ts";

/** What web-sessions lists of a site, asked now; none when it does not answer. */
export const askListing = (site: string, timeout?: Duration.Input) =>
  call(
    webAccountsList,
    { site },
    timeout === undefined ? {} : { timeout }
  ).pipe(Effect.option);

/** Whether a keeper answers what it lists: the same for every site. */
export const keeperLists = servedByKeeper(webAccountsList.id);

// Only homes are choices. Providers and other hosts also appear in origins.
// The first origin is the implicit default even when it is not a sign_in_at key.
export const homesOf = Effect.fnUntraced(function* homesOf<E, R, R2>(
  site: string,
  lists: Effect.Effect<boolean, E, R>,
  ask: (
    site: string
  ) => Effect.Effect<
    Option.Option<typeof webAccountsList.output.Type>,
    never,
    R2
  >
) {
  if (!(yield* lists)) {
    return { homes: [] };
  }
  const listed = yield* ask(site);
  const entry = Option.getOrUndefined(listed)?.sites?.find(
    (item) => item.site === site
  );
  if (entry === undefined) {
    return { homes: [] };
  }
  const homes = entry.origins.filter((origin) =>
    Object.hasOwn(entry.sign_in_at ?? {}, origin)
  );
  const [first] = entry.origins;
  if (first !== undefined && homes.length > 0 && !homes.includes(first)) {
    return { homes, default_home: first };
  }
  return { homes };
});
