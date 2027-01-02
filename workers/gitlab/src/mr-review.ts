// A review of a merge request sent as one: where every comment goes is settled first, then the comments go
// out together (drafts.ts), then the approval.
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { LineNotPlaced, NotDone, reviewMr, reviewMrAny } from "./contracts.ts";
import { numbered, placeIn } from "./contracts/on-line.ts";
import { sendAsOne } from "./drafts.ts";
import type { Written } from "./drafts.ts";
import { beforehand, isOpenEnd, sent } from "./ending.ts";
import { pinnedTo } from "./heads.ts";
import type { Pinned } from "./heads.ts";
import { isMr } from "./held.ts";
import { tellingOnce } from "./items/news.ts";
import { filesOf, isAddedAt, positionOf } from "./line-place.ts";
import type { Files } from "./line-place.ts";
import { inOwn, mergesNothing, namesNobody } from "./own.ts";
import type { Position } from "./posted.ts";
import { sayingWhy } from "./refusals.ts";
import { below, mrAt, write } from "./requests.ts";
import type { Which } from "./requests.ts";
import { note } from "./service.ts";

type Call = typeof reviewMr.input.Type;

type Comments = NonNullable<Call["comments"]>;

/** Which of its comments one is, for whoever has to correct it. */
const calledAt = ({ on }: Comments[number], at: number) =>
  `comment ${at + 1} (${on.path}, line ${numbered(on)})`;

/**
 * Where on the diff that was read each comment goes, in their order, and whether a newer diff is there.
 * Each diff is read once.
 */
const placesOf = Effect.fnUntraced(function* placesOf(
  mr: Which,
  comments: Comments
) {
  const pins = new Map<string, Pinned>();
  const files = new Map<number | undefined, Files>();
  const places: Position[] = [];
  for (const [index, comment] of comments.entries()) {
    const { on } = comment;
    const at = { ...placeIn(on), path: on.path };
    const { sha, version } = at;
    const place = Effect.gen(function* placed() {
      const isAdded = isAddedAt(at);
      const key = JSON.stringify([sha, version, isAdded]);
      const pinned =
        pins.get(key) ?? (yield* pinnedTo(mr, { isAdded, sha, version }));
      pins.set(key, pinned);
      if (!files.has(pinned.id)) {
        files.set(pinned.id, yield* filesOf(mr, pinned));
      }
      return yield* positionOf(at, pinned, files.get(pinned.id));
    });
    places.push(
      yield* place.pipe(
        Effect.mapError((failure) =>
          failure instanceof LineNotPlaced
            ? new LineNotPlaced({
                ...given({ sha: failure.sha, version: failure.version }),
                head_sha: failure.head_sha,
                reason: `${calledAt(comment, index)}: ${failure.reason} Nothing of the review was sent.`,
              })
            : failure
        )
      )
    );
  }
  return {
    isOlder: [...pins.values()].some(({ isNewest }) => !isNewest),
    places,
  };
});

const ALONE =
  "GitLab told those who follow it of each comment on its own: only from 19.7 on can it send some drafts as one.";
const OLDER =
  "There is a newer diff than the one some of its lines were read in. GitLab may have moved those comments to it, or left them on the older one: where they stand now this does not know, and gitlab::mr::discussions says.";

const reviewing = ({
  approve = false,
  body,
  comments = [],
  sha,
  title_now,
  ...mr
}: Call) =>
  Effect.gen(function* review() {
    const { account, iid, project } = mr;
    const lines = comments.length;
    yield* note({ approve, iid, lines, project, seen: sha });
    const { before } = yield* beforehand(isMr({ ...mr, title_now }));
    if (approve && before.sha !== sha) {
      return yield* new NotDone({
        code: "head_moved",
        reason: `its head is now ${before.sha ?? "another one"}, not ${sha ?? ""}, and nothing was sent. Read what came since.`,
      });
    }
    const { isOlder, places } = yield* beforehand(placesOf(mr, comments));
    const notes: Written[] =
      body === undefined ? [] : [{ called: "its text", note: body }];
    for (const [at, comment] of comments.entries()) {
      const position = places[at];
      notes.push({
        called: calledAt(comment, at),
        note: comment.body,
        ...(position !== undefined && { position }),
      });
    }
    const send = Effect.gen(function* sendWhole() {
      const { together } =
        notes.length === 0 ? { together: true } : yield* sendAsOne(mr, notes);
      if (!approve) {
        return together;
      }
      const approving = sent(
        write(
          account,
          "POST",
          below(mrAt(project, iid), "/approve"),
          Schema.Unknown,
          { sha }
        ).pipe(sayingWhy(mr, { sha, verb: "approve" }))
      );
      yield* notes.length === 0
        ? approving
        : approving.pipe(
            Effect.mapError(
              (failure) =>
                new NotDone({
                  code: "half_done",
                  reason: `the ${notes.length === 1 ? "comment is" : `${notes.length} comments are`} sent, so do not send them again; ${isOpenEnd(failure) ? "whether it is approved GitLab did not say" : "it is not approved"}: ${failure instanceof ServiceRefused || failure instanceof NotDone ? failure.reason : failure.message}`,
                })
            )
          );
      return together;
    });
    // Pages hear of it once, also when it went out in part or left drafts behind.
    const together = yield* notes.length === 0
      ? send
      : send.pipe(tellingOnce(account, mrAt(project, iid)));
    const told = [
      ...(together ? [] : [ALONE]),
      ...(isOlder ? [OLDER] : []),
    ].join(" ");
    return {
      approved: approve,
      comments: notes.length,
      unchanged: false,
      ...(told !== "" && { note: told }),
    };
  });

export const reviewMrLive = implement(reviewMr, (input) =>
  beforehand(
    inOwn(
      reviewMrAny,
      input,
      namesNobody([
        input.body,
        ...(input.comments ?? []).map(({ body }) => body),
      ]),
      ...(input.approve === true ? [mergesNothing(input.iid)] : [])
    )
  ).pipe(Effect.flatMap(reviewing))
);
export const reviewMrAnyLive = implement(reviewMrAny, (input) =>
  Effect.gen(function* any() {
    yield* requirePersonApproval(reviewMrAny);
    return yield* reviewing(input);
  })
);

/** What it does after its approval, for the person's own click on a page (items/change.ts). */
export const acts = { review: reviewing };
