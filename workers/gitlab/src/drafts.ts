// Several comments sent as one, as GitLab's page sends a review: each is written as a draft only the
// account sees, then all are published. The account may have drafts of its own there from GitLab's page.
// Those are neither published nor deleted: only the drafts whose numbers GitLab gave this call are touched.
// https://docs.gitlab.com/api/draft_notes/
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";

import { LineNotPlaced, maybe, NotDone } from "./contracts.ts";
import { isGone, isOpenEnd, isSameText, sent } from "./ending.ts";
import type { Position } from "./posted.ts";
import {
  below,
  change,
  everyPage,
  fixedAt,
  get,
  mrAt,
  write,
} from "./requests.ts";
import type { Which } from "./requests.ts";
import { API } from "./service.ts";

const Draft = Schema.Struct({ id: Schema.Int, note: maybe(Schema.String) });
export interface Written {
  /** What a failure calls it: `comment 2 (src/a.ts, line 18)`. */
  readonly called: string;
  readonly note: string;
  readonly position?: Position;
}

const draftsOf = ({ iid, project }: Which) =>
  below(mrAt(project, iid), "/draft_notes");
const draftAt = (mr: Which, id: number) => below(draftsOf(mr), "/{id}", { id });

/** What became of drafts that were to be taken back. */
interface TakenBack {
  /** Not there any more, though this neither published nor deleted them. */
  readonly gone: readonly number[];
  /** Still there, as far as GitLab says. */
  readonly left: readonly number[];
}

/**
 * Deletes these drafts of this call's own. One that is gone already was most likely published: whoever
 * submits a review on GitLab's page publishes all the drafts the account has there, these too.
 */
const takeBack = Effect.fnUntraced(function* takeBack(
  mr: Which,
  ids: readonly number[]
) {
  const gone: number[] = [];
  const left: number[] = [];
  for (const id of ids) {
    const deleted = yield* Effect.result(
      change({
        account: mr.account,
        method: "DELETE",
        ...draftAt(mr, id),
      })
    );
    if (deleted._tag === "Failure") {
      (isGone(deleted.failure) ? gone : left).push(id);
    }
  }
  const taken: TakenBack = { gone, left };
  return taken;
});

/** Which of these are drafts still; undefined when GitLab does not say. */
const stillDrafts = (mr: Which, ids: readonly number[]) =>
  everyPage(mr.account, draftsOf(mr), Draft).pipe(
    Effect.option,
    Effect.map((found) => {
      const all =
        found._tag === "None" || found.value.more
          ? undefined
          : new Set(found.value.items.map(({ id }) => id));
      return all === undefined ? undefined : ids.filter((id) => all.has(id));
    })
  );

/**
 * What is there of a draft GitLab did not say it kept, as `sayingWhatIsThere` (posted.ts) looks for a
 * comment. The person can have begun one with the same words, so one that is found is named, never taken for
 * this one and deleted.
 */
const lookFor = (
  mr: Which,
  made: readonly number[],
  { called, note }: Written
) =>
  everyPage(mr.account, draftsOf(mr), Draft).pipe(
    Effect.option,
    Effect.map((found) => {
      if (found._tag === "None" || found.value.more) {
        return `GitLab may have kept ${called} as a draft that only this account sees, and its drafts could not be read: look at the merge request in GitLab before sending it again.`;
      }
      const alike = found.value.items.filter(
        (one) =>
          !made.includes(one.id) && isSameText(one.note?.trim(), note.trim())
      );
      return alike.length === 0
        ? `No draft with the words of ${called} is there, so most likely GitLab did not keep it. Look at the merge request in GitLab before sending it again, since it can still come.`
        : `Draft ${alike.map(({ id }) => id).join(", ")} has the words of ${called}, and only this account sees it. If the person did not write it, it is this one: delete it in GitLab before sending the review again.`;
    })
  );

const goneSaid = ({ gone }: TakenBack) =>
  gone.length === 0
    ? ""
    : `${gone.length === 1 ? "Draft" : "Drafts"} ${gone.join(", ")} of it ${gone.length === 1 ? "is" : "are"} no longer there, though this did not publish or delete ${gone.length === 1 ? "it" : "them"}: ${gone.length === 1 ? "it" : "they"} may have been submitted in GitLab, and be out.`;
const leftSaid = ({ left }: TakenBack) =>
  left.length === 0
    ? ""
    : `It left ${left.length === 1 ? "a draft" : "drafts"} on the merge request that only this account sees and that GitLab did not delete: ${left.join(", ")}. Delete ${left.length === 1 ? "it" : "them"} in GitLab.`;

/** The end of a review that did not go out whole: what is out, what may be, and what it left. */
const inPart = (
  taken: TakenBack,
  {
    beside = "",
    next,
    of = 0,
    out = 0,
  }: {
    readonly beside?: string;
    /** The draft whose publishing GitLab did not answer. */
    readonly next?: number | undefined;
    readonly of?: number;
    readonly out?: number;
  } = {}
) => {
  const isOpen = taken.gone.length > 0 || out > 0 || next !== undefined;
  const nextSaid =
    out === 0
      ? `Draft ${next}, its first comment, may be out.`
      : `The next one, draft ${next}, may be out too.`;
  const sent_ =
    out === 0
      ? `the review was ${isOpen ? "not sent as a whole" : "not sent"}.`
      : `${out} of its ${of} comments were sent, the first ones; the rest was stopped.`;
  return new NotDone({
    code: "half_done",
    reason: [
      sent_,
      next === undefined ? "" : nextSaid,
      beside,
      goneSaid(taken),
      leftSaid(taken),
      isOpen
        ? "Look at gitlab::mr::discussions before sending any of it again."
        : "",
    ]
      .filter((words) => words !== "")
      .join(" "),
  });
};
/** Whether taking them back left nothing behind and nothing open, so that a refusal is all there is to say. */
const isClean = ({ gone, left }: TakenBack) =>
  gone.length === 0 && left.length === 0;

