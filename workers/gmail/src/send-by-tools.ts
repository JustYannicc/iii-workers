// A draft looked at and sent through Google's own tools instead of Gmail's API: both or neither, so
// that nothing on this way asks the API. It is what sendApproved is given where the account's agents
// use the tools (connect/tools, onItsWay).
//
// What Google shows of a draft here is less than what a person approves: not its reply address, not
// its other headers, not its files. So a draft approved by what it says is not sent this way at all;
// one approved by its message's id, which is another after every change, is.
import { ServiceRefused } from "connect/service";
import { byRoute, Route } from "connect/tools";
import { Effect, Schema } from "effect";

import { heldTo, NotShownWhole } from "./asks.ts";
import { DraftNotFound } from "./compose-contracts.ts";
import type { DraftOf, Look, SendResult, Way } from "./send-approved.ts";
import type { Approved } from "./sendable-now.ts";
import { gmailTools } from "./tools.ts";

const Shown = Schema.Struct({ messageId: Schema.optionalKey(Schema.String) });

/** Whether Gmail's tool itself says that there is no such draft: a 404 without its code says less. */
export const saysGone = (why: { readonly _tag: string }): boolean =>
  why instanceof ServiceRefused &&
  why.status === 404 &&
  why.code === "NOT_FOUND";

/** The draft, as far as which message it holds now. */
const shownByTools = ({ account, id }: DraftOf) =>
  gmailTools
    .callTool(
      "get_draft",
      // The least there is to ask for: no subject and no text.
      {
        account,
        arguments: { draftId: id, messageFormat: "METADATA_ONLY" },
        // It is held against what a person approved right before the send.
        fresh: true,
      },
      Shown
    )
    .pipe(
      Effect.mapError((why) =>
        saysGone(why) ? new DraftNotFound({ id }) : why
      )
    );

const notShown = (id: string) => Effect.fail(new NotShownWhole({ id }));

/** Refuses a draft approved by what it says, on the way where nobody can hold it to that. */
export const comparable = (id: string) =>
  byRoute({ api: () => Effect.void, tools: () => notShown(id) });

const lookByTools = Effect.fnUntraced(function* lookByTools(
  draft: DraftOf,
  approved: Approved
) {
  if ("sendable" in approved) {
    return yield* notShown(draft.id);
  }
  const { messageId } = yield* shownByTools(draft);
  return yield* heldTo(
    "other_draft",
    messageId !== undefined && messageId === approved.message_id
  );
});

export const Sent = Schema.Struct({
  id: Schema.NonEmptyString,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  threadId: Schema.NonEmptyString,
});

/** https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/send_message */
const sendByTools = ({ account, id }: DraftOf) =>
  gmailTools
    .callTool("send_message", { account, arguments: { draftId: id } }, Sent)
    .pipe(
      Effect.match({
        onFailure: (why): SendResult => {
          // The kit says of each failure whether the mail may have gone out all the same.
          if ("may_have_run" in why && why.may_have_run) {
            return { result: "may_have_gone_out", why };
          }
          return saysGone(why)
            ? { result: "draft_gone" }
            : { result: "not_sent", why };
        },
        onSuccess: (message): SendResult => ({
          message: {
            id: message.id,
            label_ids: message.labelIds ?? [],
            thread_id: message.threadId,
          },
          result: "sent",
        }),
      })
    );

/** Both or neither: a look and a send that go two ways would ask the API on the tools' way. */
interface OfRoute {
  readonly look?: Look<
    Effect.Error<ReturnType<typeof lookByTools>>,
    Effect.Services<ReturnType<typeof lookByTools>>
  >;
  readonly way?: Way<Effect.Services<ReturnType<typeof sendByTools>>>;
}

/** How sendApproved looks and sends on the route this runs on: its own way, or both of these. */
export const onRoute = Route.pipe(
  Effect.map((route): OfRoute =>
    route === "tools" ? { look: lookByTools, way: sendByTools } : {}
  )
);

/** Looks whether a draft is still there, on the route this runs on: DraftNotFound when it is not. */
export const stillThere = <A, E, R>(
  draft: DraftOf,
  byApi: () => Effect.Effect<A, E, R>
) => byRoute({ api: byApi, tools: () => shownByTools(draft) });
