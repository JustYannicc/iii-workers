/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Account operations take
// `account`, the name of a connected AWS sign-in (an IAM Identity Center access portal); the AWS
// account and role a call acts in are `aws_account` / `aws_account_id` and `role`.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { CallResult } from "./approval-contracts.ts";
import { NotPossible } from "./refusals.ts";
import {
  AwsAccount,
  AwsAccountId,
  ConnectNotReady,
  ServiceUnavailable,
  CredentialInArguments,
  Failure,
  McpError,
  Ran,
  RoleName,
  signIn as account,
  Target,
  reads,
  writes,
} from "./shapes.ts";

export {
  AccountNotFound,
  AnswerTooLarge,
  AwsAccount,
  AwsRefused,
  ChooseTarget,
  ConnectNotReady,
  CredentialInArguments,
  Failure,
  McpError,
  Ran,
  ServiceUnavailable,
  SignInRequired,
  Target,
} from "./shapes.ts";
export { NotOffered, NotPossible } from "./refusals.ts";
export {
  accountClose,
  billingAccess,
  paymentMethodsChange,
  rootManage,
  supportPlan,
} from "./console-only.ts";
export {
  applicationsList,
  consoleOpen,
  credentialsGet,
  download,
  mfaRegister,
  upload,
} from "./refusals.ts";
export {
  Approval,
  CallResult,
  describeRunScript,
  runScript,
} from "./approval-contracts.ts";
export { NeedsPersonApproval } from "person-approval/contract";

/** The sign-in's accounts as a person sees them. */
export const Accounts = Schema.Struct({
  accounts: Schema.Array(AwsAccount),
  default: Schema.NullOr(Target).annotate({
    description:
      "The account and role aws::tasks::get uses when a call names none. Scripts never use it.",
  }),
  refreshed_at: Schema.NullOr(Schema.String).annotate({
    description: "When the accounts and roles were last read from AWS.",
  }),
  sign_in: Schema.String.annotate({
    description: "The connected sign-in they belong to.",
  }),
});
export type Accounts = typeof Accounts.Type;

const awsAccount = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The AWS account, by its twelve-digit id or its name. Leave out to use the saved default.",
  })
);
const role = Schema.optionalKey(RoleName);

/** Arguments as AWS's MCP server's tool takes them. */
const Arguments = Schema.Record(Schema.String, Schema.Json).annotate({
  description:
    "The tool's arguments, as AWS's managed MCP server describes the tool. Never a credential: the call runs as the chosen role.",
});

export const listAccounts = defineFunction({
  title: "List AWS accounts",
  ...reads,
  description:
    "Lists the AWS accounts a sign-in may use, with the roles assigned in each, which are marked as production, and the default. Read from what was saved; the first call reads AWS.",
  error: Failure,
  id: "aws::accounts::list",
  input: Schema.Struct({ account }),
  output: Accounts,
});

// It writes the saved listing and raises aws::on-accounts-changed, though it changes nothing in AWS.
export const refreshAccounts = defineFunction({
  title: "Refresh the list of accounts",
  ...writes,
  description:
    "Reads the AWS accounts and roles assigned to a sign-in again from AWS, for when access changed. Production marks and the default are kept, unless another sign-in has taken the name since.",
  error: Failure,
  id: "aws::accounts::refresh",
  input: Schema.Struct({ account }),
  output: Accounts,
  // Changes only this worker's own record of the sign-in; reaches nobody in AWS.
  onBehalf: "nobody_else",
});

export const setDefault = defineFunction({
  title: "Choose the default account",
  ...writes,
  description:
    "Saves an AWS account and role as the default for calls that name none, or clears it when both are left out. Only reads use it.",
  error: Failure,
  id: "aws::default::set",
  input: Schema.Struct({ account, aws_account: awsAccount, role }),
  output: Accounts,
  // Changes only this worker's own record of the sign-in; reaches nobody in AWS.
  onBehalf: "nobody_else",
});

export const setProduction = defineFunction({
  title: "Mark an account as production",
  ...writes,
  description:
    "Marks an AWS account as production or not, by its id, so a rename keeps the mark. Every approval shows the mark.",
  error: Failure,
  id: "aws::production::set",
  input: Schema.Struct({
    account,
    aws_account_id: AwsAccountId,
    production: Schema.Boolean,
  }),
  output: Accounts,
  // Changes only this worker's own record of the sign-in; reaches nobody in AWS.
  onBehalf: "nobody_else",
});

