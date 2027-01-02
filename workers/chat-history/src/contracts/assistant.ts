// What a person can do with a conversation in the assistant's own app, beyond reading it. Every
// source reads an export, which cannot change the assistant, so each of these refuses and names the
// route that could. Those that would reach others ask the person once their route is built; their
// inputs carry the conversation's title, since its id says nothing to a person.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly, asked } from "person-approval/line";

import {
  continueLine,
  deleteAllLine,
  deleteLine,
  moveLine,
  shareLine,
  unshareLine,
} from "../assistant-lines.ts";
import { NeedsAnotherRoute } from "./failures.ts";
import { optional, SourceName } from "./shapes.ts";

/** Why nothing changes in the assistant, and what could change it. */
export const EXPORT_ONLY = {
  route:
    "a live source acting in the person's own signed-in session, through the signed-in web sessions route; OpenAI's terms of use forbid programmatic access, so building it is the account holder's choice",
  why: "it reads the assistant's data export, which cannot change anything in the assistant",
} as const;

const REFUSES = `No source acts in the assistant: each reads its data export. It waits for ${EXPORT_ONLY.route}.`;

const source = optional(SourceName, "The assistant; chatgpt unless given.");
const OnAccount = { source };
const Target = { conversationId: Schema.NonEmptyString, source };
/** One whose line a person would read: the title names the conversation to them. */
const NamedTarget = {
  ...Target,
  title: Schema.NonEmptyString.annotate({
    description: "The conversation's title, from chat-history::list.",
  }),
};

export const ActionResult = Schema.Struct({
  links: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ conversationId: Schema.String, url: Schema.String })
    )
  ).annotate({
    description: "For shared-links: every shared link and its conversation.",
  }),
  url: Schema.NullOr(Schema.String).annotate({
    description:
      "For share: the link that shows the conversation; for continue: the conversation.",
  }),
});

const NOT_YET =
  "in the assistant itself. Not possible yet: every source reads the assistant's data export, which cannot change anything there. It fails with NeedsAnotherRoute, naming the route that could.";
const asks = Schema.Union([NeedsAnotherRoute, NeedsPersonApproval]);
/** Every action changes something in the assistant: a write for the rules. */
const write = { facts: () => ({ effect: "write" as const }) };

/** The input of continueConversation, and the line the person would read. */
export const continuing = asked(
  Schema.Struct({ ...NamedTarget, message: Schema.NonEmptyString }),
  continueLine
);

export const continueConversation = defineFunction({
  title: "Continue a conversation (not offered)",
  approvalDescribe: describeId({ id: "chat-history::continue" }),
  description: `Sends the person's next message in a conversation, ${NOT_YET}`,
  error: asks,
  guard: write,
  id: "chat-history::continue",
  input: continuing.input,
  // It speaks as the person, and members of a shared project read it.
  onBehalf: "sends",
  output: ActionResult,
  refuses: REFUSES,
});
export const describeContinue = describeContract({
  ...continueConversation,
  input: continuing.described,
});

export const rename = defineFunction({
  title: "Rename a conversation (not offered)",
  description: `Renames a conversation ${NOT_YET}`,
  error: NeedsAnotherRoute,
  guard: write,
  id: "chat-history::rename",
  input: takesOnly(
    Schema.Struct({
      ...Target,
      title: Schema.NonEmptyString.annotate({ description: "The new title." }),
    })
  ),
  onBehalf: "nobody_else",
  output: ActionResult,
  refuses: REFUSES,
});

/** The input of move, and the line the person would read. */
export const moving = asked(
  Schema.Struct({
    ...NamedTarget,
    project: Schema.NonEmptyString.annotate({
      description: "The project's name.",
    }),
  }),
  moveLine
);

export const move = defineFunction({
  title: "Move a conversation (not offered)",
  approvalDescribe: describeId({ id: "chat-history::move" }),
  description: `Moves a conversation into a project ${NOT_YET}`,
  error: asks,
  guard: write,
  id: "chat-history::move",
  input: moving.input,
  // Whoever shares the project can read what is moved into it.
  onBehalf: "sends",
  output: ActionResult,
  refuses: REFUSES,
});
export const describeMove = describeContract({
  ...move,
  input: moving.described,
});

