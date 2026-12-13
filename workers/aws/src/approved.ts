// A script: preparing its approval, which says in words where, as whom and in which Region it would
// run, and the function that would run it through AWS's aws___run_script, which administers
// (`onBehalf: "administers"`) and refuses every call for now (person-approval's `refusing`).
import * as Effect from "effect/Effect";
import type { JsonObject } from "effect/Schema";
import { implement } from "iii-effect";
import { implementDescription, refusing, shownInFull } from "person-approval";

import { target } from "./accounts.ts";
import {
  describeRunScript,
  prepareScript,
  runScript,
} from "./approval-contracts.ts";
import { hiddenIn, offer, summaryOf } from "./approvals.ts";
import { refuseCredentials } from "./credentials.ts";
import { NotOffered } from "./refusals.ts";
import { note, signInOf } from "./send.ts";
import { HiddenCharacters, NotShownWhole } from "./shapes.ts";

/** A character the person approving could not see, or that reorders what they read, is refused. */
const visible = (args: JsonObject) => {
  const hidden = hiddenIn(args);
  return hidden === undefined
    ? Effect.void
    : Effect.fail(new HiddenCharacters({ code_point: hidden }));
};

/** The longest string approval-gate's card shows whole. */
const SHOWN_CHARACTERS = 256;

/**
 * Arguments approval-gate would not show a person whole are refused before an approval is offered:
 * the person could not see what they would allow. A run checks the same (requirePersonApproval),
 * with the arguments one level down, inside the approval, as here.
 */
const shownWhole = (args: JsonObject) =>
  shownInFull({ arguments: args })
    ? Effect.void
    : Effect.fail(new NotShownWhole({ most: SHOWN_CHARACTERS }));

export const prepareScriptLive = implement(
  prepareScript,
  ({ account, arguments: args, aws_account, region, role }) =>
    refuseCredentials(args).pipe(
      Effect.andThen(shownWhole(args)),
      Effect.andThen(visible(args)),
      Effect.andThen(target(account, { aws_account, role })),
      Effect.flatMap((ran) =>
        signInOf(ran.sign_in).pipe(
          Effect.flatMap(({ identity }) =>
            offer({
              arguments: args,
              functionId: runScript.id,
              identity,
              ran,
              region,
            })
          )
        )
      ),
      Effect.tap((prepared) => note({ prepared: prepared.approval.quote }))
    )
);

/** The line approval-gate shows a person with a held run: where, as whom, in which Region, the script. */
export const describeRunScriptLive = implementDescription(
  describeRunScript,
  summaryOf
);

/**
 * A script administers: it runs arbitrary code with the account's rights, which no approval of one
 * call bounds. It refuses every call, asking nobody and reaching nothing, until a decider's own
 * call can be told apart from one an agent released.
 */
export const runScriptLive = implement(
  runScript,
  refusing(
    runScript,
    () =>
      new NotOffered({
        capability: "Running a script in AWS",
        reason:
          "a script does anything the role may in the account, so no approval of one call says what the person agrees to; it is never run for an agent.",
        route:
          "a call the person makes themselves, which iii cannot yet tell apart from one an agent released; until then the person runs it in AWS (CloudShell, the CLI or the console) as the role.",
      })
  )
);
