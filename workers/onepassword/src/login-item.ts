// A Login item as this worker keeps it while it answers: the few fields a sign-in form asks for,
// and a hint for an account that signs in with another one. Any other field is dropped as it is
// read, and nothing here is kept after the call.
import { Redacted } from "effect";

import type { Website } from "./sites.ts";

/** What a listing says of a Login item: enough to tell its sites, and no field. */
export interface LoginOverview {
  readonly id: string;
  readonly tags: readonly string[];
  readonly title: string;
  readonly websites: readonly Website[];
}

/** One field, whichever way it was read. Only these kinds are ever passed on. */
export interface LoginField {
  readonly kind:
    /** The seed of the one-time code. */
    | "code"
    /** The one-time code itself, where 1Password makes it. */
    | "currentCode"
    | "note"
    | "password"
    | "signInWith"
    | "username";
  readonly value: string;
}

/** A Login item opened: its overview and the fields of a sign-in. */
export interface OpenedLogin extends LoginOverview {
  readonly fields: readonly LoginField[];
}

/** An account signed in with another one, as the person noted it: which provider, which account. */
export interface SignInWith {
  readonly account: string | undefined;
  readonly provider: string;
}

export interface Login {
  /** The seed of the one-time code, or the address that holds it. */
  readonly code: Redacted.Redacted | undefined;
  /** The one-time code as it was when the item was read. */
  readonly currentCode: Redacted.Redacted | undefined;
  readonly password: Redacted.Redacted | undefined;
  readonly signInWith: SignInWith | undefined;
  readonly username: string | undefined;
}

const PROVIDERS = [
  "Google",
  "Apple",
  "Microsoft",
  "GitHub",
  "GitLab",
  "Facebook",
  "Amazon",
  "Discord",
  "Slack",
  "LinkedIn",
  "Okta",
  "Twitter",
  "X",
];
const byName = new Map(PROVIDERS.map((name) => [name.toLowerCase(), name]));

/** `Sign in with Google`, `Signed in with Google: sam@example.com`. */
const SAID =
  /^(?:sign(?:ed)?|log(?:ged)?)[ -]?in with (?<provider>[a-z]+)(?: ?[,:(–—-](?<account>[^)]*)\)?)?$/iu;
/** `Google`, `Google, sam@example.com`. */
const SHORT = /^(?<provider>[a-z]+)(?: ?,(?<account>.*))?$/iu;

/**
 * What may be shown as an account: an email address, an `@name`, or words such as `this account`
 * or `work account`. Whatever else follows a provider may be a code, and is left out.
 */
const ACCOUNT =
  /^(?:[\w.+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+|@[a-z0-9][a-z0-9_.-]{0,38}|(?:(?:this|my|the) )?(?:(?:same|main|personal|private|work|business|school|family) )?account)$/iu;

/** Longer than any such line. A note can be a long text, and is not searched through for one. */
const LONGEST = 200;

const signInWithOf = (line: string): SignInWith | undefined => {
  const text = line.trim();
  if (text.length > LONGEST) {
    return undefined;
  }
  const found = (SAID.exec(text) ?? SHORT.exec(text))?.groups;
  const provider = byName.get(found?.provider?.toLowerCase() ?? "");
  const account = found?.account?.trim() ?? "";
  return provider === undefined
    ? undefined
    : { account: ACCOUNT.test(account) ? account : undefined, provider };
};

const present = (value: string | undefined) =>
  value === undefined || value.trim() === "" ? undefined : value;

/**
 * What the item signs in with. A note is only looked at when the item has no password, and only a
 * line that names a provider is taken from it: a note may hold recovery codes.
 */
export const loginOf = ({ fields }: OpenedLogin): Login => {
  const first = (kind: LoginField["kind"]) =>
    present(fields.find((field) => field.kind === kind)?.value);
  const password = first("password");
  const code = first("code");
  const currentCode = first("currentCode");
  const lines = [
    first("signInWith"),
    ...(first("note") ?? "").split(/\r\n|\r|\n/u),
  ];
  return {
    code: code === undefined ? undefined : Redacted.make(code),
    currentCode:
      currentCode === undefined ? undefined : Redacted.make(currentCode),
    password: password === undefined ? undefined : Redacted.make(password),
    signInWith:
      password === undefined
        ? lines
            .map((line) => signInWithOf(line ?? ""))
            .find((hint) => hint !== undefined)
        : undefined,
    username: first("username"),
  };
};

/** Whether a field's label says that it holds the provider an account signs in with. */
export const isSignInWith = (label: string | undefined) =>
  /^sign(?:ed)?[ -]?in with$/iu.test(label?.trim() ?? "");
