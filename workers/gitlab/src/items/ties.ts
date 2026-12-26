// What an item is tied to: the issues a merge request closes, the merge requests that close an issue, and
// the issues one is linked with.
import { Effect, Schema } from "effect";

import { maybe } from "../contracts.ts";
import type { Tie } from "../contracts/items-read.ts";
import { closedByAt, closesAt, linksAt } from "../item-places.ts";
import { categoryOf } from "../linked.ts";
import { get } from "../requests.ts";
import type { At } from "../requests.ts";
import type { Address } from "./address.ts";
import { idOf, labelOf } from "./address.ts";
import type { Who } from "./problems.ts";

/** One of another tracker, such as Jira, has a number of its own kind and nothing else. */
const Other = Schema.Struct({
  draft: maybe(Schema.Boolean),
  iid: maybe(Schema.Int),
  link_type: maybe(Schema.String),
  state: maybe(Schema.String),
  title: Schema.String,
  web_url: maybe(Schema.String),
});

const ADDRESS =
  /^https?:\/\/[^/]+\/(?<scope>.+?)\/-\/(?<what>merge_requests|issues|work_items)\/\d+/u;

const RELATIONS = new Map([
  ["blocks", "blocks"],
  ["is_blocked_by", "blocked_by"],
] as const);

const tieOf = (
  host: string,
  relation: Tie["relation"],
  { draft, iid, state, title, web_url }: typeof Other.Type
): Tie[] => {
  const { scope, what } = ADDRESS.exec(web_url ?? "")?.groups ?? {};
  const url = web_url ?? undefined;
  const number = iid ?? undefined;
  const stands = state ?? undefined;
  if (
    scope === undefined ||
    url === undefined ||
    number === undefined ||
    stands === undefined
  ) {
    return [];
  }
  const kind = what === "merge_requests" ? "pull_request" : "issue";
  return [
    {
      item: {
        id: idOf({ host, iid: number, kind, scope }),
        label: labelOf(kind, number),
        state: { category: categoryOf(stands, draft === true) },
        title,
        url,
      },
      relation,
    },
  ];
};

const others = (account: string, where: At) =>
  get(account, where, Schema.Array(Other), { per_page: 100 });

/** https://docs.gitlab.com/api/merge_requests/, issues/ and issue_links/ */
export const tiesOf = (who: Who, { iid, kind, scope }: Address) => {
  const { account, host } = who;
  if (kind === "pull_request") {
    return others(account, closesAt(scope, iid)).pipe(
      Effect.map((all) => all.flatMap((one) => tieOf(host, "closes", one)))
    );
  }
  return Effect.all(
    [
      others(account, closedByAt(scope, iid)),
      others(account, linksAt(scope, iid)),
    ],
    { concurrency: 2 }
  ).pipe(
    Effect.map(([closing, linked]) => [
      ...closing.flatMap((one) => tieOf(host, "closed_by", one)),
      ...linked.flatMap((one) =>
        tieOf(
          host,
          [...RELATIONS].find(([name]) => name === one.link_type)?.[1] ??
            "relates",
          one
        )
      ),
    ])
  );
};
