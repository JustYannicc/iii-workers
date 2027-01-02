// One item whole. The item, its conversation, what it is tied to and how it would merge are read side by
// side, and only the item itself has to come: any other part that fails is named in `unread`. The
// conversation is kept by itself, so that an earlier part of it is one question and not all of them.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import type { Result } from "effect";
import { implement } from "iii-effect";
import { keeping, offered, problemOf, refreshAfter, stamp } from "item-pages";
import type { Asked, Got } from "item-pages";
import type { Item, ItemsFailed, Person } from "item-pages/format";

import { readItem } from "../contracts/items-read.ts";
import type { Check } from "../contracts/items-read.ts";
import { draftsAt } from "../item-places.ts";
import { nodesOf } from "../linked.ts";
import { get } from "../requests.ts";
import { note } from "../service.ts";
import { settings } from "../settings.ts";
import type { Account } from "./accounts.ts";
import { throughClick } from "./actions.ts";
import { idOf } from "./address.ts";
import type { Address } from "./address.ts";
import { asked } from "./asked.ts";
import { canIssue, canMr, roomOf } from "./can.ts";
import { freeIssue, freeMr, NOT_FREE } from "./free.ts";
import type { FreeIssue } from "./free.ts";
import { ownId } from "./graph.ts";
import { issueDetail, mrDetail } from "./item-query.ts";
import type { Job, MrDetail } from "./item-query.ts";
import { mergingOf } from "./merging.ts";
import { showing } from "./open.ts";
import { placeAt } from "./place.ts";
import { asPage, tooLate } from "./problems.ts";
import { isOfHead, issueRow, mrRow, personOf } from "./rows.ts";
import { talkOf } from "./talk-query.ts";
import type { Said } from "./talk-query.ts";
import { isLongUnsaid, markdown, talkIn } from "./talk.ts";
import type { Room } from "./talk.ts";
import { tiesOf } from "./ties.ts";

type Whole = Omit<
  typeof readItem.output.Type,
  "earlier" | "late" | "read_at" | "refresh_after_ms" | "talk"
>;

/** How old an open item may be, and one whose checks run. */
const AGE = 25_000;
const REFRESH = 60_000;
const RUNNING = 30_000;
const DONE = 15 * 60_000;

/** How old it may be for its threads on the code (files.ts), and for an earlier part of its conversation. */
const ROOM_AGE = 300_000;

/** With what its threads on the code need (files.ts). */
const items = keeping<{ readonly room: Room; readonly whole: Whole }>();

const talks = keeping<Said>();

/** How long what comes beside the item may take: two of them one after another, and the item is there. */
const PART_WITHIN = "8 seconds";

/** What is known in time, or else this. */
const inTime = <A>(otherwise: A) =>
  Effect.timeoutOrElse({
    duration: PART_WITHIN,
    orElse: () => Effect.succeed(otherwise),
  });

/** A part that is worth going on without. */
const part = <A, E, R>(name: string, read: Effect.Effect<A, E, R>) =>
  read.pipe(
    Effect.timeout(PART_WITHIN),
    Effect.match({
      onFailure: () => ({ unread: [name], value: undefined }),
      onSuccess: (value) => ({ unread: [], value }),
    })
  );

const STATES: ReadonlyMap<string, Check["state"]> = new Map([
  ["CANCELED", "failed"],
  ["CANCELING", "failed"],
  ["FAILED", "failed"],
  ["MANUAL", "waiting"],
  ["SKIPPED", "skipped"],
  ["SUCCESS", "passed"],
]);
const checkOf =
  ({ host }: Item) =>
  ({ allowFailure, id, name, stage, status, webPath }: Job): Check => ({
    ...given({
      group: stage?.name ?? undefined,
      optional: allowFailure === true ? true : undefined,
      url:
        webPath === undefined || webPath === null
          ? undefined
          : `https://${host}${webPath}`,
    }),
    id: ownId(id),
    name,
    name_of_state: status.toLowerCase(),
    state: STATES.get(status) ?? "running",
  });

const REVIEWS = new Map([
  ["APPROVED", "approved"],
  ["REQUESTED_CHANGES", "changes_requested"],
  ["REVIEWED", "none"],
] as const);
const reviewersOf = (mr: MrDetail) =>
  nodesOf(mr.reviewers).map(({ mergeRequestInteraction, ...who }) => ({
    state:
      [...REVIEWS].find(
        ([word]) => word === mergeRequestInteraction?.reviewState
      )?.[1] ?? ("waiting" as const),
    who: personOf(who),
  }));

const people = (list: MrDetail["approvedBy"]): Person[] =>
  nodesOf(list).flatMap((one) => (one ? [personOf(one)] : []));
