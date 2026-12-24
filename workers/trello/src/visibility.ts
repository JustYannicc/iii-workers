// Who sees a board. Changing that waits for the person's approval in either direction: opening one
// shows others something new, closing one takes it from them.
import { Schema } from "effect";

export const Visibility = Schema.Literals(["private", "org", "public"]);
export type Seen = typeof Visibility.Type;

/** Who sees the board something goes to, as a call says it: neither means its members alone. */
export interface Audience {
  readonly to_public_board: boolean;
  readonly to_workspace_board: boolean;
}

export const seenBy = ({
  to_public_board,
  to_workspace_board,
}: Audience): Seen => {
  if (to_public_board) {
    return "public";
  }
  return to_workspace_board ? "org" : "private";
};

// What Trello lets them do is in its help, `changing-the-visibility-of-a-board`: the Workspace may
// join and change a board it sees unless the board's settings forbid it, and one that is public can
// be commented on by whoever uses Trello, which another page (`changing-permissions-on-a-board`)
// leaves to a setting: so the lines say "may". Every help page named in this worker is under
// https://support.atlassian.com/trello/docs/.

/** Those who see it, as the person reads it. */
export const SEERS = {
  org: "everyone in its Workspace",
  // Whether its Workspace is a paid one, whose admins see its private boards, is not known here.
  private: "its members (and paid Workspace admins)",
  public: "ANYONE on the internet",
} as const;

/** The same, seeing it: `everyone in its Workspace sees it`. */
export const seenAs = (seen: Seen, what: "it" | "them") =>
  `${SEERS[seen]} ${seen === "private" ? "see" : "sees"} ${what}`;
