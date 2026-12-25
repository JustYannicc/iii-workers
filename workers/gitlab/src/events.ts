/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Merge requests and issues of the person's that changed, as the events
// `gitlab::on-merge-request-changed` and `gitlab::on-issue-changed`. GitLab's webhooks belong to one
// project or group, need a maintainer to add them and an address they can reach, so the worker asks
// instead, while something observes: GitLab's lists across projects, one request for each way a
// thing is the person's (opened, assigned, to review), since no `scope` takes two of them.
// changed-since.ts says how a list is read on; this file says what an event is.
//
// Not the to-do list: it holds what asks for the person, once, and nothing when a thing is merged
// or closed. Not the activity list (GET /events): its filter knows days, not times.
import { Effect, Option, Schema } from "effect";
import { changes, refusedPoll } from "iii-effect-adapters/changes";
import { forgetsRemoved } from "removed-accounts";

import { changedSince, Place } from "./changed-since.ts";
import type { Changed, Look } from "./changed-since.ts";
import {
  issueChanged,
  mergeRequestChanged,
  onAccountRemoved,
} from "./contracts/events.ts";
import type { IssueChanged, MergeRequestChanged } from "./contracts/events.ts";
import { pollFrom, shared } from "./event-poll.ts";
import type { Who } from "./event-poll.ts";
import { pipelinesKept } from "./pipeline-events.ts";
import { below, fixedAt, get, projectAt } from "./requests.ts";
import { BEFORE_ASKING, ifReadable, UtcTime } from "./service-time.ts";
import { API, service } from "./service.ts";

const MERGE_REQUESTS = 25;
// Fewer, since an issue can take a request of its own (recorded): two lists of these are what one
// look can raise, and are read well inside its two minutes when GitLab is slow.
const ISSUES = 12;
// Merge requests that take a request of their own in one look. More are `changed`: a look that ran
// out of its time would read the same ones again for ever.
const MOST_ASKED = 12;

// What both lists say of a thing. The rest is read where it can be, so an odd field costs only
// itself.
const Person = Schema.Struct({ id: Schema.Int });
const Item = Schema.Struct({
  author: ifReadable(Person),
  closed_at: ifReadable(UtcTime),
  closed_by: ifReadable(Person),
  confidential: ifReadable(Schema.Boolean),
  created_at: ifReadable(UtcTime),
  iid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  merge_user: ifReadable(Person),
  merged_at: ifReadable(UtcTime),
  project_id: Schema.Int,
});
type Item = typeof Item.Type;

/** Whether a person GitLab names is the account's own; nothing where it names nobody. */
const isUser = (person: typeof Person.Type | undefined, user: string) =>
  person === undefined ? undefined : String(person.id) === user;

/**
 * What happened to a thing, and whether the account did it, as far as its own fields say. A time
 * GitLab left out does not say no: a merge request is merged a moment before GitLab writes down when
 * (isUndated).
 */
const happened = (
  { before, item, state }: Changed<Item>,
  since: string,
  user: string
) => {
  // Seen in that state already: this is a change after it.
  const newly = (wanted: string, time = since) =>
    state === wanted &&
    (before === undefined ? time >= since : before !== state);
  if (newly("merged", item.merged_at)) {
    return { did: isUser(item.merge_user, user), kind: "merged" } as const;
  }
  if (newly("closed", item.closed_at)) {
    return { did: isUser(item.closed_by, user), kind: "closed" } as const;
  }
  return before === undefined && (item.created_at ?? "") >= since
    ? ({ did: isUser(item.author, user), kind: "created" } as const)
    : ({ did: undefined, kind: "changed" } as const);
};

const didIt = (did: boolean | undefined) =>
  did === undefined ? {} : { by_account: did };

/** What every event of a thing carries. */
const common = (
  what: string,
  account: string,
  { at, id, item }: Changed<Item>
) => ({
  account,
  at,
  event_id: `${account}/${what}-${id}/${at}`,
  iid: item.iid,
  project: String(item.project_id),
});

/** A look's events in place of what it read. */
const answering = <C>(
  { more, place, unreadable }: Look<Item>,
  found: readonly C[]
) => ({ changes: found, more, place, unreadable });

const StateEvent = Schema.Struct({
  created_at: UtcTime,
  state: Schema.String,
  user: ifReadable(Person),
});
const stateEventIn = Schema.decodeUnknownOption(StateEvent);
const TOO_MANY = 429;

/**
 * When and by whom a thing last came into `state` since the last look, from GitLab's own record of
 * its openings, closings and merges; undefined when it did not. An answer that cannot be had says
 * nothing either, so the thing is `changed`: one GitLab always fails on must not hold up the others.
 * Only GitLab's limit ends the look, since it holds for every request.
 */
