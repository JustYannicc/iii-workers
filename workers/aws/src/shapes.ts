/* oxlint-disable max-classes-per-file, no-redeclare -- the failures are one-line tagged classes callers import from one place; a schema and its type share a name. */
// The words every function shares: the sign-in (connect's account), the AWS account and role a
// call acts in, and the failures a caller acts on.
import * as Schema from "effect/Schema";

/**
 * A connected sign-in's name, as connect names accounts. Written here rather than imported, with
 * connect's failures below, so the console page can load these contracts without connect's.
 */
export const AccountLabel = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)
).annotate({
  description:
    "The account's name, such as personal or work: lowercase letters, digits and dashes.",
});

/** No sign-in by that name, or no default among several. Carries the link to connect one. */
export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()(
  "AccountNotFound",
  {
    account: Schema.optionalKey(Schema.String),
    available: Schema.Array(Schema.String),
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {
  override get message() {
    const have = this.available.join(", ");
    if (this.account !== undefined) {
      return `No ${this.service} account is called ${this.account}.${have === "" ? "" : ` Connected: ${have}.`} To connect it, open ${this.sign_in_url}`;
    }
    return have === ""
      ? `No ${this.service} account is connected. To connect one, open ${this.sign_in_url}`
      : `No ${this.service} account is the default, so name one: ${have}.`;
  }
}

/** The sign-in needs a person to sign in again; the link goes to them. */
export class SignInRequired extends Schema.TaggedError<SignInRequired>()(
  "SignInRequired",
  {
    account: Schema.String,
    reason: Schema.String,
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {
  override get message() {
    return `The ${this.service} account ${this.account} needs a person to sign in again: ${this.reason} Open ${this.sign_in_url}`;
  }
}

/** AWS, connect or a stock worker could not be reached, or gave no answer. */
export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  { reason: Schema.String, service: Schema.String }
) {
  override get message() {
    return `${this.service} could not be reached: ${this.reason}`;
  }
}

/** An answer larger than connect hands on. The request was sent and may have taken effect. */
export class AnswerTooLarge extends Schema.TaggedError<AnswerTooLarge>()(
  "AnswerTooLarge",
  { bytes: Schema.Int, most: Schema.Int, service: Schema.String }
) {
  override get message() {
    return `${this.service}'s answer is ${this.bytes} bytes, more than the ${this.most} connect hands on. The request was sent and may have taken effect.`;
  }
}

/** Which connected Identity Center sign-in to use: connect's account name, such as work. */
export const signIn = Schema.optionalKey(
  AccountLabel.annotate({
    description:
      "Which connected AWS sign-in (an IAM Identity Center access portal) to use, such as work. Leave out for the default one.",
  })
);

/** An AWS account's twelve-digit id: stable when the account is renamed. */
export const AwsAccountId = Schema.String.check(
  Schema.isPattern(/^\d{12}$/u)
).annotate({ description: "An AWS account's twelve-digit id." });

/**
 * An AWS Region, such as eu-central-1: where a script's AWS calls go unless it names another
 * (`AWS_REGION`, which AWS's MCP server takes as the default Region for a call).
 */
export const AwsRegion = Schema.String.check(
  Schema.isPattern(/^[a-z]{2}(?:-[a-z]+)+-\d$/u)
).annotate({
  description:
    "The AWS Region the script acts in by default, such as eu-central-1. A script can still name another Region in a call; the person sees this one.",
});

/** A role name as Identity Center assigns it (a permission set's name). */
export const RoleName = Schema.String.check(
  Schema.isPattern(/^[\w+=,.@-]{1,128}$/u)
).annotate({
  description:
    "A role assigned to you in that account, as the access portal names it, such as ReadOnly.",
});

/** One AWS account assigned to the sign-in, with its roles and its production mark. */
export const AwsAccount = Schema.Struct({
  account_id: AwsAccountId,
  account_name: Schema.String,
  production: Schema.Boolean.annotate({
    description:
      "Whether it is marked as production. Marked by its id, so renaming the account keeps it; an account never marked follows the production_words setting.",
  }),
  roles: Schema.Array(RoleName),
});
export type AwsAccount = typeof AwsAccount.Type;

/** An account and role, as a default or the target of one call. */
export const Target = Schema.Struct({
  account_id: AwsAccountId,
  role: RoleName,
});
export type Target = typeof Target.Type;

/** What a call ran as: shown in every answer, and what an approval was given for. */
export const Ran = Schema.Struct({
  account_id: AwsAccountId,
  account_name: Schema.String,
  production: Schema.Boolean,
  role: RoleName,
  sign_in: Schema.String.annotate({
    description: "The connected sign-in the call used.",
  }),
});
export type Ran = typeof Ran.Type;

/**
 * The call named no account or role it can act in: none given and no default, an account not
 * assigned, a name two accounts share, a role no longer assigned. Nothing was signed or run in AWS.
 */
export class ChooseTarget extends Schema.TaggedError<ChooseTarget>()(
  "ChooseTarget",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/**
 * What a person approved is not what would run now: the call's fields differ from the approval it
 * offered, or the account's name, production mark or role changed in between. Nothing was sent to
 * AWS; prepare it again, so the person approves what is true.
 */
export class NotAsApproved extends Schema.TaggedError<NotAsApproved>()(
  "NotAsApproved",
  { changed: Schema.Array(Schema.String), quote: Schema.String }
) {
  override get message() {
    return `What approval ${this.quote} showed is not what would run now (${this.changed.join(", ")} changed). Nothing was signed or run in AWS; prepare it again and ask the person again.`;
  }
}

/** An approval this function never offered, one already used, or one past its time. */
export class QuoteGone extends Schema.TaggedError<QuoteGone>()("QuoteGone", {
  quote: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Approval ${this.quote} cannot be used: ${this.reason}. Nothing was signed or run in AWS; prepare it again.`;
  }
}

/**
 * The script's arguments hold more than approval-gate shows a person: a string over 256
 * characters, nesting deeper than 64, or a value under a name it hides as a credential. The
 * person could not see what they would allow. Nothing was prepared.
 */
export class NotShownWhole extends Schema.TaggedError<NotShownWhole>()(
  "NotShownWhole",
  { most: Schema.Int }
) {
  override get message() {
    return `The script's arguments hold more than approval-gate shows a person approving: a string over ${this.most} characters, nesting deeper than 64 levels, or a value under a name it hides as a credential (password, token, secret, auth and the like). Nothing was prepared or run in AWS; split it into shorter scripts and keep such names out.`;
  }
}

/**
 * The script holds a character a person cannot see, or one that turns text around, so what they
 * read is not what would run. Nothing was prepared or run.
 */
export class HiddenCharacters extends Schema.TaggedError<HiddenCharacters>()(
  "HiddenCharacters",
  { code_point: Schema.String }
) {
  override get message() {
    return `The script holds ${this.code_point}, a character a person approving cannot see or that reorders what they read. Nothing was prepared or run in AWS; write it without one.`;
  }
}

/** The arguments carry what looks like a credential. Nothing was signed or run in AWS. */
export class CredentialInArguments extends Schema.TaggedError<CredentialInArguments>()(
  "CredentialInArguments",
  { field: Schema.String }
) {
  override get message() {
    return `The arguments hold what looks like an AWS credential at ${this.field}. Nothing was sent: the call runs as the chosen role, and a key never travels in arguments.`;
  }
}

/** AWS refused the request or answered with something this worker cannot read. */
export class AwsRefused extends Schema.TaggedError<AwsRefused>()("AwsRefused", {
  reason: Schema.String,
  status: Schema.Int,
}) {
  override get message() {
    return `AWS answered HTTP ${this.status}: ${this.reason}`;
  }
}

/** AWS's MCP server answered the call with a protocol error, not a tool result. */
export class McpError extends Schema.TaggedError<McpError>()("McpError", {
  code: Schema.Int,
  reason: Schema.String,
}) {
  override get message() {
    return `AWS's MCP server refused the call (${this.code}): ${this.reason}`;
  }
}

/**
 * The engine's connect does not know AWS: one without an Identity Center sign-in refused the
 * description (README, "What connect does, and what it does not"). Nothing
 * was sent to AWS, and nothing a caller does changes it: whoever runs the engine updates connect.
 */
export class ConnectNotReady extends Schema.TaggedError<ConnectNotReady>()(
  "ConnectNotReady",
  { reason: Schema.String }
) {
  override get message() {
    return `${this.reason}. Nothing was signed or run in AWS; this needs a newer connect on the engine.`;
  }
}

/** What any function that reaches AWS can fail with. The first two need a person. */
export const Failure = Schema.Union([
  SignInRequired,
  AccountNotFound,
  ConnectNotReady,
  ServiceUnavailable,
  AnswerTooLarge,
  AwsRefused,
  ChooseTarget,
]);

/** What a call tells iii's rules: whether it reads or writes, and for which sign-in it acts. */
type GuardEffect = "read" | "write";

/** A call's input as the rules read it: the sign-in it names, when it names one. */
interface NamesSignIn {
  readonly account?: string | undefined;
}

const factsOf = (effect: GuardEffect) => (input: NamesSignIn) =>
  input.account === undefined ? { effect } : { account: input.account, effect };

/** The function changes nothing in AWS or in what a person chose. */
export const reads = {
  guard: { facts: factsOf("read") },
  readOnly: true,
} as const;
/** The function changes something: in AWS, or a person's choice. */
export const writes = { guard: { facts: factsOf("write") } } as const;
