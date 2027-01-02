// What a person does in LinkedIn's own app that this worker does not do for them. Each is still a
// function, declared as what it would be, so an agent that reaches for it learns why: it fails
// with NeedsAnotherRoute, naming the route and why this worker does not take it. They open no page
// and change nothing. What another person would see or be told of (a message, an invitation, a
// post, a view of their profile) is a send in the person's name: marked `onBehalf: "sends"` with
// its describe line and NeedsPersonApproval, it says why it refuses (`refuses`) and is served by
// person-approval's `refusing`. A read stays `readOnly`; changing the account itself changes only
// the person's own things (`nobody_else`), and refuses the same way. another-route.ts holds the
// routes and reasons.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import { AccountName } from "web-sessions/contracts";

import { NeedsAnotherRoute, WHY } from "./another-route.ts";
import { guardOf } from "./guard.ts";
import { NotPossible } from "./not-possible.ts";

const account = Schema.optionalKey(AccountName);
const Text = Schema.NonEmptyString;
const Profile = Text.annotate({
  description: "The member's profile address, such as /in/example-person-000/",
});
const Post = Text.annotate({ description: "The post, urn:li:activity:<id>" });

const ALWAYS =
  "Always fails with NeedsAnotherRoute, naming the route that does it and why this worker does not.";

/** A function that would reach another person, and refuses before it asks anyone. */
const refusesToSend = (
  name: keyof typeof WHY,
  id: string,
  description: string
) => ({
  approvalDescribe: describeId({ id: `linkedin::${id}` }),
  description: `${description} ${ALWAYS}`,
  error: Schema.Union([NeedsAnotherRoute, NotPossible, NeedsPersonApproval]),
  guard: guardOf("write"),
  id: `linkedin::${id}`,
  onBehalf: "sends" as const,
  refuses: WHY[name].reason,
});

/** A read that refuses: it changes nothing. */
const refusesToRead = (id: string, description: string) => ({
  description: `${description} ${ALWAYS}`,
  error: Schema.Union([NeedsAnotherRoute, NotPossible]),
  guard: guardOf("read"),
  id: `linkedin::${id}`,
  readOnly: true,
});

export const sendMessage = defineFunction({
  title: "Send a message (not offered)",
  ...refusesToSend(
    "sendMessage",
    "messages::send",
    "Sends a LinkedIn message or InMail as the person."
  ),
  input: takesOnly(Schema.Struct({ account, text: Text, to: Text })),
  output: Schema.Struct({ message: Schema.String }),
});

export const inviteConnection = defineFunction({
  title: "Connect with someone (not offered)",
  ...refusesToSend(
    "inviteConnection",
    "connections::invite",
    "Sends a connection request, or accepts one, as the person."
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      note: Schema.optionalKey(Text),
      profile: Profile,
    })
  ),
  output: Schema.Struct({ profile: Schema.String }),
});

export const createPost = defineFunction({
  title: "Write a post (not offered)",
  ...refusesToSend(
    "createPost",
    "posts::create",
    "Publishes a post on the person's feed."
  ),
  input: takesOnly(Schema.Struct({ account, text: Text })),
  output: Schema.Struct({ post: Schema.String }),
});

export const createComment = defineFunction({
  title: "Write a comment (not offered)",
  ...refusesToSend(
    "createComment",
    "comments::create",
    "Comments on a post as the person."
  ),
  input: takesOnly(Schema.Struct({ account, post: Post, text: Text })),
  output: Schema.Struct({ comment: Schema.String }),
});

export const addReaction = defineFunction({
  title: "React to a post (not offered)",
  ...refusesToSend(
    "addReaction",
    "reactions::add",
    "Likes or otherwise reacts to a post."
  ),
  input: takesOnly(Schema.Struct({ account, post: Post })),
  output: Schema.Struct({ post: Schema.String }),
});

export const endorse = defineFunction({
  title: "Endorse a skill (not offered)",
  ...refusesToSend(
    "endorse",
    "endorsements::give",
    "Endorses another member's skill, or writes them a recommendation."
  ),
  input: takesOnly(Schema.Struct({ account, profile: Profile, skill: Text })),
  output: Schema.Struct({ profile: Schema.String }),
});

// Viewing a profile while signed in shows in that member's "Who viewed your profile": they are
// told of it, so it is a send.
export const getPerson = defineFunction({
  title: "Read someone's profile (not offered)",
  ...refusesToSend(
    "getPerson",
    "people::get",
    'Reads another member\'s LinkedIn profile, which shows in their "Who viewed your profile".'
  ),
  input: takesOnly(Schema.Struct({ account, profile: Profile })),
  output: Schema.Struct({
    headline: Schema.NullOr(Schema.String),
    name: Schema.String,
    profile: Schema.String,
  }),
});

export const followMember = defineFunction({
  title: "Follow someone (not offered)",
  ...refusesToSend(
    "followMember",
    "follows::add",
    "Follows a member, a company or a page."
  ),
  input: takesOnly(Schema.Struct({ account, profile: Profile })),
  output: Schema.Struct({ profile: Schema.String }),
});

export const readFeed = defineFunction({
  title: "Read your feed (not offered)",
  ...refusesToRead("feed::list", "Reads the person's LinkedIn feed."),
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    posts: Schema.Array(
      Schema.Struct({ author: Schema.String, post: Schema.String })
    ),
  }),
});

export const searchJobs = defineFunction({
  title: "Search jobs (not offered)",
  ...refusesToRead("jobs::search", "Searches LinkedIn's job listings."),
  input: Schema.Struct({ account, query: Text }),
  output: Schema.Struct({
    jobs: Schema.Array(
      Schema.Struct({
        company: Schema.String,
        job: Schema.String,
        title: Schema.String,
      })
    ),
  }),
});

export const applyJob = defineFunction({
  title: "Apply for a job (not offered)",
  ...refusesToSend(
    "applyJob",
    "jobs::apply",
    "Applies to a job on LinkedIn (Easy Apply) as the person, sending their details to the employer."
  ),
  input: takesOnly(Schema.Struct({ account, job: Text })),
  output: Schema.Struct({ job: Schema.String }),
});

export const setPhoto = defineFunction({
  title: "Change your photo (not offered)",
  ...refusesToSend(
    "setPhoto",
    "profile::photo::set",
    "Sets the profile photo or the background banner, which every visitor of the profile sees."
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      image: Text.annotate({ description: "Where the image is" }),
      which: Schema.Literals(["photo", "banner"]),
    })
  ),
  output: Schema.Struct({ account: Schema.String }),
});

// The account's email, its password, or closing it: the person's own account, reaching nobody
// else, so `nobody_else`. It says why it refuses (`refuses`), and person-approval's `refusing`
// serves it (refusals.ts).
export const changeAccount = defineFunction({
  title: "Change the account (not offered)",
  description: `Changes the LinkedIn account itself: its email, its password, or deleting it. ${ALWAYS}`,
  error: Schema.Union([NeedsAnotherRoute, NotPossible]),
  guard: guardOf("write"),
  id: "linkedin::account::change",
  input: takesOnly(
    Schema.Struct({
      account,
      what: Schema.Literals(["email", "password", "delete"]),
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({ done: Schema.Boolean }),
  refuses: WHY.changeAccount.reason,
});
