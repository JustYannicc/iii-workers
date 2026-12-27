// Which Jira sites a page can list from.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { problemOf } from "item-pages";

import { FILTERS, itemSources } from "../contracts/items.ts";
import type { Source as Listed } from "../contracts/items.ts";
import { known } from "./accounts.ts";
import type { Source } from "./accounts.ts";
import { viewsOf } from "./views.ts";

/** Told apart by the address where there are several sites, by the account where two reach one. */
const nameOf = ({ account, host }: Source, all: readonly Source[]) => {
  const isOnlySite = all.every((one) => one.host === host);
  const isAlone = all.filter((one) => one.host === host).length === 1;
  return `${isOnlySite ? "Jira" : host}${isAlone ? "" : ` (${account})`}`;
};

/** What on-change looks at by itself, so that no page has to (open.ts, looks.ts). */
const WATCHES = ["item", "list"] as const;

export const itemSourcesLive = implement(itemSources, () =>
  Effect.gen(function* listSources() {
    const found = yield* Effect.result(known);
    if (found._tag === "Failure") {
      // An answer too: a failed call has only a sentence.
      return {
        problems: [problemOf(found.failure)],
        sources: [],
        watches: WATCHES,
      };
    }
    const { problems, sources } = found.success;
    const each = yield* Effect.forEach(
      sources,
      (who) =>
        viewsOf(who).pipe(
          Effect.match({
            onFailure: (failure) => ({
              problems: [problemOf(failure)],
              views: undefined,
            }),
            onSuccess: (views) => ({ problems: [], views }),
          }),
          Effect.map((one) => {
            const { account, host, me, source } = who;
            const listed: Listed = {
              ...given({ views: one.views }),
              account,
              filters: [...FILTERS],
              host,
              id: source,
              kinds: ["issue"],
              me,
              name: nameOf(who, sources),
              provider: "jira",
              sorts: ["updated", "created", "oldest"],
              states: ["open", "closed", "all"],
            };
            return { listed, problems: one.problems };
          })
        ),
      { concurrency: "unbounded" }
    );
    return {
      problems: [...problems, ...each.flatMap((one) => one.problems)],
      sources: each.map(({ listed }) => listed),
      watches: WATCHES,
    };
  })
);
