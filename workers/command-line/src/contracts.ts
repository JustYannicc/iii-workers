/* oxlint-disable max-classes-per-file, no-redeclare -- the worker's typed failures, one tagged class each; a schema and its type share a name. */
// What the worker offers: vendors' own command-line tools, run as an account the person already
// connected. A tool never holds the sign-in, so nothing here can hand one out.
import {
  AccountNotFound,
  ServiceUnavailable,
  SignInRequired,
} from "connect/service-contract";
import { workerTools } from "connect/worker-tools";
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

export {
  AccountNotFound,
  ServiceUnavailable,
  SignInRequired,
} from "connect/service-contract";
export { NeedsPersonApproval } from "person-approval/contract";

/** The tools in the image that this worker runs itself. */
export const RUNNABLE = ["glab", "npm", "pscale", "vercel"] as const;

export const ToolName = Schema.Literals(RUNNABLE).annotate({
  description:
    "The tool: glab (GitLab), npm (the npm registry), pscale (PlanetScale) or vercel (Vercel).",
});
export type ToolName = typeof ToolName.Type;

/** The machine is not set up to run tools, or a run could not start or end. */
export class ToolNotRun extends Schema.TaggedError<ToolNotRun>()("ToolNotRun", {
  reason: Schema.Literals([
    "not_set_up",
    "not_listed",
    "not_offered",
    "broke_off",
    "too_long",
  ]),
  tool: Schema.String,
}) {
  override get message() {
    if (this.reason === "not_offered") {
      return `${this.tool} was not started: this command is not offered. Begin with one of the tool's own commands, not with an option; npm's commands that install or run packages are left out.`;
    }
    const why = {
      broke_off: "it stopped before it finished",
      not_listed:
        "this engine does not let command-line send for its service (connect's CONNECT_SENDERS)",
      not_set_up:
        "this machine has no container program or no image for it (the worker's README, Install)",
      too_long: "it took longer than the setting Longest run allows",
    }[this.reason];
    return `${this.tool} gave no result: ${why}. Requests it already sent may have taken effect.`;
  }
}

const Failure = Schema.Union([
  AccountNotFound,
  ServiceUnavailable,
  SignInRequired,
  ToolNotRun,
]);

/** Most arguments of one command, and the longest of them. */
const MOST_ARGUMENTS = 60;
const LONGEST_ARGUMENT = 4000;

const AccountName = Schema.String.check(Schema.isMinLength(1)).annotate({
  description:
    "The connected account of the tool's service, by its name on Connections; command-line::tools::list has the names.",
});

const Command = Schema.Struct({
  account: Schema.optionalKey(
    AccountName.annotate({
      description:
        "The connected account of the tool's service, by its name on Connections. Without it, the default account.",
    })
  ),
  args: Schema.Array(Schema.String.check(Schema.isMaxLength(LONGEST_ARGUMENT)))
    .check(Schema.isMinLength(1), Schema.isMaxLength(MOST_ARGUMENTS))
    .annotate({
      description:
        'The arguments after the tool\'s name, one per entry and without shell quoting, such as ["project", "ls"]. Never a password, key or token: the tool is signed in already.',
    }),
  tool: ToolName,
});

const Result = Schema.Struct({
  account: Schema.String.annotate({
    description: "The account the tool ran as.",
  }),
  altered: Schema.Boolean.annotate({
    description:
      "Whether iii blanked something in an answer before the tool got it, such as a field that holds a credential. It reads [withheld] there: never write that back as the value.",
  }),
  cut: Schema.Boolean.annotate({
    description: "Whether some of the output was left out for its length.",
  }),
  exit_code: Schema.Int.annotate({
    description: "The tool's own exit code: 0 when it says it worked.",
  }),
  stderr: Schema.String,
  stdout: Schema.String,
  stopped: Schema.Array(
    Schema.Struct({
      method: Schema.String,
      why: Schema.Literals([
        "would_change",
        "not_open",
        "not_passed",
        "too_large",
        "led_away",
        "redirected",
        "altered",
      ]),
    })
  ).annotate({
    description:
      "Requests of the tool that did not go through: would_change (a change, in a run that only reads: use command-line::run), not_open (an address or a change this worker has not opened to tools), not_passed (a form of request this worker cannot pass on), none of them sent; too_large (sent, but its answer is larger than iii passes on); led_away (sent, but the service wanted it at another address, where iii does not send it: not carried out); redirected (a change that was sent and may have been made, answered with another address: read what is there now); or altered (sent and answered, so a change is made, but the answer is a file or a text that iii could not hand on just as the service sent it).",
  }),
});

export const listTools = defineFunction({
  description:
    "Lists the command-line tools that work with the person's connected accounts, with the service and account of each and whether the tool itself last answered as it.",
  id: "command-line::tools::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    ready: Schema.Boolean.annotate({
      description: "Whether this machine can run the tools now.",
    }),
    tools: Schema.Array(
      Schema.Struct({
        accounts: Schema.Array(
          Schema.Struct({
            account: Schema.String,
            checked_at: Schema.optionalKey(Schema.String),
            works: Schema.optionalKey(
              Schema.Boolean.annotate({
                description: "Missing while the tool was never tried as it.",
              })
            ),
          })
        ),
        service: Schema.String,
        tool: Schema.String,
      })
    ),
  }),
  readOnly: true,
});

export const read = defineFunction({
  description:
    "Runs one command of a command-line tool that only reads, as a connected account, and returns what it printed. A request that would change something is stopped, whatever the command is called.",
  error: Failure,
  id: "command-line::read",
  input: Command,
  output: Result,
  readOnly: true,
});

const RUN = "command-line::run";

export const run = defineFunction({
  approvalDescribe: describeId({ id: RUN }),
  description:
    "Runs one command of a command-line tool that may change something, as a connected account. It acts in the person's name, so it runs only after the person approves exactly this command.",
  error: Schema.Union([...Failure.members, NeedsPersonApproval]),
  id: RUN,
  // Named, so that the person approves the account too, whatever becomes the default meanwhile.
  input: Schema.Struct({ ...Command.fields, account: AccountName }),
  onBehalf: "sends",
  output: Result,
});

/** What the person approving a command reads. It changes nothing. */
export const describeRun = describeContract(run);

export const checkTools = defineFunction({
  description:
    "Tries the tools as each connected account, so the lists say what works. It runs at start, on a timer and when connect says an account changed (it observes connect::accounts::on-changed); agents do not call it.",
  id: "command-line::check",
  input: Schema.Struct({
    input: Schema.optionalKey(
      Schema.Struct({ service: Schema.String }).annotate({
        description: "What connect said changed; without it, every tool.",
      })
    ),
  }),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({ tried: Schema.Int }),
});

/** What connect asks for an account's line on the Connections page. */
export const toolsInUse = workerTools("command-line");
