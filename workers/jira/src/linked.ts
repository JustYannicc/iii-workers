// How linked tickets stand, one request for each site. The ticket's host picks the site, and the
// account that reaches it: a site no account reaches is never asked, since Atlassian's refusal
// would count against the account.
import { SiteLookup } from "atlassian";
import {
  isServiceAccount,
  listAccounts,
  ServiceUnavailable,
} from "connect/contracts";
import { Effect, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { inOrder, readInTurn, titleLine } from "linked-items";
import type { Group, Why } from "linked-items";

import { readLinkedItems } from "./contracts/linked.ts";
import type { LinkedAnswer, LinkedItem } from "./contracts/linked.ts";
import { service } from "./service.ts";
import { API, preferredSite, siteOf } from "./site.ts";

const Named = Schema.Struct({ name: Schema.String });
const Answer = Schema.Struct({
  issues: Schema.Array(
    Schema.Struct({
      fields: Schema.Struct({
        resolution: Schema.optionalKey(Schema.NullOr(Named)),
        status: Schema.Struct({
          ...Named.fields,
          statusCategory: Schema.optionalKey(
            Schema.Struct({ key: Schema.String })
          ),
        }),
        summary: Schema.NullOr(Schema.String),
      }),
      key: Schema.String,
    })
  ),
});
type Issue = (typeof Answer.Type)["issues"][number];

/** Jira's own resolutions for a ticket whose work was not done, in the words GitHub has. */
const droppedAs = (resolution: string) => {
  if (/^duplicate$/iu.test(resolution)) {
    return "Duplicate";
  }
  return /^(?:won['’]?t (?:do|fix)|cannot reproduce|declined|known error)$/iu.test(
    resolution
  )
    ? "Not planned"
    : undefined;
};

const standingOf = ({
  fields,
}: Issue): Pick<LinkedAnswer, "state" | "title"> => {
  const { name, statusCategory } = fields.status;
  const title = titleLine(fields.summary ?? "");
  if (statusCategory?.key !== "done") {
    return { state: { category: "open", name }, title };
  }
  const dropped = droppedAs(fields.resolution?.name ?? "");
  return { state: { category: "closed", name: dropped ?? name }, title };
};

const hostOf = (url: string) => new URL(url).host.toLowerCase();

/** The accounts with Jira on, the default first; one that waits for a person only alone. */
const accounts = call(listAccounts, {
  service: service.service.suite?.id ?? service.id,
}).pipe(
  Effect.mapError(
    ({ message }) =>
      new ServiceUnavailable({
        reason: `connect did not answer: ${message}`,
        service: service.id,
      })
  ),
  Effect.map((listed) => {
    const on = listed.accounts
      .filter(isServiceAccount)
      .filter((each) => each.services.includes(service.id))
      .toSorted((a, b) => Number(b.default) - Number(a.default));
    const works = on.filter((each) => each.status === "connected");
    const names = (works.length > 0 ? works : on.slice(0, 1)).map(
      ({ account }) => account
    );
    return () => names;
  })
);

/** Tells of the tickets of one site, as one account sees them; `false` when it doesn't reach it. */
const readAs = (
  account: string,
  { host, items }: Group<LinkedItem>,
  tell: (found: readonly LinkedAnswer[]) => void
) =>
  Effect.gen(function* readOne() {
    const lookup = yield* SiteLookup;
    const sites = yield* lookup.list(account, yield* preferredSite);
    if (!sites.some(({ url }) => hostOf(url) === host)) {
      return false;
    }
    const at = yield* siteOf({ account, site: host });
    const fetch = (keys: readonly string[]) =>
      at
        .send({
          body: {
            fields: ["summary", "status", "resolution"],
            issueIdsOrKeys: keys,
          },
          method: "POST",
          path: `${API}/issue/bulkfetch`,
          reads: true,
        })
        .pipe(
          service.as(Answer),
          Effect.map(({ issues }) => issues)
        );
    const known = (key: string, issue: Issue | undefined) => {
      if (issue !== undefined) {
        const own = items.filter((item) => item.key.toUpperCase() === key);
        tell(own.map(({ id }) => ({ id, ...standingOf(issue) })));
      }
    };
    const keys = [...new Set(items.map(({ key }) => key.toUpperCase()))];
    const issues = yield* fetch(keys);
    const found = new Map(issues.map((issue) => [issue.key, issue]));
    for (const [key, issue] of found) {
      known(key, issue);
    }
    // A ticket that was moved comes under the key it has now, without the one it was asked by.
    // Whatever comes for the missing keys alone was moved, and asked for one by one there is no
    // doubt which is which.
    const missing = keys.filter((key) => !found.has(key));
    const [only, ...others] = missing;
    if (only === undefined) {
      return true;
    }
    const moved = yield* fetch(missing);
    if (others.length === 0) {
      known(only, moved[0]);
    } else if (moved.length > 0) {
      // One that is refused leaves the others their turn.
      const [, refused] = yield* Effect.partition(
        missing,
        (key) =>
          fetch([key]).pipe(
            Effect.tap(([issue]) =>
              Effect.sync(() => {
                known(key, issue);
              })
            )
          ),
        { concurrency: 4 }
      );
      const [first] = refused;
      if (first !== undefined) {
        return yield* Effect.fail(first);
      }
    }
    return true;
  });

/** One that is signed out is not asked while another works, and a token names no sites. */
const OTHER_HOST: Why = {
  message:
    "No signed-in account is known to reach this site: connect one or sign in again. For an account with an API token, set `default_site` to this site.",
  reason: "other_host",
};

/** Why Jira can't be asked about an item. Of the item it says nothing: that is outside text. */
const whyNot = ({ key, kind }: LinkedItem): Why | undefined => {
  if (kind !== "issue") {
    return { message: "`kind` is issue.", reason: "invalid_kind" };
  }
  return /^[a-z][a-z0-9_]*-[1-9]\d*$/iu.test(key)
    ? undefined
    : { message: "`key` is the ticket's key, SHOP-7.", reason: "invalid_key" };
};

export const readLinkedItemsLive = implement(readLinkedItems, ({ items }) =>
  Effect.gen(function* readAll() {
    const hosts = new Map<string, LinkedItem[]>();
    const refused = new Map<string, Why>();
    for (const item of items) {
      const why = whyNot(item);
      if (why === undefined) {
        const host = item.host.toLowerCase();
        hosts.set(host, [...(hosts.get(host) ?? []), item]);
      } else {
        refused.set(item.id, why);
      }
    }
    const read = yield* readInTurn({
      accounts,
      ask: readAs,
      groups: [...hosts].map(([host, own]) => ({ host, items: own })),
      late: (waitedFor) =>
        new ServiceUnavailable({
          reason: `${waitedFor === "accounts" ? "connect" : "Jira"} did not answer in time`,
          service: service.id,
        }),
    });
    for (const id of read.unreached) {
      refused.set(id, OTHER_HOST);
    }
    const answer = inOrder(items, read, refused);
    const log = yield* EvlogLogger;
    log.set({
      jira: {
        asked: items.length,
        found: answer.items.length,
        refused: answer.refused.length,
        unread: answer.unread.length,
      },
    });
    return answer;
  })
);
