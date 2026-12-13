// A script: the function that would run it through AWS's aws___run_script, which administers
// (`onBehalf: "administers"`) and refuses every call for now (person-approval's `refusing`), and
// the line a person would read beside it, saying where, as whom and in which Region.
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import { describeRunScript, runScript } from "./approval-contracts.ts";
import { summaryOf } from "./approvals.ts";
import { NotOffered } from "./refusals.ts";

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
