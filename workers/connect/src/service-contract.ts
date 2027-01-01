/* oxlint-disable max-classes-per-file -- the failures every service shares, one tagged class each. */
// What a service's contracts and its page need from connect, and nothing that runs: the failures
// a service's functions share, the account field, and the names they are spelled with. No
// function contract and no logging, so a page that imports its worker's contracts carries none of
// connect's (`connect/service-contract`). `connect/service` re-exports all of it;
// `connect/contracts` re-exports what connect's own functions use (`AccountLabel`,
// `AccountNotFound`, `AnswerTooLarge`, `InputNotGiven`, `ServiceUnavailable`, `SignInRequired`).
import * as Schema from "effect/Schema";

import { MayHaveRun } from "./may-have-run.ts";
import { SaidReason, SaidSpec } from "./said-spec.ts";

/** A lowercase name of letters, digits and dashes, at most 32 long. */
export const slug = (description: string) =>
  Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)).annotate({
    description,
  });

export const AccountLabel = slug(
  "The account's name, such as personal or work: lowercase letters, digits and dashes."
);

/**
 * An id as most APIs spell theirs: letters, digits, dashes and underscores. Anything else could
 * be read as part of the address when the id goes into a path.
 */
export const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u));

/** What `blanked` says of a file, in every answer that hands one on. */
export const BLANKED =
  "Something in the file was changed, so it is not byte for byte what the service sent: a field was withheld, JSON was written anew, a note stands in place of what could not be read, or a credential connect put into the request was blanked.";
/** The field a function that hands on a download says it in, as the kit's `download` gives it. */
export const blanked = Schema.optionalKey(
  Schema.Literal(true).annotate({ description: BLANKED })
);

export class AccountNotFound extends Schema.TaggedError<AccountNotFound>()(
  "AccountNotFound",
  {
    account: Schema.optionalKey(Schema.String),
    available: Schema.Array(Schema.String),
    // Whose each account is, by its name in `available`, where an email is known: what a person says
    // of an account is as often its email as its name.
    emails: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {
  override get message() {
    const have = this.available
      .map((name) => {
        const email = this.emails?.[name];
        return email === undefined ? name : `${name} (${email})`;
      })
      .join(", ");
    if (this.account !== undefined) {
      return `No ${this.service} account is called ${this.account}.${have === "" ? "" : ` Connected: ${have}.`} To connect it, open ${this.sign_in_url}`;
    }
    return have === ""
      ? `No ${this.service} account is connected. To connect one, open ${this.sign_in_url}`
      : `No ${this.service} account is the default, so name one: ${have}.`;
  }
}

export class SignInRequired extends Schema.TaggedError<SignInRequired>()(
  "SignInRequired",
  {
    account: Schema.String,
    reason: SaidReason,
    // What connect said, as its phrase: the reason is this, rendered. Absent from another worker's.
    said: Schema.optionalKey(SaidSpec),
    service: Schema.String,
    sign_in_url: Schema.String,
  }
) {
  override get message() {
    return `The ${this.service} account ${this.account} needs a person to sign in again: ${this.reason} Open ${this.sign_in_url}`;
  }
}

/** A reason as the start of more: some bring their full stop, some do not. */
const unended = (reason: string) => reason.replace(/\.$/u, "");

export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()(
  "ServiceUnavailable",
  {
    may_have_run: MayHaveRun,
    // Read by `wasNotSent` (the kit): a mark, so that no worker goes by the words.
    not_sent: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "The service did not take the request: its address was not found, or nobody there took the connection. Left out, it says nothing either way.",
      })
    ),
    reason: SaidReason,
    said: Schema.optionalKey(SaidSpec),
    service: Schema.String,
  }
) {
  override get message() {
    if (this.may_have_run === true) {
      return `${this.service} gave no clear answer, so it may have been done all the same: ${unended(this.reason)}. Look before trying again.`;
    }
    // Whatever the reason: nobody was reached, an answer broke off, one was withheld, nothing was asked.
    return `No usable answer from ${this.service}, and the saved sign-in was kept: ${this.reason}`;
  }
}

/** The service's answer is larger than connect hands on (the most_answer_megabytes setting). */
export class AnswerTooLarge extends Schema.TaggedError<AnswerTooLarge>()(
  "AnswerTooLarge",
  {
    bytes: Schema.Int,
    may_have_run: MayHaveRun,
    most: Schema.Int,
    service: Schema.String,
  }
) {
  override get message() {
    return `${this.service}'s answer is ${this.bytes} bytes, more than the ${this.most} connect hands on. The request was sent and may have taken effect.`;
  }
}

