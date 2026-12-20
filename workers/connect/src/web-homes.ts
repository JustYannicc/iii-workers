import { Effect, Option } from "effect";
import { call } from "iii-effect";

import { webAccountsList } from "./callees.ts";
import { servedByKeeper } from "./web-keepers.ts";

// Only homes are choices. Providers and other hosts also appear in origins.
// The first origin is the implicit default even when it is not a sign_in_at key.
export const homesOf = Effect.fnUntraced(function* homesOf(site: string) {
  if (!(yield* servedByKeeper(webAccountsList.id))) {
    return { homes: [] };
  }
  const listed = yield* call(webAccountsList, { site }).pipe(Effect.option);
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