/** Each rule with who approved by it; without rules, as on a free GitLab, all of them in one. */
const approvalsOf = (mr: MrDetail) => {
  const rules = mr.approvalState?.rules ?? [];
  return rules.length === 0
    ? [
        {
          ...given({ needed: mr.approvalsRequired ?? undefined }),
          by: people(mr.approvedBy),
        },
      ]
    : rules.map(({ approvalsRequired, approvedBy, name }) => ({
        ...given({
          name: name ?? undefined,
          needed: approvalsRequired ?? undefined,
        }),
        by: people(approvedBy),
      }));
};

/** The row, with what is too much for a list. */
const itemOf = (who: Account, mr: MrDetail): Item => {
  const row = mrRow(who, mr);
  const { branch } = row;
  const { additions = 0, deletions = 0, fileCount } = mr.diffStatsSummary ?? {};
  return {
    ...row,
    ...given({
      branch: branch && {
        ...branch,
        ...given({ base_sha: mr.diffRefs?.baseSha ?? undefined }),
      },
      size:
        fileCount === undefined
          ? undefined
          : { additions, deletions, files: fileCount },
    }),
  };
};

interface Milestoned {
  readonly milestone?:
    | { readonly id: string; readonly title: string }
    | null
    | undefined;
}
/** By its title, which is what the functions take. */
const milestoneOf = ({ milestone }: Milestoned) =>
  milestone ? { id: milestone.title, title: milestone.title } : undefined;
/** Where the part of the conversation before this one begins. */
const earlierOf = ({ page }: Said) =>
  page.hasPreviousPage === true ? (page.startCursor ?? undefined) : undefined;

/** The project's part. Without it nothing is offered, and the page says why. */
const placeOf = (who: Account, scope: string) =>
  placeAt(who, scope).pipe(
    Effect.timeoutOrElse({
      duration: PART_WITHIN,
      orElse: () => Effect.fail(tooLate(who, scope)),
    }),
    Effect.match({
      onFailure: (failure) => ({
        place: undefined,
        problems: [problemOf(failure)],
      }),
      onSuccess: (place) => ({ place, problems: [] }),
    })
  );

const wholeMr = (who: Account, address: Address) =>
  Effect.gen(function* readMr() {
    const { iid, scope } = address;
    const [{ lost, mr }, { place, problems }, ties, unsent] = yield* Effect.all(
      [
        mrDetail(who, address),
        placeOf(who, scope),
        part("ties", tiesOf(who, address)),
        part(
          "own_unsent_review",
          get(
            who.account,
            draftsAt(scope, iid),
            Schema.Array(Schema.Struct({ id: Schema.Int })),
            { per_page: 1 }
          )
        ),
      ],
      { concurrency: "unbounded" }
    );
    const item = itemOf(who, mr);
    const isMergeable =
      mr.state === "opened" &&
      place?.isArchived === false &&
      mr.userPermissions?.canMerge !== false;
    const isReady = item.merge?.state === "ready";
    const [merging, free] = yield* Effect.all(
      [
        isMergeable
          ? part("merge", mergingOf(who, address, mr, place.own, isReady))
          : Effect.succeed({ unread: [], value: undefined }),
        freeMr(place?.own, iid, mr).pipe(inTime(NOT_FREE)),
      ],
      { concurrency: 2 }
    );
    const isTextRead = !lost.includes("description");
    const room = roomOf(who, item, mr, place, free, isTextRead);
    const { named } = mr;
    const jobs = isOfHead(named, mr) ? nodesOf(named?.jobs) : [];
    const isCut = jobs.length > 0 && (named?.jobs?.count ?? 0) > jobs.length;
    const whole: Whole = {
      ...given({
        checks: jobs.length > 0 ? jobs.map(checkOf(item)) : undefined,
        milestone: milestoneOf(mr),
        ties: ties.value,
      }),
      approvals: approvalsOf(mr),
      body: markdown(mr.description ?? "", room.links),
      can: canMr(who, mr, room, free, place, merging.value),
      item,
      problems,
      reviewers: reviewersOf(mr),
      unread: [
        ...new Set([
          ...lost,
          ...(isCut ? ["checks"] : []),
          ...ties.unread,
          ...merging.unread,
          // Whether there are some is not worth a word when it could not be read.
          ...((unsent.value ?? []).length > 0 ? ["own_unsent_review"] : []),
        ]),
      ],
    };
    return { room, whole };
  });

