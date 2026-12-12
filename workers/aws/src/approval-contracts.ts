/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What runs only on a person's word: a script. It is prepared first: the worker works out exactly
// what would run (sign-in, account, its name and production mark, role, Region, the script) and
// offers it as an approval, kept in iii's state. The function that runs it takes that approval,
// unchanged, as its whole input, so the call a person sees in iii's approval-gate shows exactly
// it, the script whole, with a line from its describe function saying where, as whom and in which
// Region (person-approval).
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";

import {
  AccountLabel,
  AwsAccountId,
  AwsRegion,
  CredentialInArguments,
  Failure,
  McpError,
  HiddenCharacters,
  NotAsApproved,
  NotShownWhole,
  QuoteGone,
  Ran,
  RoleName,
  reads,
  signIn as account,
  writes,
} from "./shapes.ts";

/** Preparing changes nothing in AWS: it keeps an approval for a person to look at. */
const prepares = reads;
const runs = writes;

/** Arguments as AWS's MCP server's tool takes them. */
export const Arguments = Schema.Record(Schema.String, Schema.Json).annotate({
  description:
    "The tool's arguments, as AWS's managed MCP server describes the tool. Never a credential: the call runs as the chosen role.",
});

/** Exactly what a person approves, as offered and as given back. */
export const Approval = Schema.Struct({
  account: AccountLabel.annotate({
    description: "The connected AWS sign-in it runs through.",
  }),
  account_name: Schema.String,
  arguments: Arguments,
  aws_account_id: AwsAccountId,
  expires: Schema.String.annotate({
    description:
      "When the approval lapses (approval_minutes after it was prepared).",
  }),
  production: Schema.Boolean.annotate({
    description: "Whether the account is marked as production.",
  }),
  quote: Schema.String.annotate({
    description: "The approval's id; it can be used once.",
  }),
  region: AwsRegion,
  role: RoleName,
});
export type Approval = typeof Approval.Type;

/** An approval as prepare offers it, with the line the person reads beside it. */
export const Prepared = Schema.Struct({
  approval: Approval.annotate({
    description: "Pass this to aws::script::run unchanged.",
  }),
  summary: Schema.String.annotate({
    description:
      "Where and as whom it runs, in words; approval-gate shows the same line with the held call.",
  }),
});

/** Where a prepared call runs: named by id or name; no default ever fills it. */
const Where = {
  account,
  arguments: Arguments,
  aws_account: Schema.String.annotate({
    description:
      "The AWS account, by its twelve-digit id or its name. Required: a default never fills it.",
  }),
  region: AwsRegion,
  role: RoleName,
};

const PrepareFailure = Schema.Union([
  Failure,
  CredentialInArguments,
  NotShownWhole,
  HiddenCharacters,
]);
const RunFailure = Schema.Union([
  Failure,
  McpError,
  NotAsApproved,
  NeedsPersonApproval,
  QuoteGone,
  CredentialInArguments,
  HiddenCharacters,
]);

/** What a tool call ran as, and what AWS answered. */
export const CallResult = Schema.Struct({
  is_error: Schema.Boolean.annotate({
    description: "Whether the tool itself failed; its words are in text.",
  }),
  other_content: Schema.Int.annotate({
    description: "How many parts of the answer were not text, such as images.",
  }),
  ran: Ran,
  structured: Schema.optionalKey(
    Schema.Json.annotate({
      description: "The tool's structured answer, when it gave one.",
    })
  ),
  text: Schema.Array(Schema.String),
});
export type CallResult = typeof CallResult.Type;

export const prepareScript = defineFunction({
  ...prepares,
  description:
    "Prepares AWS's aws___run_script as an AWS account and role: works out exactly what would run and offers it as an approval, with a line saying where and as whom. Arguments approval-gate would not show a person whole (a string over 256 characters, a value under a name it hides), or holding a character they cannot see, are refused. Pass `approval` to aws::script::run unchanged.",
  error: PrepareFailure,
  id: "aws::script::prepare",
  input: Schema.Struct(Where),
  output: Prepared,
});

const RUN_SCRIPT = "aws::script::run";

export const runScript = defineFunction({
  ...runs,
  approvalDescribe: describeId({ id: RUN_SCRIPT }),
  description:
    "Runs a script prepared by aws::script::prepare, given back unchanged. It runs only when a person allowed this very call in iii's approval-gate, once, and only if nothing it shows has changed since; anything else is refused before AWS is asked.",
  error: RunFailure,
  id: RUN_SCRIPT,
  input: Approval,
  // A script does whatever the role may in the organization's account, billed to it: it acts in the
  // person's name, so it runs only on their approval of exactly this call (person-approval).
  onBehalf: "spends",
  output: CallResult,
});

/** The line approval-gate shows a person with a held aws::script::run. */
export const describeRunScript = describeContract(runScript);