export const archive = defineFunction({
  title: "Archive a conversation (not offered)",
  description: `Archives a conversation ${NOT_YET}`,
  error: NeedsAnotherRoute,
  guard: write,
  id: "chat-history::archive",
  input: takesOnly(Schema.Struct(Target)),
  onBehalf: "nobody_else",
  output: ActionResult,
  refuses: REFUSES,
});

export const unarchive = defineFunction({
  title: "Unarchive a conversation (not offered)",
  description: `Takes a conversation out of the archive ${NOT_YET}`,
  error: NeedsAnotherRoute,
  guard: write,
  id: "chat-history::unarchive",
  input: takesOnly(Schema.Struct(Target)),
  onBehalf: "nobody_else",
  output: ActionResult,
  refuses: REFUSES,
});

/** The input of remove, and the line the person would read. */
export const deleting = asked(Schema.Struct(NamedTarget), deleteLine);

export const remove = defineFunction({
  title: "Delete a conversation (not offered)",
  approvalDescribe: describeId({ id: "chat-history::delete" }),
  description: `Deletes a conversation ${NOT_YET} To remove it from this index only, use chat-history::forget.`,
  error: asks,
  guard: write,
  id: "chat-history::delete",
  input: deleting.input,
  // Its shared link stops working for everyone who has it.
  onBehalf: "sends",
  output: ActionResult,
  refuses: REFUSES,
});
export const describeDelete = describeContract({
  ...remove,
  input: deleting.described,
});

/** The input of share, and the line the person would read. */
export const sharing = asked(Schema.Struct(NamedTarget), shareLine);

export const share = defineFunction({
  title: "Share a conversation (not offered)",
  approvalDescribe: describeId({ id: "chat-history::share" }),
  description: `Makes a share link for a conversation, which anyone holding the link can open, ${NOT_YET}`,
  error: asks,
  guard: write,
  id: "chat-history::share",
  input: sharing.input,
  onBehalf: "sends",
  output: ActionResult,
  refuses: REFUSES,
});
export const describeShare = describeContract({
  ...share,
  input: sharing.described,
});

/** The input of unshare, and the line the person would read. */
export const unsharing = asked(Schema.Struct(NamedTarget), unshareLine);

export const unshare = defineFunction({
  title: "Unshare a conversation (not offered)",
  approvalDescribe: describeId({ id: "chat-history::unshare" }),
  description: `Removes a conversation's share link ${NOT_YET}`,
  error: asks,
  guard: write,
  id: "chat-history::unshare",
  input: unsharing.input,
  // The link stops working for everyone who has it.
  onBehalf: "sends",
  output: ActionResult,
  refuses: REFUSES,
});
export const describeUnshare = describeContract({
  ...unshare,
  input: unsharing.described,
});

export const sharedLinks = defineFunction({
  title: "List shared links (not offered)",
  description:
    "Lists every shared link of the account, with its conversation. Not possible yet: every source reads the assistant's data export, which does not hold them. It fails with NeedsAnotherRoute, naming the route that could.",
  error: NeedsAnotherRoute,
  id: "chat-history::shared-links",
  input: Schema.Struct(OnAccount),
  output: ActionResult,
  readOnly: true,
});

export const archiveAll = defineFunction({
  title: "Archive every conversation (not offered)",
  description: `Archives every conversation of the account ${NOT_YET}`,
  error: NeedsAnotherRoute,
  guard: write,
  id: "chat-history::archive-all",
  input: takesOnly(Schema.Struct(OnAccount)),
  output: ActionResult,
});

/** The input of deleteAll, and the line the person would read. */
export const deletingAll = asked(Schema.Struct(OnAccount), deleteAllLine);

export const deleteAll = defineFunction({
  title: "Delete every conversation (not offered)",
  approvalDescribe: describeId({ id: "chat-history::delete-all" }),
  description: `Deletes every conversation of the account ${NOT_YET} To empty this index only, use chat-history::forget-all.`,
  error: asks,
  guard: write,
  id: "chat-history::delete-all",
  input: deletingAll.input,
  // Every shared link stops working for everyone who has it.
  onBehalf: "sends",
  output: ActionResult,
  refuses: REFUSES,
});
export const describeDeleteAll = describeContract({
  ...deleteAll,
  input: deletingAll.described,
});
