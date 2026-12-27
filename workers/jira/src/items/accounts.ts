// The sources of a page: each Jira site once for every connected account that reaches it. What one of
// them sees is never asked of another site.
import { createHash } from "node:crypto";

import { SiteLookup } from "atlassian";
import { isServiceAccount, listAccounts } from "connect/contracts";
import type { Account } from "connect/contracts";
import { given } from "connect/service";
import { Clock, Effect } from "effect";
import { call } from "iii-effect";
import {
  ANSWERS_WITHIN,
  invalid,
  keepOnly,
  keeping,
  problemOf,
  waitsForSignIn,
} from "item-pages";
import type { Who } from "item-pages";
import { ItemsFailed } from "item-pages/format";
import type { Problem } from "item-pages/format";

import { service } from "../service.ts";
import { preferredSite, siteOf } from "../site.ts";
import type { Address } from "./address.ts";
import { asPage } from "./problems.ts";

/** One site as one account sees it. */
export interface Source extends Who {
  readonly cloudId: string;
}

/**
 * What a page calls it: the same after a restart, and another one when somebody else signs in under the
 * same name, so that nobody is given what the one before had read.
 */
const sourceOf = (...parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

/**
 * The same account asking for people: Jira counts that apart, and for everybody on the site together, so a
 * limit there must not stop the lists.
 */
export const forPeople = (who: Source): Source => ({
  ...who,
  source: `${who.source} people`,
});

/** A site is found again soon: whoever was given access to one more sees it a minute later. */
const SITES_AGE = 60_000;
const SITES_WITHIN = 10_000;

const sites = keeping<readonly Source[]>();

/** The account itself, as it is asked for its sites. */
const whoIs = ({ account, identity }: typeof Account.Type): Who => ({
  account,
  host: "",
  me: identity.id,
  source: sourceOf(identity.id, account),
});

/** The sites an account reaches; while Atlassian does not say, those it said last. */
const sitesOf = (who: Who) =>
  sites(
    who,
    "sites",
    { age: SITES_AGE },
    Effect.gen(function* listSites() {
      const lookup = yield* SiteLookup;
      const listed = yield* lookup.list(who.account, yield* preferredSite);
      if (listed.length === 0) {
        return yield* new ItemsFailed({
          account: who.account,
          code: "unsupported",
          said: `No Jira site of the account ${who.account} is known. One linked by API token needs default_site in this worker's settings.`,
          source: who.source,
        });
      }
      return listed.map(({ id, url }): Source => ({
        ...who,
        cloudId: id,
        host: new URL(url).host.toLowerCase(),
        source: sourceOf(id, who.me, who.account),
      }));
    }).pipe(
      asPage(who, {
        what: `the Jira sites of ${who.account}`,
        within: SITES_WITHIN,
      })
    )
  ).pipe(Effect.map(({ value }) => value));

export interface Known {
  /** What could not be asked, by account. */
  readonly problems: readonly Problem[];
  readonly sources: readonly Source[];
}

/** What one account brings: its sites, or why they are not known. One that waits is asked nothing. */
const broughtBy = (one: typeof Account.Type) =>
  Effect.gen(function* findSites() {
    const who = whoIs(one);
    if (one.status !== "connected") {
      const waits: Problem = {
        ...given({ sign_in_url: one.sign_in_url }),
        account: who.account,
        code: "not_signed_in",
        message: waitsForSignIn("Jira", who.account),
      };
      return { problems: [waits], sources: [] } satisfies Known;
    }
    const found = yield* Effect.result(sitesOf(who));
    return (
      found._tag === "Failure"
        ? { problems: [problemOf(found.failure)], sources: [] }
        : { problems: [], sources: found.success }
    ) satisfies Known;
  });

/** Every site of every account, the default account first. An account that waits is a problem. */
export const known = Effect.gen(function* findSources() {
  const { accounts } = yield* call(listAccounts, {
    service: service.service.suite?.id ?? service.id,
  }).pipe(
    Effect.mapError(
      () =>
        new ItemsFailed({
          code: "unavailable",
          said: "The connected accounts could not be read just now.",
        })
    )
  );
  const on = accounts
    .filter(isServiceAccount)
    .filter((each) => each.services.includes(service.id))
    .toSorted((a, b) => Number(b.default) - Number(a.default));
  const each: readonly Known[] = yield* Effect.forEach(on, broughtBy, {
    concurrency: "unbounded",
  });
  const sources = each.flatMap((one) => one.sources);
  yield* keepOnly(
    new Set([
      ...on
        .filter(({ status }) => status === "connected")
        .map((one) => whoIs(one).source),
      ...sources.flatMap((who) => [who.source, forPeople(who).source]),
    ])
  );
  return {
    problems: each.flatMap((one) => one.problems),
    sources,
  } satisfies Known;
});

/** Requests to a source's site, as its account. */
export const at = ({ account, host }: Source) =>
  siteOf({ account, site: host });

/** The accounts that reach the site of an issue, or why there is none. */
export const reaching = ({ host }: Address, account?: string) =>
  Effect.gen(function* findThere() {
    const { problems, sources } = yield* known;
    const there = sources.filter(
      (each) =>
        each.host === host &&
        (account === undefined || each.account === account)
    );
    // One that waits for a person may be the one that reaches it.
    const waiting = problems.find(
      (one) => account === undefined || one.account === account
    );
    if (there.length > 0) {
      return there;
    }
    return yield* waiting === undefined
      ? new ItemsFailed({
          code: "not_signed_in",
          said: `No connected Jira account${account === undefined ? "" : ` ${account}`} reaches ${host}.`,
        })
      : new ItemsFailed({ ...waiting, said: waiting.message });
  });

/**
 * The first answer of the accounts that can see it: the next one is asked for what one does not see, and
 * nobody once the time for all of it is over.
 */
export const asked = <A, R>(
  address: Address,
  account: string | undefined,
  read: (who: Source, ends: number) => Effect.Effect<A, ItemsFailed, R>
) =>
  Effect.gen(function* inTurn() {
    const ends = (yield* Clock.currentTimeMillis) + ANSWERS_WITHIN;
    const there = yield* reaching(address, account);
    let failure = invalid("Nobody could be asked.");
    for (const who of there) {
      const answer = yield* Effect.result(read(who, ends));
      if (answer._tag === "Success") {
        return answer.success;
      }
      ({ failure } = answer);
      if (failure.code !== "not_found" && failure.code !== "forbidden") {
        break;
      }
    }
    return yield* failure;
  });

/** Which sources are asked; the failure for one that is not there. */
export const chosenFrom = (
  { problems, sources }: Known,
  ids: readonly string[] | undefined
) => {
  const other = ids?.find((id) => !sources.some(({ source }) => source === id));
  // While an account can't say which sites it reaches, one of its own is no mistake.
  return other !== undefined && problems.length === 0
    ? Effect.fail(
        invalid(`There is no source ${other}: jira::items::sources names them.`)
      )
    : Effect.succeed(
        ids === undefined
          ? sources
          : sources.filter(({ source }) => ids.includes(source))
      );
};
