// What speaks to other people (a comment) or spends money (a membership, a Super Chat) is held:
// served under the guard (functions.ts), so a call the rules hold or deny never runs, and, once a
// route reaches it, run only on that person's decision about exactly this call: recorded for these
// arguments, shown to them in words, used once. The rules answering continue is not that: a
// standing rule or a permissive mode answers continue without anyone looking.
//
// No route of this worker reaches any of the three, so each refuses with NotOffered first, before
// an approval is asked for or used: a person's one-time approval is never spent on a call that
// cannot succeed. What each will ask a person to approve is `requestFor`, built from the call's
// exact arguments.
import type {
  joinMembership,
  postComment,
  superChat,
} from "./elsewhere.contracts.ts";

/** One call to approve: the function, its exact arguments, and what it does in words. */
export interface Request {
  readonly function: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly words: string;
}

/** What each held call asks a person to approve, from its exact arguments. */
export const requestFor = {
  comment: (input: typeof postComment.input.Type): Request => ({
    arguments: input,
    function: "youtube::comments::create",
    words: `Post the comment "${input.text}" on video ${input.video_id}, for everyone to read`,
  }),
  membership: (input: typeof joinMembership.input.Type): Request => ({
    arguments: input,
    function: "youtube::memberships::join",
    words: `Join the membership of channel ${input.channel_id} at the tier ${input.tier}, paid by the person`,
  }),
  superChat: (input: typeof superChat.input.Type): Request => ({
    arguments: input,
    function: "youtube::live::super-chat",
    words: `Send a Super Chat of ${input.amount} ${input.currency} in the chat of ${input.video_id}, saying "${input.text}"`,
  }),
};