export const checkAccess = defineFunction({
  title: "Check access to an account",
  ...reads,
  description:
    "Opens a session with AWS's managed MCP server as exactly this AWS account and role, never the default, and lists its tools: whether AWS accepts the role. Runs nothing.",
  error: Schema.Union([Failure, McpError]),
  id: "aws::access::check",
  input: Schema.Struct({ account, aws_account: Schema.String, role: RoleName }),
  output: Schema.Struct({
    ran: Ran,
    text: Schema.Array(Schema.String),
    works: Schema.Boolean,
  }),
});

export const getTasks = defineFunction({
  title: "Check a running task",
  ...reads,
  description:
    "AWS's aws___get_tasks on its managed MCP server: the status of a long-running script started through aws___run_script, as the AWS account and role that script ran as (or the saved default). `arguments` are the tool's, such as the task id the script's answer gave. Reads only.",
  error: Schema.Union([Failure, McpError, CredentialInArguments]),
  id: "aws::tasks::get",
  input: Schema.Struct({
    account,
    arguments: Arguments,
    aws_account: awsAccount,
    role,
  }),
  output: CallResult,
});

export const signIn = defineFunction({
  title: "Get a sign-in link",
  ...reads,
  description:
    "The link a person opens to sign in to AWS through their IAM Identity Center access portal, or to sign in again; connect keeps the sign-in. method oauth (AWS's own OAuth sign-in to its MCP server) always fails with NotPossible, saying why.",
  error: Schema.Union([Failure, NotPossible]),
  id: "aws::sign-in",
  input: Schema.Struct({
    account,
    method: Schema.optionalKey(
      Schema.Literals(["identity_center", "oauth"]).annotate({
        description: "identity_center unless given.",
      })
    ),
  }),
  output: Schema.Struct({ account: Schema.String, url: Schema.String }),
});

export const portalSite = {
  example: "example.awsapps.com",
  kind: "host",
  // Connect takes the start URL as pasted (https://d-…awsapps.com/start, or a regional portal
  // whose address names its region) and keeps the portal by its host.
  name: "Address of your AWS access portal",
  region: "Region (leave it empty when the address names one)",
} as const;

const deviceErrors = Schema.Union([ConnectNotReady, ServiceUnavailable]);

export const startSignIn = defineFunction({
  callers: "app",
  description:
    "Start IAM Identity Center sign-in from the AWS console page and show AWS's code.",
  error: deviceErrors,
  id: "aws::sign-in::start",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    again: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Renew the named sign-in only. Refuse if the account is gone or no longer uses this service.",
      })
    ),
    region: Schema.optionalKey(Schema.String),
    start_url: Schema.String,
  }),
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    account: Schema.String,
    attempt: Schema.String,
    code: Schema.String,
    expires_at: Schema.String,
    link: Schema.String,
  }),
  visibility: ["app"],
});

export const signInState = defineFunction({
  callers: "app",
  description: "Follow a sign-in started on the AWS console page.",
  error: deviceErrors,
  id: "aws::sign-in::state",
  input: Schema.Struct({ attempt: Schema.String }),
  observable: false,
  output: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    reason: Schema.optionalKey(Schema.String),
    state: Schema.Literals(["waiting", "connected", "failed", "over"]),
  }),
  readOnly: true,
  visibility: ["app"],
});

const RoleChange = Schema.Struct({
  account_id: AwsAccountId,
  added: Schema.Array(RoleName),
  removed: Schema.Array(RoleName),
});

export const onAccountsChanged = defineFunction({
  description:
    "Raised when AWS accounts or roles were assigned to a sign-in or taken away since the last look: by aws::accounts::refresh, the scheduled check, or a call that reads an account's roles again and finds them changed. At least once per change, while fewer than 50 wait to be raised. Only this worker calls it; observe it.",
  id: "aws::on-accounts-changed",
  input: Schema.Struct({
    accounts_added: Schema.Array(AwsAccountId),
    accounts_removed: Schema.Array(AwsAccountId),
    roles: Schema.Array(RoleChange),
    sign_in: Schema.String,
  }),
  output: Schema.Struct({
    accounts_added: Schema.Array(AwsAccountId),
    accounts_removed: Schema.Array(AwsAccountId),
    roles: Schema.Array(RoleChange),
    sign_in: Schema.String,
  }),
  private: true,
});