const wholeIssue = (who: Account, address: Address) =>
  Effect.gen(function* readIssue() {
    const [{ issue, lost }, { place, problems }, ties] = yield* Effect.all(
      [
        issueDetail(who, address),
        placeOf(who, address.scope),
        part("ties", tiesOf(who, address)),
      ],
      { concurrency: "unbounded" }
    );
    const item = issueRow(who, issue, address.scope);
    const free = yield* freeIssue(place?.own, address.iid, issue).pipe(
      inTime<FreeIssue>(NOT_FREE)
    );
    const isTextRead = !lost.includes("description");
    const room = roomOf(who, item, issue, place, free, isTextRead);
    const whole: Whole = {
      ...given({ milestone: milestoneOf(issue), ties: ties.value }),
      body: markdown(issue.description ?? "", room.links),
      can: canIssue(issue, room, place),
      item,
      problems,
      unread: [...lost, ...ties.unread],
    };
    return { room, whole };
  });

const isDone = ({ item }: Whole) =>
  item.state.category === "merged" || item.state.category === "closed";
const waitOf = (whole: Whole) => {
  if (isDone(whole)) {
    return DONE;
  }
  const { checks, merge } = whole.item;
  return (checks?.running ?? 0) > 0 || merge?.state === "unknown"
    ? RUNNING
    : REFRESH;
};

const addressed = ({ iid, kind, scope }: Address) =>
  `${scope}${kind === "issue" ? "#" : "!"}${iid}`;

const itemOnce = (
  who: Account,
  address: Address,
  asks: Pick<Asked, "age" | "fresh" | "isList">
) =>
  items(
    who,
    idOf(address),
    asks,
    (address.kind === "issue" ? wholeIssue : wholeMr)(who, address).pipe(
      asPage(who, { place: address.scope, what: addressed(address) })
    )
  );

const talkOnce = (
  who: Account,
  address: Address,
  before: string | undefined,
  asks: Pick<Asked, "fresh" | "isList">
) =>
  talks(
    who,
    JSON.stringify([idOf(address), before]),
    { age: AGE, ...asks },
    talkOf(who, address, { before }).pipe(
      asPage(who, {
        place: address.scope,
        what: `the conversation of ${addressed(address)}`,
      })
    )
  );

/**
 * What the threads of a merge request are shown with: from what a page has read of it lately. An answer
 * or a change since makes that old, and a call checks what it names once more.
 */
export const roomFor = (who: Account, address: Address) =>
  itemOnce(who, address, { age: ROOM_AGE, fresh: undefined }).pipe(
    Effect.map(({ value }) => value.room)
  );

/** The conversation as the page gets it, or that it is missing. */
const talkPart = (
  { kind }: Address,
  room: Room,
  said: Result.Result<Got<Said>, ItemsFailed>
) => {
  if (said._tag === "Failure") {
    return { late: undefined, talk: [], unread: ["comments"] };
  }
  const { late, value } = said.success;
  return {
    ...given({ earlier: earlierOf(value) }),
    late,
    talk: talkIn(kind, value.nodes, room),
    unread: [
      ...(value.isPartial ? ["comments"] : []),
      ...(isLongUnsaid(value.nodes) ? ["threads"] : []),
    ],
  };
};

export const readItemLive = implement(
  readItem,
  ({ account, before, fresh, id }) => {
    // One more look at what is open already stops before the limit is used up, as a list does.
    const read = (isList: boolean) =>
      asked(id, account, (who, address) =>
        Effect.gen(function* readWhole() {
          const [{ at, late: itemLate, value }, said] = yield* Effect.all(
            [
              itemOnce(who, address, {
                // Whoever goes back in the conversation has the item in front of them.
                age: before === undefined ? AGE : ROOM_AGE,
                fresh,
                isList,
              }),
              Effect.result(talkOnce(who, address, before, { fresh, isList })),
            ],
            { concurrency: 2 }
          );
          const { room, whole } = value;
          const {
            late: talkLate,
            unread,
            ...talk
          } = talkPart(address, room, said);
          const late = itemLate ?? talkLate;
          const missing = [...whole.unread, ...unread];
          yield* note({
            kind: address.kind,
            late: late !== undefined,
            talk: talk.talk.length,
            unread: missing.join(","),
          });
          // An older answer is asked for again once the service may answer, whatever it is about.
          const wait = late === undefined ? waitOf(whole) : REFRESH;
          const answer = {
            ...whole,
            ...talk,
            ...given({ late }),
            read_at: stamp(at),
            refresh_after_ms: yield* refreshAfter([who], wait, isList),
            unread: missing,
          };
          const { console_changes: isOn } = yield* settings.get;
          return isOn ? offered(answer, throughClick(value.room)) : answer;
        })
      );
    // An earlier part of the conversation is not what a page has open.
    return before === undefined
      ? showing({ ...given({ account, fresh }), id }, read)
      : read(false);
  }
);
