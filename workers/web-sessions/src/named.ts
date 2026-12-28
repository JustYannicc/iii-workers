// Whose account a signed-in page says it is, for the site that says where that stands.
import { Effect, Schema } from "effect";

import type { Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";

/** A name longer than this is a page's text, not a name. */
const LONGEST = 120;

const Named = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(LONGEST)),
});

/** The name on the page the tab is on now, or nothing: never a reason for a sign-in to fail. */
export const nameOn = (tab: Tab, site: Site) => {
  const { signed_in_as: field } = site;
  return field === undefined
    ? Effect.succeed<string | undefined>(undefined)
    : tab.read(undefined, { name: field }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Named)),
        Effect.map(({ name }) => name),
        // Swallowed on purpose: the person is then told that iii cannot tell whose it is.
        Effect.orElseSucceed((): string | undefined => undefined)
      );
};
