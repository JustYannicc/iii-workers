// What changed on GitLab in the lists somebody observes, one look after another. A project's own lists,
// since those of the account (events.ts) miss what others do there; the account's only for an observer
// that names no project. Where a look goes on from is in memory: after a restart it begins with now.
import { Effect, Schema } from "effect";

import { changedSince } from "../changed-since.ts";
import type { ChangedList, Place } from "../changed-since.ts";
import type { ChangeArgs } from "../contracts/items-change.ts";
import type { Kind } from "../contracts/items-format.ts";
import { below, fixedAt, projectAt } from "../requests.ts";
import { BETWEEN_REQUESTS, ifReadable } from "../service-time.ts";
import { API } from "../service.ts";
import { signedInOn } from "./accounts.ts";
import type { Account } from "./accounts.ts";
import { idOf } from "./address.ts";
import { changedOn, holdOf } from "./desk.ts";
import { asPage } from "./problems.ts";

/** Lists looked at in one round: 20 projects with both kinds. */
const MOST = 40;
const PER_PAGE = 50;
/** How often a look goes on at once where a list has more. */
const PAGES = 4;

const Item = Schema.Struct({
  iid: Schema.Int,
  references: ifReadable(Schema.Struct({ full: Schema.String })),
});

/** The lists of one question, and whose eyes they are read with. */
export interface Watched {
  readonly host: string;
  readonly key: string;
  readonly kind: Kind;
  readonly lists: (who: Account) => readonly ChangedList[];
  /** Missing for what concerns the account. */
  readonly scope: string | undefined;
  /** The accounts that may see it, the first one first. */
  readonly there: readonly Account[];
}

const KINDS = ["pull_request", "issue"] as const;
const LISTS = { issue: "issues", pull_request: "merge_requests" } as const;

const ofProject = (
  all: readonly Account[],
  kind: Kind,
  place: { readonly host: string; readonly scope: string }
): Watched => {
  const host = place.host.toLowerCase();
  const scope = place.scope.toLowerCase();
  const at = below(projectAt(place.scope), `/${LISTS[kind]}`);
  return {
    host,
    key: `${kind}:${host}/${scope}`,
    kind,
    lists: () => [{ ...at, name: "all", query: { scope: "all" } }],
    scope: place.scope,
    there: signedInOn(all, host),
  };
};

const ofAccount = (kind: Kind, who: Account): Watched => {
  const at = fixedAt(`${API}/${LISTS[kind]}`);
  const own = [
    { ...at, name: "author", query: { scope: "created_by_me" } },
    { ...at, name: "assignee", query: { scope: "assigned_to_me" } },
  ];
  return {
    host: who.host,
    key: `${kind}:${who.source}`,
    kind,
    lists: ({ me }) =>
      kind === "issue"
        ? own
        : [
            ...own,
            {
              ...at,
              name: "reviewer",
              query: { reviewer_username: me, scope: "all" },
            },
          ],
    scope: undefined,
    there: [who],
  };
};

/** As few lists as cover what is observed, each once. */
const watchedBy = (
  all: readonly Account[],
  observers: readonly ChangeArgs[]
): readonly Watched[] => {
  const lists = observers.flatMap(({ kinds = KINDS, places }) =>
    kinds.flatMap((kind) =>
      places === undefined
        ? all.flatMap((who) =>
            who.failure === undefined ? [ofAccount(kind, who)] : []
          )
        : places.map((place) => ofProject(all, kind, place))
    )
  );
  return [...new Map(lists.map((one) => [one.key, one])).values()];
};

/**
 * The lists of one round by the GitLab they are on, those first that were not looked at for longest: with
 * more than fit, each has its turn. `left` is how many wait for the next round.
 */
export const roundOf = (
  all: readonly Account[],
  observers: readonly ChangeArgs[],
  turns: ReadonlyMap<string, number>
) => {
  const lists = watchedBy(all, observers).toSorted(
    (a, b) => (turns.get(a.key) ?? 0) - (turns.get(b.key) ?? 0)
  );
  return {
    hosts: Map.groupBy(lists.slice(0, MOST), ({ host }) => host),
    left: Math.max(0, lists.length - MOST),
  };
};

/** The project of an item of the account's lists: `group/shop!12`, or `#12`. */
const scopeIn = (full: string | undefined) => full?.replace(/[!#]\d+$/u, "");

/** What an account that lost a project is told: another one may still see it. */
const SHUT_OUT = new Set(["forbidden", "not_found"]);

/**
 * What changed in one of them since the last look. Nothing where GitLab can't be asked now. An account that
 * got no answer in time joins the `silent` ones, which are asked no more in this round.
 */
export const lookAt = (
  { host, key, kind, lists, scope, there }: Watched,
  places: Map<string, Place>,
  silent: Set<string>
) =>
  Effect.gen(function* lookOnce() {
    const items = new Set<string>();
    const scopes = new Set<string>();
    for (const who of there) {
      const at = `${key} ${who.source}`;
      let isSeen = false;
      for (let turn = 0; turn < PAGES; turn += 1) {
        const hold = yield* holdOf(who.source, true);
        if (hold !== undefined || silent.has(who.source)) {
          break;
        }
        yield* Effect.sleep(BETWEEN_REQUESTS);
        const look = yield* changedSince(
          {
            account: who.account,
            item: Item,
            lists: lists(who),
            perPage: PER_PAGE,
          },
          places.get(at)
        ).pipe(
          asPage(who, { place: scope, what: scope ?? `the lists of ${host}` }),
          Effect.result
        );
        if (look._tag === "Failure") {
          const { code } = look.failure;
          if (code === "timeout") {
            silent.add(who.source);
          }
          if (SHUT_OUT.has(code)) {
            places.delete(at);
          }
          break;
        }
        isSeen = true;
        places.set(at, look.success.place);
        for (const { item } of look.success.changed) {
          const of = scope ?? scopeIn(item.references?.full);
          if (of !== undefined) {
            scopes.add(of);
            items.add(idOf({ host, iid: item.iid, kind, scope: of }));
          }
        }
        if (!look.success.more) {
          break;
        }
      }
      // The next account only for a project this one did not get to see.
      if (isSeen) {
        break;
      }
    }
    if (items.size > 0) {
      yield* changedOn(host);
    }
    return { items: [...items], scopes: [...scopes] };
  });