const recorded = (
  account: string,
  what: "issues" | "merge_requests",
  item: Item,
  state: string,
  since: string
) =>
  Effect.sleep(BEFORE_ASKING).pipe(
    Effect.andThen(
      get(
        account,
        below(
          projectAt(String(item.project_id)),
          what === "issues"
            ? "/issues/{iid}/resource_state_events"
            : "/merge_requests/{iid}/resource_state_events",
          { iid: item.iid }
        ),
        Schema.Array(Schema.Unknown),
        { per_page: 100 }
      )
    ),
    Effect.map((events) =>
      events
        .flatMap((event) => Option.toArray(stateEventIn(event)))
        .findLast((event) => event.state === state && event.created_at >= since)
    ),
    Effect.catchIf(
      (refusal) =>
        refusal._tag !== "ServiceRefused" || refusal.status !== TOO_MANY,
      () =>
        Effect.logWarning(
          "GitLab did not say when one thing was last opened, closed or merged; it goes out as changed"
        ).pipe(Effect.as(undefined))
    ),
    Effect.mapError(refusedPoll)
  );

/** Whether GitLab says a merge request is merged or closed, and not when. */
const isUndated = (
  { before, item }: Changed<Item>,
  kind: MergeRequestChanged["kind"]
) =>
  before === undefined &&
  ((kind === "merged" && item.merged_at === undefined) ||
    (kind === "closed" && item.closed_at === undefined));

const lookAtMergeRequests = (
  { account, user }: Who,
  place: Place | undefined
) =>
  Effect.gen(function* readMergeRequests() {
    const look = yield* changedSince(
      {
        account,
        item: Item,
        lists: [
          { name: "author", query: { scope: "created_by_me" } },
          { name: "assignee", query: { scope: "assigned_to_me" } },
          // By id: an older GitLab does not know the scope reviews_for_me.
          { name: "reviewer", query: { reviewer_id: user, scope: "all" } },
        ].map((list) => ({ ...fixedAt(`${API}/merge_requests`), ...list })),
        perPage: MERGE_REQUESTS,
      },
      place
    ).pipe(Effect.mapError(refusedPoll));
    const since = place?.since ?? "";
    const found: MergeRequestChanged[] = [];
    let asked = 0;
    for (const change of look.changed) {
      let { did, kind } = happened(change, since, user);
      // Merged a moment ago, before GitLab wrote down when, or years ago, before it kept that.
      if (isUndated(change, kind)) {
        const record =
          asked < MOST_ASKED
            ? yield* recorded(
                account,
                "merge_requests",
                change.item,
                kind,
                since
              )
            : undefined;
        asked += 1;
        did = isUser(record?.user, user);
        kind = record === undefined ? "changed" : kind;
      }
      found.push({
        ...common("merge-request", account, change),
        ...didIt(did),
        kind,
      });
    }
    return answering(look, found);
  });

/** What happened to an issue, asking GitLab about one that may have been reopened. */
const happenedToIssue = (
  { account, user }: Who,
  change: Changed<Item>,
  since: string
) =>
  Effect.gen(function* tellReopened() {
    const { did, kind } = happened(change, since, user);
    const { before, item, state } = change;
    // Issues are not merged. One closed without a time was closed before GitLab kept it.
    if (
      kind === "merged" ||
      (kind === "closed" &&
        before === undefined &&
        item.closed_at === undefined)
    ) {
      return { did: undefined, kind: "changed" as const };
    }
    // One seen open in the last minutes was reported then, reopened or not.
    if (kind !== "changed" || state !== "opened" || before === "opened") {
      return { did, kind };
    }
    // The list does not tell a reopening from any other change, since GitLab forgets when an issue
    // it opens again was closed.
    const reopened = yield* recorded(
      account,
      "issues",
      item,
      "reopened",
      since
    );
    if (reopened === undefined && before !== "closed") {
      return { did, kind };
    }
    return {
      did: isUser(reopened?.user, user),
      kind: "reopened" as const,
    };
  });

const lookAtIssues = (who: Who, place: Place | undefined) =>
  Effect.gen(function* readIssues() {
    const { account } = who;
    const look = yield* changedSince(
      {
        account,
        item: Item,
        lists: [
          { name: "author", query: { scope: "created_by_me" } },
          { name: "assignee", query: { scope: "assigned_to_me" } },
        ].map((list) => ({ ...fixedAt(`${API}/issues`), ...list })),
        perPage: ISSUES,
      },
      place
    ).pipe(Effect.mapError(refusedPoll));
    const found: IssueChanged[] = [];
    for (const change of look.changed) {
      const { did, kind } = yield* happenedToIssue(
        who,
        change,
        place?.since ?? ""
      );
      const { confidential } = change.item;
      const event = {
        ...common("issue", account, change),
        ...didIt(did),
        kind,
      };
      found.push(
        confidential === undefined ? event : { ...event, confidential }
      );
    }
    return answering(look, found);
  });

export const mergeRequestEvents = changes({
  ...shared,
  event: mergeRequestChanged,
  poll: pollFrom(Place, lookAtMergeRequests),
});

export const issueEvents = changes({
  ...shared,
  event: issueChanged,
  poll: pollFrom(Place, lookAtIssues),
});

export { pipelineEvents } from "./pipeline-events.ts";

/** What is kept about an account goes when the person removes it on Connections. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [mergeRequestEvents.kept, issueEvents.kept, pipelinesKept],
  service: service.service,
});
