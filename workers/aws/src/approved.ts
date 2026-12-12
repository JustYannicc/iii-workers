// What runs only on a person's word: preparing a script's approval, then running it once through
// AWS's aws___run_script. The person's word is person-approval's: approval-gate's receipt for a
// person's allow of exactly this call, spent once (`requirePersonApproval`).
import * as Effect from "effect/Effect";
import type { JsonObject } from "effect/Schema";
import { implement } from "iii-effect";
import {
  implementDescription,
  requirePersonApproval,
  shownInFull,
} from "person-approval";

import { target } from "./accounts.ts";
import {
  describeRunScript,
  prepareScript,
  runScript,
} from "./approval-contracts.ts";
import {
  hiddenIn,
  offer,
  stillAsApproved,
  summaryOf,
  useOnce,
} from "./approvals.ts";
import { refuseCredentials } from "./credentials.ts";
import { TOOLS } from "./mcp.ts";
import { runTool } from "./run.ts";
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
 * Everything a run checks before AWS is asked, in order: no credential and no hidden character in
 * the script (an approval in state may not be one this worker offered); a person allowed this very
 * call, which spends the gate's receipt; the account and role are still as it shows (the role read
 * again from AWS, the name and mark from what is saved); and, last, the approval is this
 * function's, unused, in time and unchanged, and is used up. A check that fails before the receipt
 * leaves it for the person's call.
 */
export const runScriptLive = implement(runScript, (approval) =>
  Effect.gen(function* running() {
    yield* refuseCredentials(approval.arguments);
    yield* visible(approval.arguments);
    yield* requirePersonApproval(runScript);
    const ran = yield* target(approval.account, {
      aws_account_id: approval.aws_account_id,
      role: approval.role,
    });
    yield* stillAsApproved(approval, ran);
    const { identity } = yield* signInOf(approval.account);
    yield* useOnce(runScript.id, approval, identity);
    yield* note({ approved: approval.quote });
    return yield* runTool(
      ran,
      TOOLS.script,
      approval.arguments,
      approval.region
    );
  })
);
