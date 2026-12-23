/* oxlint-disable max-classes-per-file -- the worker's own failures live together, one tagged class each. */
// The worker's own failures beside connect's. None says a person's words: a failure ends up in
// traces, and the caller has them.
import { Id } from "connect/service";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";

import { AsksFirst } from "./asks-first.ts";
import { service } from "./service.ts";

const What = Schema.Literals([
  "attachment",
  "board",
  "card",
  "checklist",
  "checklist item",
  "comment",
  "label",
  "list",
  "member",
  "workspace",
]);

/** Why a thing is not the one a call names. */
const WHY = {
  not_on_board: "is not on the board, so it cannot be given anything there",
  not_found:
    "was not found where this call says it is. For a comment, only the newest 1000 on the card are read",
  other_audience:
    "is seen by others than this call says: anyone, its whole Workspace, or its members alone",
  other_board:
    "is not on the board this call says, or is on the same one when it says another",
  reads_otherwise: "reads otherwise than this call says",
} as const;

/**
 * A call the person approved names something other than what its id points to, or a thing on
 * another card or board than they read. Nothing was changed.
 */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    id: Schema.String,
    reason: Schema.Literals([
      "not_found",
      "not_on_board",
      "other_audience",
      "other_board",
      "reads_otherwise",
    ]).annotate({
      description:
        "reads_otherwise: its words are not the ones given. other_board: it is on another board than the call says. other_audience: the board is seen by others than to_public_board and to_workspace_board say. not_found: it is not on the card given, or not among the comments read. not_on_board: the member is not one of the board's.",
    }),
    what: What,
  }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${this.id} ${WHY[this.reason]}. Read it again and ask with what it says now.`;
  }
}

/** Trello took a change, and its answer does not show what was asked. It was sent. */
export class NotAsAsked extends Schema.TaggedError<NotAsAsked>()("NotAsAsked", {
  fields: Schema.Array(Schema.String).annotate({
    description:
      "What the answer shows otherwise than asked, or not at all, by name.",
  }),
  id: Schema.String,
  made: Schema.Boolean.annotate({
    description:
      "true when the thing with this id is new and exists now: do not make it again.",
  }),
  what: What,
}) {
  override get message() {
    if (this.made) {
      return `The ${this.what} was made and exists now, with the id ${this.id}, but Trello's answer does not show the ${this.fields.join(" and ")} that was asked for. Do not make it again: look at it, and change or remove it.`;
    }
    return `The change was sent, but Trello's answer for the ${this.what} ${this.id} does not show the ${this.fields.join(" and ")} that was asked for. Look at it before trying again.`;
  }
}

/** Reopening or moving the board could make its guests billable, or take them off it. */
export class GuestsAffected extends Schema.TaggedError<GuestsAffected>()(
  "GuestsAffected",
  {
    board_id: Schema.String,
    reason: Schema.Literals(["guests_found", "cannot_tell"]),
  }
) {
  override get message() {
    const found =
      this.reason === "guests_found"
        ? "Trello says the board has guests whom this would make billable in the Workspace"
        : "Trello did not say clearly whether this would make guests of the board billable in the Workspace";
    return `Nothing was changed: ${found}. When a Workspace admin does it, the Workspace pays for them; when anyone else does, they are taken off the board. The person decides that in Trello.`;
  }
}

/** Who was invited is on the board already: inviting them again would change their role. */
export class AlreadyOnBoard extends Schema.TaggedError<AlreadyOnBoard>()(
  "AlreadyOnBoard",
  { board_id: Schema.String, role: Schema.String }
) {
  override get message() {
    return `Nothing was sent: they are on the board ${this.board_id} already, as ${this.role}, and an invitation would only change that. The person changes a role in Trello.`;
  }
}

/** A board seen by its whole Workspace has to be in one. */
export class NoWorkspace extends Schema.TaggedError<NoWorkspace>()(
  "NoWorkspace",
  { board_id: Id }
) {
  override get message() {
    return `Nothing was changed: the board ${this.board_id} is in no Workspace, so it cannot be seen by its whole Workspace. trello::boards::move puts it in one.`;
  }
}

/** What a change that runs without asking can fail with, its answer held to what was asked. */
export const RunFailure = Schema.Union([service.Failure, NotAsAsked]);

/** The same for one that leaves some of it to a function that asks. */
export const RunsOrAsks = Schema.Union([RunFailure, AsksFirst]);

/** What a function that asks the person can fail with. */
export const SendFailure = Schema.Union([
  service.Failure,
  NeedsPersonApproval,
  NotWhatWasApproved,
]);

/** The same for one whose answer is held to what was asked. */
export const ChangeFailure = Schema.Union([SendFailure, NotAsAsked]);