/** Names kept for this machine, a home or office network or a tailnet. */
const NEAR_NAME =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|private|corp|home|lan|home\.arpa|ts\.net|fritz\.box)$/u;

/**
 * The name of a host on the internet, as a redirect may name one: letters, digits, dashes and dots,
 * never an address of a machine or a name kept for a near network, and nothing of a path or a query.
 */
export const RedirectHost = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^(?:[a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{1,62}$/u),
  Schema.makeFilter((host: string) =>
    NEAR_NAME.test(host) ? "a name of a near network is not given" : undefined
  )
);

/** The service answered with a status outside 2xx. */
export class ServiceRefused extends Schema.TaggedError<ServiceRefused>()(
  "ServiceRefused",
  {
    // The service's machine code, when its description declares it among its errors; other
    // when it is not one of them. What a worker branches on, never the service's words.
    code: Schema.optionalKey(Schema.String),
    fields: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "The names of the fields the service objected to, when it lists them: never what it said of them.",
      })
    ),
    may_have_run: MayHaveRun,
    reason: SaidReason,
    // Beside the reason, which holds connect's own words alone.
    redirected_to: Schema.optionalKey(
      RedirectHost.annotate({
        description:
          "For a redirect to another host that was not followed: that host, when it has a name on the internet.",
      })
    ),
    // How long the service asked to be left alone, in seconds, when it said so in Retry-After.
    retry_after: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description:
          "Seconds the service asked to wait before trying again (its Retry-After), when it said.",
      })
    ),
    said: Schema.optionalKey(SaidSpec),
    service: Schema.String,
    status: Schema.Int,
  }
) {
  override get message() {
    const code =
      this.code === undefined || this.code === "other" ? "" : ` (${this.code})`;
    const to =
      this.redirected_to === undefined
        ? ""
        : ` It leads to ${this.redirected_to}.`;
    const start = `${this.service} answered HTTP ${this.status}${code}: `;
    const objected =
      this.fields === undefined || this.fields.length === 0
        ? ""
        : `It objected to: ${this.fields.join(", ")}.`;
    if (this.may_have_run === true) {
      return `${start}${unended(this.reason)}.${to}${objected === "" ? "" : ` ${objected}`} It may have been done all the same: look before trying again.`;
    }
    return objected === ""
      ? `${start}${this.reason}${to}`
      : `${start}${unended(this.reason)}.${to} ${objected}`;
  }
}

/**
 * The service answered, and the answer was not what the worker knows. For anything that changes
 * something, the change may have happened: look before sending it again.
 */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  {
    reason: SaidReason,
    said: Schema.optionalKey(SaidSpec),
    service: Schema.String,
  }
) {
  override get message() {
    return `${this.service}'s answer could not be read, though the request reached it and may have taken effect: ${this.reason}`;
  }
}

/**
 * A request that carries an input given for one person, while it is not given for this one: never, or
 * its hour is over, or another request took it, or what is given waits for somebody else. The worker's
 * kit answers it (`sendGiven`), and a function names it among its failures, since its caller can do
 * something about it: ask first.
 */
export class InputNotGiven extends Schema.TaggedError<InputNotGiven>()(
  "InputNotGiven",
  { reason: SaidReason, said: Schema.optionalKey(SaidSpec) }
) {
  override get message() {
    return `Nothing was sent: ${this.reason}`;
  }
}

/** The failures any of a service's functions can end in. The first two need a person. */
export const serviceFailures = [
  AccountNotFound,
  SignInRequired,
  ServiceUnavailable,
  ServiceRefused,
  UnexpectedAnswer,
  AnswerTooLarge,
] as const;

/**
 * What a service's contracts share, from its id and name alone: the `account` field every
 * function takes, and `Failure`, what any of them can fail with. `defineService` returns the same
 * two; a contracts file that uses this one carries no part of connect that runs.
 */
export const serviceContract = (service: {
  readonly id: string;
  readonly name: string;
}) => ({
  /** The field every function takes to pick an account. */
  account: Schema.optionalKey(
    AccountLabel.annotate({
      description: `Which connected ${service.name} account to use, such as work. Leave out for the default account.`,
    })
  ),
  /** What any of the service's functions can fail with. The first two need a person. */
  Failure: Schema.Union(serviceFailures),
});
