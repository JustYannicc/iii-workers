// Deleting a feed for an agent, which asks the person first. Apart from own.contracts.ts, whose
// `remove` is the button on the console page: the page has no use for the line a person approves.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { approvalLine, asked, cutNameSized, line } from "person-approval/line";

import {
  FeedRefused,
  NoSuchFeed,
  NotThatFeed,
  StoreUnavailable,
} from "./errors.ts";
import { FeedId } from "./shapes.ts";

const DELETE = "podcasts::feeds::delete";

/** Another kept feed reads the same to the person, so their yes does not say which one goes. */
export class FeedsAlike extends Schema.TaggedError<FeedsAlike>()("FeedsAlike", {
  id: Schema.String,
  other_id: Schema.String,
}) {
  override get message() {
    return `The feeds ${this.id} and ${this.other_id} have titles that read the same, and are both private or both public, so the person could not tell which one goes, and nothing was deleted. They delete it themselves on the Podcasts page of iii's console.`;
  }
}

/** The input of the deletion, held to the line the person reads. */
export const deletion = asked(
  Schema.Struct({
    id: FeedId,
    private_now: Schema.Boolean.annotate({
      description:
        "Whether it is private, as podcasts::feeds::list { unfollowed: true } has it: the paid and the free edition of a show often have one title. The person approving reads it, and nothing is deleted when it is otherwise.",
    }),
    title_now: Schema.String.annotate({
      description:
        "The show's title as podcasts::feeds::list { unfollowed: true } has it. The person approving reads it, and nothing is deleted when the feed is called otherwise. A long one is cut in the line; the call of a very long one may be refused as not shown in full, and the person then deletes that feed on the Podcasts page.",
    }),
  }),
  ({ private_now, title_now }) =>
    approvalLine(
      private_now
        ? line`Delete the private podcast ${cutNameSized(title_now)} for good, with its episodes, any copies of them in storage, where you are in them and any address podcasts keeps for it`
        : line`Delete the podcast ${cutNameSized(title_now)} for good, with its episodes, any copies of them in storage and where you are in them`
    )
);

export const deleteFeed = defineFunction({
  title: "Delete a podcast for good",
  approvalDescribe: describeId({ id: DELETE }),
  description:
    "Deletes a podcast feed for good, on the person's approval of exactly this call, which names it: its episodes, the copies of them in storage (within minutes), where the person is in them, and the private address kept for it. podcasts::feeds::unfollow only stops it, asks nobody and can be undone.",
  error: Schema.Union([
    FeedRefused,
    FeedsAlike,
    NeedsPersonApproval,
    NoSuchFeed,
    NotThatFeed,
    StoreUnavailable,
  ]),
  id: DELETE,
  input: deletion.input,
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ id: FeedId }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeDeleteFeed = describeContract({
  ...deleteFeed,
  input: deletion.described,
});
