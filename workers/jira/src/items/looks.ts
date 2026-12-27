// What changed on the sites somebody observes: one question for a site, whatever is observed there. The
// projects are read whole, since the account's own event (events.ts) misses what others do in them; what
// concerns the account is read for an observer that names no project. Where a look goes on from is in
// memory: after a restart it begins with now.
import { Clock, Effect } from "effect";
import {
  changedOn,
  givenSince,
  holdOf,
  refreshAfter,
  willPass,
} from "item-pages";
import { asksLists } from "item-pages/change";
import type { ChangeArgs } from "item-pages/change";

import { changedSince } from "../changed-issues.ts";
import type { Look, Place } from "../changed-issues.ts";
import type { Source } from "./accounts.ts";
import { idOf, scopeOf } from "./address.ts";
import { CONCERNS_ME, inProjects } from "./jql.ts";
import { givenLists, REFRESH } from "./list-ask.ts";
import { isNotValid, validOf } from "./not-valid.ts";
import { asPage } from "./problems.ts";

/** How often a look goes on at once where a site has more. */
const PAGES = 4;
/** Until the next try where a site gave no answer. */
const AGAIN = 60_000;
/** Atlassian counts requests by the second too. */
const BETWEEN = "250 millis";

/** What is observed on one site. */
export interface Watched {
  readonly host: string;
  readonly key: string;
  /** Somebody observes what concerns the accounts. */
  readonly isMine: boolean;
  readonly scopes: readonly string[];
  readonly there: readonly Source[];
}

const PROJECT = /^[a-z][a-z0-9_]*$/iu;

/** What there is to look at, by site: pull requests are none of Jira's. */
export const watchedBy = (
  sources: readonly Source[],
  observers: readonly ChangeArgs[]
): readonly Watched[] => {
  const ofIssues = observers.filter(
    (one) =>
      asksLists(one) && (one.kinds === undefined || one.kinds.includes("issue"))
  );
  const isMine = ofIssues.some(({ places }) => places === undefined);
  const places = ofIssues.flatMap((one) => one.places ?? []);
  return [...Map.groupBy(sources, ({ host }) => host)].flatMap(
    ([host, there]) => {
      const scopes = [
        ...new Set(
          places.flatMap((place) =>
            place.host.toLowerCase() === host && PROJECT.test(place.scope)
              ? [place.scope.toUpperCase()]
              : []
          )
        ),
      ].toSorted();
      return isMine || scopes.length > 0
        ? [{ host, isMine, key: host, scopes, there }]
        : [];
    }
  );
};

/** Where a first look begins: with the list a page was just given, else with now. */
const beginAt = (who: Source) =>
  Effect.gen(function* findStart() {
    const since = yield* givenSince(yield* givenLists, who);
    return since === undefined ? undefined : { from: since, seen: {}, since };
  });

/**
 * One account's question to its site, as far as it was read before. The keys of what changed go to `keys`
 * part by part, as the place moves past them: a part that fails takes nothing along that was found.
 */
const lookAs = (
  who: Source,
  only: string,
  looked: Map<string, Place>,
  keys: Set<string>
) =>
  Effect.gen(function* lookOnce() {
    for (let turn = 0; turn < PAGES; turn += 1) {
      if (turn > 0) {
        yield* Effect.sleep(BETWEEN);
      }
      const from = looked.get(who.source) ?? (yield* beginAt(who));
      const look: Look = yield* changedSince(who, from, only);
      const { changed, place } = look;
      looked.set(who.source, place);
      for (const { key } of changed) {
        if (key !== undefined) {
          keys.add(key);
        }
      }
      if (place.behind !== true) {
        break;
      }
    }
  });

/** What changed on one site since the last look. Nobody else there is asked after `ends`. */
export const lookAt = (
  { host, isMine, scopes, there }: Watched,
  looked: Map<string, Place>,
  ends: number
) =>
  Effect.gen(function* lookOn() {
    const keys = new Set<string>();
    const answered = new Set<string>();
    const failed = new Set<string>();
    // The next account is asked only for the projects the ones before it are not shown.
    let left = scopes;
    for (const who of there) {
      if ((yield* Clock.currentTimeMillis) >= ends) {
        break;
      }
      const parts = (projects: readonly string[]) =>
        [
          ...(projects.length === 0 ? [] : [inProjects(projects)]),
          ...(isMine ? [CONCERNS_ME] : []),
        ].join(" OR ");
      if (parts(left) === "") {
        // Nothing is left for this one. Asked again some day it begins with then: what is told until then is
        // told by the others.
        looked.delete(who.source);
        continue;
      }
      if ((yield* holdOf(who.source, true)) !== undefined) {
        failed.add(who.source);
        continue;
      }
      const asked = left;
      const missing = yield* lookAs(who, parts(asked), looked, keys).pipe(
        Effect.map((): readonly string[] => []),
        Effect.catchIf(isNotValid, () =>
          Effect.gen(function* withoutUnknown() {
            const valid = yield* validOf(
              who,
              asked.map((scope) => inProjects([scope]))
            );
            const shown = asked.filter((_, index) => valid[index] === true);
            const unseen = asked.filter((_, index) => valid[index] !== true);
            const only = parts(shown);
            if (only !== "" && unseen.length > 0) {
              yield* lookAs(who, only, looked, keys);
            }
            return unseen;
          })
        ),
        asPage(who, { what: `the issues on ${host}` }),
        Effect.result
      );
      if (missing._tag === "Success") {
        answered.add(who.source);
        left = missing.success;
      } else if (willPass(missing.failure)) {
        failed.add(who.source);
      }
    }
    if (keys.size > 0) {
      yield* changedOn(host);
    }
    const all = [...keys];
    return {
      answered,
      failed,
      items: all.map((key) => idOf({ host, key })),
      scopes: [...new Set(all.map(scopeOf))],
      wait: yield* refreshAfter(
        there,
        answered.size > 0 ? REFRESH : AGAIN,
        true
      ),
    };
  });
