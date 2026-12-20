import { Effect, Option } from "effect";
import { call } from "iii-effect";

import { webAccountsList } from "./callees.ts";
import { servedByKeeper } from "./web-keepers.ts";

// Only homes are choices. Providers and other hosts also appear in origins.
// Keep the site's order, with its default first, even if the map was reordered.
export const homesOf = Effect.fnUntraced(function* homesOf(site: string) {
  if (!(yield* servedByKeeper(webAccountsList.id))) {
    return [];
  }
  const listed = yield* call(webAccountsList, { site }).pipe(Effect.option);
  const entry = Option.getOrUndefined(listed)?.sites?.find(
    (item) => item.site === site
  );
  if (entry === undefined) {
    return [];
  }
  const homes = entry.sign_in_at ?? {};
  return entry.origins.filter((origin) => Object.hasOwn(homes, origin));
});
