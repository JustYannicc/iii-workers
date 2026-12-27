// What an issue is tied to, as Jira itself says it: its parent, its subtasks, its links, and the pull
// requests among its web links. Jira's development panel has no public API, so a branch or a pull request
// that only that panel shows is not here.
import { Option, Schema } from "effect";
import { titleLine } from "linked-items";

import type { Tie } from "../contracts/items-read.ts";
import { ifReadable } from "../jira-time.ts";
import { named } from "./address.ts";
import { browse, stateOf, Status, titleOf } from "./rows.ts";

const left = <S extends Schema.Top>(schema: S) =>
  ifReadable(Schema.NullOr(schema));

const Other = Schema.Struct({
  fields: left(
    Schema.Struct({ status: left(Status), summary: left(Schema.String) })
  ),
  key: Schema.String,
});
const Link = Schema.Struct({
  inwardIssue: left(Other),
  outwardIssue: left(Other),
  type: left(
    Schema.Struct({ inward: left(Schema.String), outward: left(Schema.String) })
  ),
});
export const TieFields = {
  issuelinks: left(Schema.Array(Schema.Json)),
  parent: left(Other),
  subtasks: left(Schema.Array(Schema.Json)),
};
const Tied = Schema.Struct(TieFields);

const otherIn = Schema.decodeUnknownOption(Other);
const linkIn = Schema.decodeUnknownOption(Link);

const tieTo = (
  host: string,
  relation: Tie["relation"],
  { fields, key }: typeof Other.Type
): Tie => {
  const { id, label } = named({ host, key });
  const status = fields?.status ?? undefined;
  return {
    item: {
      id,
      label,
      ...(status !== undefined && { state: stateOf(status) }),
      title: titleOf(key, fields?.summary),
      url: browse(host, key),
    },
    relation,
  };
};

/** A link is called what its site calls it; the two that say who waits for whom are told apart. */
const relationOf = (words: string | null | undefined): Tie["relation"] => {
  const said = words?.trim().toLowerCase();
  if (said === "blocks") {
    return "blocks";
  }
  return said === "is blocked by" ? "blocked_by" : "relates";
};

/** Each tie once: two links of different names can say the same here. */
const once = (ties: readonly Tie[]): readonly Tie[] => [
  ...new Map(
    ties.map((tie) => [`${tie.relation} ${tie.item.id}`, tie])
  ).values(),
];

export const tiesIn = (
  host: string,
  { issuelinks, parent, subtasks }: typeof Tied.Type
): readonly Tie[] =>
  once([
    ...(parent === undefined || parent === null
      ? []
      : [tieTo(host, "parent", parent)]),
    ...(subtasks ?? []).flatMap((raw) =>
      Option.match(otherIn(raw), {
        onNone: () => [],
        onSome: (one) => [tieTo(host, "child", one)],
      })
    ),
    ...(issuelinks ?? []).flatMap((raw) => {
      const link = Option.getOrUndefined(linkIn(raw));
      if (link === undefined) {
        return [];
      }
      const { inwardIssue, outwardIssue, type } = link;
      return [
        ...(outwardIssue
          ? [tieTo(host, relationOf(type?.outward), outwardIssue)]
          : []),
        ...(inwardIssue
          ? [tieTo(host, relationOf(type?.inward), inwardIssue)]
          : []),
      ];
    }),
  ]);

export const WebLinks = Schema.Array(
  Schema.Struct({
    object: left(
      Schema.Struct({ title: left(Schema.String), url: left(Schema.String) })
    ),
  })
);

/** How GitHub and GitLab write the address of one: only such an address says that it is one. */
const PULL = /^\/(?<scope>[^/]+\/[^/]+)\/pull\/(?<key>[1-9]\d{0,9})(?:\/|$)/u;
const MERGE =
  /^\/(?<scope>[^/]+(?:\/[^/]+)+)\/-\/merge_requests\/(?<key>[1-9]\d{0,9})(?:\/|$)/u;

const KNOWN = new Set(["github.com", "gitlab.com"]);

/** The pull requests among an issue's web links. */
export const pullsIn = (links: typeof WebLinks.Type): readonly Tie[] => {
  const ties = links.flatMap(({ object }): Tie[] => {
    const url = object?.url ?? "";
    if (!URL.canParse(url)) {
      return [];
    }
    const { host, password, pathname, protocol, username } = new URL(url);
    const merge = MERGE.exec(pathname)?.groups;
    const { key, scope } = merge ?? PULL.exec(pathname)?.groups ?? {};
    if (
      key === undefined ||
      scope === undefined ||
      !["http:", "https:"].includes(protocol) ||
      // The true host stands behind them, where nobody looks.
      username + password !== ""
    ) {
      return [];
    }
    const label = `${merge === undefined ? "#" : "!"}${key}`;
    const title = titleLine(object?.title ?? "") || `${scope}${label}`;
    return [
      {
        item: {
          id: `pull_request:${host}/${scope}#${key}`.toLowerCase(),
          label,
          // Anybody who may change the issue can link to a host of their own: it is said where that is.
          title: KNOWN.has(host) ? title : `${title} (${host})`,
          url,
        },
        relation: "relates",
      },
    ];
  });
  return once(ties);
};
