// Which accounts a page can list from.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";

import { FILTERS, itemSources } from "../contracts/items.ts";
import type { Source } from "../contracts/items.ts";
import { accounts } from "./accounts.ts";
import type { Account } from "./accounts.ts";
import { problemOf } from "./problems.ts";

const sourceOf = (
  { account, failure, host, me, source }: Account,
  isOnly: boolean
): Source => ({
  ...given({ problem: failure && problemOf(failure) }),
  account,
  filters: [...FILTERS],
  host,
  id: source,
  kinds: ["pull_request", "issue"],
  me,
  // Two accounts of one GitLab are told apart by their names.
  name: `${host === "gitlab.com" ? "GitLab" : host}${isOnly ? "" : ` (${account})`}`,
  provider: "gitlab",
  sorts: ["updated", "created", "oldest"],
  states: ["open", "closed", "merged", "all"],
});

export const itemSourcesLive = implement(itemSources, () =>
  accounts.pipe(
    Effect.match({
      // An answer too: a failed call has only a sentence.
      onFailure: (failure) => ({ problems: [problemOf(failure)], sources: [] }),
      onSuccess: (all) => ({
        problems: [],
        sources: all.map((each) =>
          sourceOf(
            each,
            all.filter(({ host }) => host === each.host).length === 1
          )
        ),
      }),
    })
  )
);
