// What became of a comment on a merge request: where GitLab has it, and, when no good answer came,
// whether a comment like it is there.
import {
  ServiceRefused,
  ServiceUnavailable,
  wasNotSent,
} from "connect/service";
import { Clock, Effect, Schema } from "effect";

import { Discussion, maybe, Note } from "./contracts.ts";
import type { Range } from "./line-range.ts";
import { below, get, mrAt, reworded } from "./requests.ts";
import type { Which } from "./requests.ts";

/** The three commits that make a version of a diff. */
export interface Refs {
  readonly base_sha: string;
  readonly head_sha: string;
  readonly start_sha: string;
}
/** Where a comment on a line was asked to go, as it is sent to GitLab. */
export interface Position extends Refs {
  /** For several lines: the first and the last. */
  readonly line_range?: Range;
  readonly new_line?: number;
  readonly new_path: string;
  readonly old_line?: number;
  readonly old_path: string;
}

// The answer to a new thread, with the commits its place is counted in.
const PlacedNote = Schema.Struct({
  ...Note.fields,
  position: maybe(
    Schema.Struct({
      base_sha: maybe(Schema.String),
      head_sha: maybe(Schema.String),
      new_line: maybe(Schema.Int),
      new_path: maybe(Schema.String),
      old_line: maybe(Schema.Int),
      old_path: maybe(Schema.String),
      start_sha: maybe(Schema.String),
    })
  ),
});
export const NewThread = Schema.Struct({
  ...Discussion.fields,
  notes: Schema.Array(PlacedNote),
});

/**
 * Where GitLab's answer has a comment that was asked to go on a line. Saving one written against an
 * older version of the diff, GitLab moves it to the newest version if it finds the line there, and
 * else leaves it where it was (app/models/concerns/diff_positionable_note.rb). So a line and a path
 * are compared only while the commits are those that were sent.
 */
export const placeOf = (
  { position }: typeof PlacedNote.Type,
  asked: Position,
  isNewest: boolean
) => {
  if (position === undefined || position === null) {
    return { placed: false };
  }
  // A path or a commit GitLab leaves out is no other one; a line it always says, none as null.
  const isSame = (key: keyof Refs | "new_path") =>
    (position[key] ?? asked[key]) === asked[key];
  const line = position.new_line ?? undefined;
  const old_line = position.old_line ?? undefined;
  const sha = position.head_sha ?? asked.head_sha;
  if (!(isSame("base_sha") && isSame("head_sha") && isSame("start_sha"))) {
    return { placed: line !== undefined || old_line !== undefined, sha };
  }
  const placed =
    line === asked.new_line &&
    old_line === asked.old_line &&
    isSame("new_path");
  return placed && !isNewest
    ? { outdated: true, placed, sha }
    : { placed, sha };
};

// How far GitLab's clock and this machine's may be apart, the request's own time included.
const JUST_NOW = 5 * 60 * 1000;
const asKept = (body: string) => body.replaceAll("\r\n", "\n").trim();
const pathOf = ({ position }: Note) => position?.new_path ?? undefined;

/** A comment as somebody looking for it reads it: whose it is, and where. */
const called = (note: Note) => {
  const { id, author, position } = note;
  const line =
    position?.new_line ?? position?.old_line ?? "GitLab does not name";
  const at = pathOf(note);
  return `note ${id} by @${author.username}, ${at === undefined ? "on no line" : `on ${at}, line ${line}`}`;
};

/** One look at the newest comments for one with this text, written just now. */
const lookFor = (
  { account, iid, project }: Which,
  body: string,
  path: string | undefined
) =>
  Effect.gen(function* look() {
    const newest = yield* get(
      account,
      below(mrAt(project, iid), "/notes"),
      Schema.Array(Note),
      { order_by: "created_at", per_page: 20, sort: "desc" }
    );
    const now = yield* Clock.currentTimeMillis;
    const alike = newest.filter(
      (each) =>
        asKept(each.body) === asKept(body) &&
        Math.abs(now - Date.parse(each.created_at)) < JUST_NOW
    );
    return alike.find((each) => pathOf(each) === path) ?? alike[0];
  });

/**
 * A failure that leaves open whether GitLab did what it was asked: any refusal but a 4xx, and no answer,
 * unless the request certainly was not sent.
 */
export const isUnclear = (
  failure: unknown
): failure is ServiceRefused | ServiceUnavailable =>
  (failure instanceof ServiceUnavailable && !wasNotSent(failure)) ||
  (failure instanceof ServiceRefused &&
    (failure.status < 400 || failure.status >= 500));

/** The same failure, with what the look found in its reason. */
const saidWith = (
  failure: ServiceRefused | ServiceUnavailable,
  said: string
): ServiceRefused | ServiceUnavailable =>
  failure instanceof ServiceRefused
    ? reworded(failure, said)
    : new ServiceUnavailable({
        reason: `${failure.reason.replace(/\.$/u, "")}. ${said}`,
        service: failure.service,
      });

const LOOK = "Look at gitlab::mr::discussions before sending it again";

/**
 * When GitLab failed (500 and above), answered with a redirect, or no answer came, a comment may be
 * there all the same: look once, and say in the failure's reason what is there. Somebody else can have
 * written the same words, or this account on another line, so what is found is named, not taken for
 * this comment. The comment is never sent again.
 */
export const sayingWhatIsThere =
  (mr: Which, body: string, path: string | undefined) =>
  <A, E, R>(posting: Effect.Effect<A, E, R>) => {
    const look = lookFor(mr, body, path).pipe(
      Effect.match({
        onFailure: () =>
          `Whether the comment was saved could not be read either. ${LOOK}.`,
        onSuccess: (found) =>
          found === undefined
            ? `No comment with this text is among the newest ones, so most likely it was not saved. ${LOOK}, since it can still come, and GitLab can change a text it saves.`
            : `A comment with this text was written in the last five minutes: ${called(found)}. If that is this account, and it had not written the same there before, it is this one: after a push GitLab moves a comment to another line or a renamed file. Then do not send it again. ${LOOK}.`,
      })
    );
    return posting.pipe(
      Effect.tapError((failure) =>
        isUnclear(failure)
          ? look.pipe(
              Effect.flatMap((said) => Effect.fail(saidWith(failure, said)))
            )
          : Effect.void
      )
    );
  };
