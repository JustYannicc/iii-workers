// A change on its way to the pages: what a function of this worker changed or may have, or a watch saw.
// What was read before is old from that moment, whether or not a page is there to hear of it. It is told
// where every change goes to GitLab (requests.ts), so a new function needs no line of its own.
import { given } from "connect/service";
import { Context, Effect, Queue } from "effect";
import {
  changedOn,
  telling as tells,
  tellingIfOpen as tellsIfOpen,
} from "item-pages";
import type { Kind } from "item-pages/format";

import type { News } from "../contracts/items-change.ts";
import type { At } from "../requests.ts";
import { deskOf } from "./desk.ts";

export const tell = (news: News) =>
  Effect.gen(function* handOver() {
    const desk = yield* deskOf;
    // Of every GitLab: which one the account is on is not known here.
    yield* changedOn();
    yield* Queue.offer(desk.news, news);
  });

const kindIn = (path: string): Kind | undefined => {
  if (path.includes("/merge_requests")) {
    return "pull_request";
  }
  return path.includes("/issues") ? "issue" : undefined;
};

/** Whether these requests are parts of one change, which is told as a whole. */
const IsPart = Context.Reference<boolean>("gitlab/items/IsPart", {
  defaultValue: () => false,
});
/** Nobody but the account sees a draft, until it is published. */
const DRAFT = /\/draft_notes(?!.*\/publish$)/u;

/** After a request that changed something, wherever in a project it went. */
export const wrote = (account: string | undefined, { params, path }: At) =>
  Effect.gen(function* tellOfIt() {
    const project = params?.project;
    if (project === undefined || DRAFT.test(path) || (yield* IsPart)) {
      return;
    }
    const iid = Number(params?.iid);
    yield* tell({
      ...given({
        account,
        iid: Number.isInteger(iid) ? iid : undefined,
        kind: kindIn(path),
      }),
      by: "worker",
      project: String(project),
    });
  });

/** Tells of a request of which nobody knows whether it changed something there. */
export const tellingIfOpen = (account: string | undefined, at: At) =>
  tellsIfOpen(wrote(account, at));

/** Tells of a request that changed something there, or may have. */
export const telling = (account: string | undefined, at: At) =>
  tells(wrote(account, at));

/** Several requests told as one change, once, however far they came. */
export const tellingOnce =
  (account: string | undefined, at: At) =>
  <A, E, R>(act: Effect.Effect<A, E, R>) =>
    act.pipe(
      Effect.provideService(IsPart, true),
      Effect.ensuring(wrote(account, at))
    );