const Version = Schema.Struct({ version: Schema.String });
const NUMBERS = /^(?<major>\d+)\.(?<minor>\d+)(?<rest>.*)$/u;
/** From this version on GitLab publishes the drafts a call names; an older one publishes all there are. */
const NAMES_THEM = { major: 19, minor: 7 };
/** Whether it does: one that does not say, or is only on its way to that version, counts as older. */
export const publishesNamed = (version: string) => {
  const { major, minor, rest = "" } = NUMBERS.exec(version)?.groups ?? {};
  const past =
    (Number(major) - NAMES_THEM.major) * 100 +
    (Number(minor) - NAMES_THEM.minor);
  return past > 0 || (past === 0 && !rest.includes("-pre"));
};

/** All of them at once, for which GitLab sends one notice. */
const publishTogether = Effect.fnUntraced(function* publishTogether(
  mr: Which,
  ids: readonly number[]
) {
  const published = yield* Effect.result(
    sent(
      write(
        mr.account,
        "POST",
        below(draftsOf(mr), "/bulk_publish"),
        Schema.Unknown,
        { ids }
      )
    )
  );
  if (published._tag === "Success") {
    return;
  }
  const { failure } = published;
  if (isOpenEnd(failure)) {
    const still = yield* stillDrafts(mr, ids);
    if (still?.length === 0) {
      return;
    }
    return yield* new NotDone({
      code: failure.code,
      reason: `${failure.reason} ${still === undefined ? `Its comments were the drafts ${ids.join(", ")}: whether they are drafts still, which only this account sees, could not be read either.` : `A moment later ${still.length} of its ${ids.length} comments were drafts still, which only this account sees: ${still.join(", ")}.`}`,
    });
  }
  const taken = yield* takeBack(mr, ids);
  return yield* isClean(taken) ? failure : inPart(taken);
});

/** One after the other: what is out when one fails stays out, and the rest is taken back. */
const publishEach = Effect.fnUntraced(function* publishEach(
  mr: Which,
  ids: readonly number[]
) {
  for (const [out, id] of ids.entries()) {
    const published = yield* Effect.result(
      sent(
        write(
          mr.account,
          "PUT",
          below(draftAt(mr, id), "/publish"),
          Schema.Unknown
        )
      )
    );
    if (published._tag === "Success") {
      continue;
    }
    const { failure } = published;
    const isOpen = isOpenEnd(failure);
    // Without a good answer it may be out all the same: then it is no draft any more.
    if (isOpen && (yield* stillDrafts(mr, [id]))?.length === 0) {
      continue;
    }
    // One GitLab may still be publishing is left where it is, and said. One it no longer has is gone, as
    // taking it back finds too.
    const taken = yield* takeBack(mr, ids.slice(isOpen ? out + 1 : out));
    return yield* out === 0 && !isOpen && isClean(taken)
      ? failure
      : inPart(taken, {
          next: isOpen ? id : undefined,
          of: ids.length,
          out,
        });
  }
});

/** GitLab refuses a draft on a line its diff does not have with a status alone. */
const sayingWhich = <E>(failure: E, { called, position }: Written) =>
  failure instanceof ServiceRefused &&
  failure.status === 400 &&
  position !== undefined
    ? new LineNotPlaced({
        head_sha: null,
        reason: `GitLab did not take ${called}, most likely because that diff does not have its line, or because the line is unchanged and needs both numbers. Nothing of the review was sent.`,
        sha: position.head_sha,
      })
    : failure;

/** Writes them as drafts; when one fails, those before it are taken back. */
const draftAll = Effect.fnUntraced(function* draftAll(
  mr: Which,
  notes: readonly Written[]
) {
  const made: number[] = [];
  for (const each of notes) {
    const { note, position } = each;
    const draft = yield* Effect.result(
      sent(write(mr.account, "POST", draftsOf(mr), Draft, { note, position }))
    );
    if (draft._tag === "Success") {
      made.push(draft.success.id);
      continue;
    }
    const { failure } = draft;
    const taken = yield* takeBack(mr, made);
    if (isOpenEnd(failure)) {
      return yield* inPart(taken, {
        beside: yield* lookFor(mr, made, each),
      });
    }
    return yield* isClean(taken) ? sayingWhich(failure, each) : inPart(taken);
  }
  return made;
});

/**
 * Sends them as one, and says whether GitLab could. Nothing stops it in the middle, such as this call
 * being ended: drafts nobody knows of would stay.
 */
export const sendAsOne = (mr: Which, notes: readonly Written[]) =>
  Effect.gen(function* send() {
    const ids = yield* draftAll(mr, notes);
    const isNamed = yield* get(
      mr.account,
      fixedAt(`${API}/version`),
      Version
    ).pipe(
      Effect.map(({ version }) => publishesNamed(version)),
      // Only says how they go out: the older way is right with every version.
      Effect.orElseSucceed(() => false)
    );
    yield* isNamed ? publishTogether(mr, ids) : publishEach(mr, ids);
    return { together: isNamed || ids.length === 1 };
  }).pipe(Effect.uninterruptible);
