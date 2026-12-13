// Why each thing a person does in LinkedIn's app, and this worker does not, is not done here, and
// the route that does it (another-route.ts). Each handler opens no page, asks no approval, calls
// nothing and fails with NeedsAnotherRoute; the wide event says why. A send and the account's own
// change are served by person-approval's `refusing`, the one handler a contract that says
// `refuses` takes; a read, which takes no `refuses`, by `answers`. Nothing here is NotPossible: the
// person does every one of them in LinkedIn's own app or site.
import { Effect } from "effect";
import { EvlogLogger, implement, serve } from "iii-effect";
import { refusing } from "person-approval";

import { NeedsAnotherRoute, WHY } from "./another-route.ts";
import type { Why } from "./another-route.ts";
import {
  addReaction,
  applyJob,
  changeAccount,
  createComment,
  createPost,
  endorse,
  followMember,
  getPerson,
  inviteConnection,
  readFeed,
  searchJobs,
  sendMessage,
  setPhoto,
} from "./contracts.ts";

/** A handler that fails with its route and reason, having opened nothing and asked nothing. */
const answers = (why: Why) => () =>
  Effect.gen(function* refused() {
    (yield* EvlogLogger).set({ refused: why.reason });
    return yield* new NeedsAnotherRoute(why);
  });

export const refusals = serve(
  implement(
    sendMessage,
    refusing(sendMessage, () => new NeedsAnotherRoute(WHY.sendMessage))
  ),
  implement(
    inviteConnection,
    refusing(
      inviteConnection,
      () => new NeedsAnotherRoute(WHY.inviteConnection)
    )
  ),
  implement(
    createPost,
    refusing(createPost, () => new NeedsAnotherRoute(WHY.createPost))
  ),
  implement(
    createComment,
    refusing(createComment, () => new NeedsAnotherRoute(WHY.createComment))
  ),
  implement(
    addReaction,
    refusing(addReaction, () => new NeedsAnotherRoute(WHY.addReaction))
  ),
  implement(
    endorse,
    refusing(endorse, () => new NeedsAnotherRoute(WHY.endorse))
  ),
  implement(
    getPerson,
    refusing(getPerson, () => new NeedsAnotherRoute(WHY.getPerson))
  ),
  implement(
    followMember,
    refusing(followMember, () => new NeedsAnotherRoute(WHY.followMember))
  ),
  implement(
    applyJob,
    refusing(applyJob, () => new NeedsAnotherRoute(WHY.applyJob))
  ),
  implement(
    setPhoto,
    refusing(setPhoto, () => new NeedsAnotherRoute(WHY.setPhoto))
  ),
  implement(readFeed, answers(WHY.readFeed)),
  implement(searchJobs, answers(WHY.searchJobs)),
  implement(
    changeAccount,
    refusing(changeAccount, () => new NeedsAnotherRoute(WHY.changeAccount))
  )
);
