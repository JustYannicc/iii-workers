// What shows that an account works. Only a real call to its service that went through proves it: a
// stored sign-in or key says nothing. The time of the last such call is kept apart from checked_at,
// which is when connect last heard anything, a refusal included.
import type { AccountRecord } from "./accounts.ts";
import { signsIn } from "./contracts.ts";
import type { AccountProof, AccountTrouble, Service } from "./contracts.ts";
import type { Saying } from "./said-spec.ts";

/** Whether connect can ask the service who is signed in, which is itself such a call. */
const asksWho = ({ identity }: Pick<Service, "identity">) =>
  identity?.path !== undefined || identity?.url !== undefined;

/** How a key's own program says whether it takes the key: at each launch, in iii's browser. */
export const launchCheckOf = ({ auth }: Pick<Service, "auth">) =>
  auth.type === "api_key" &&
  auth.checked_by !== undefined &&
  auth.checked_by !== "worker"
    ? auth.checked_by.browser
    : undefined;

/**
 * Whether a call tells a working account from another: one of connect's, or for a website, the visit
 * of the worker that keeps its session. A client that gets its own tokens has one in getting them:
 * the service gave it a token, or refused it.
 */
export const canProve = (service: Pick<Service, "api" | "auth" | "identity">) =>
  asksWho(service) ||
  service.api.check !== undefined ||
  launchCheckOf(service) !== undefined ||
  service.auth.type === "client_credentials" ||
  service.auth.type === "web_session";

/** Whether proving it costs the account something, so it is asked rarely. */
export const costsToProve = (service: Pick<Service, "api" | "identity">) =>
  !asksWho(service) && service.api.check?.costs !== undefined;

const rankOf = (service: Service) => {
  if (!canProve(service)) {
    return 2;
  }
  return costsToProve(service) ? 1 : 0;
};

/**
 * A suite's services, the best to prove an account at first: one whose call is free, then one whose
 * call costs something. One key or sign-in serves them all, so one of them is enough.
 */
export const bestToProve = (members: readonly Service[]): readonly Service[] =>
  members.toSorted((a, b) => rankOf(a) - rankOf(b));

/** Those of these services a check may ask: the best to prove with, which one is a matter of order. */
export const mayBeAsked = (members: readonly Service[]): readonly Service[] => {
  const [best] = bestToProve(members);
  return best === undefined
    ? []
    : members.filter((member) => rankOf(member) === rankOf(best));
};

/** What a check of a suite's accounts costs, in the service's words; none where one is free. */
export const checkCosts = (members: readonly Service[]): string | undefined => {
  const [best] = bestToProve(members);
  return best !== undefined && costsToProve(best)
    ? best.api.check?.costs
    : undefined;
};

/**
 * What a new account's record says of its proof: connecting asked the service who is signed in, and
 * it answered, or nothing has shown yet that it works.
 */
export const provedBy = (
  service: Pick<Service, "identity">,
  at: string
): Pick<AccountRecord, "proved_at"> =>
  asksWho(service) ? { proved_at: at } : {};

type Known = Pick<
  AccountRecord,
  | "check_retry"
  | "checked_at"
  | "connected_at"
  | "key_worked_at"
  | "last_error"
  | "proved_at"
  | "web_checked_at"
  | "web_missed_since"
>;

/** Whether its last check could not finish, connect's own or the one of a website's keeper. */
export const isMissed = (
  record: Pick<AccountRecord, "check_retry" | "web_missed_since">
): boolean =>
  record.check_retry !== undefined || record.web_missed_since !== undefined;

/**
 * When a real call last went through with this account's credential, if one did. A record from
 * before connect kept that says it by what connecting asked: a service that says who is signed in
 * answered when it was connected, and at each check since that ended without an error.
 */
export const provedAt = (
  record: Known,
  member: Pick<Service, "auth" | "identity"> | undefined
): string | undefined => {
  if (member?.auth.type === "web_session") {
    // The worker that keeps the session opened the site then, by its own word: never when connect
    // read it.
    return record.web_checked_at;
  }
  const kept = record.proved_at ?? record.key_worked_at;
  if (kept !== undefined || member === undefined || !asksWho(member)) {
    return kept;
  }
  return record.last_error === undefined && record.check_retry === undefined
    ? (record.checked_at ?? record.connected_at)
    : record.connected_at;
};

/**
 * What a record keeps of its proof when a check or a renewal first misses. One from before connect
 * kept proved_at says it by when it was last checked, for as long as nothing went wrong since.
 */
export const proofKept = (
  record: Known,
  member: Pick<Service, "auth" | "identity">
): Pick<AccountRecord, "proved_at"> => {
  if (
    record.proved_at !== undefined ||
    // A key's says the same of it, and is kept.
    record.key_worked_at !== undefined ||
    record.last_error !== undefined ||
    record.check_retry !== undefined ||
    member.auth.type === "web_session"
  ) {
    return {};
  }
  const at = provedAt(record, member);
  return at === undefined ? {} : { proved_at: at };
};

/** Whether an account is a sign-in nothing has shown to work: a request that goes through does. */
export const awaitsProof = (record: Known, service: Service): boolean =>
  signsIn(service) && provedAt(record, service) === undefined;

/** The store answers that connect may not read the credential: asking within minutes changes nothing. */
export const READ_DENIED = "token-store.read-denied";

/** What connect says of a sign-in after the first refusal to renew it that may pass (credentials.ts). */
export const RENEWAL_REFUSED = "credentials.renewal-refused";
/** And once it counts: the sign-in is kept, and asked for again until it is renewed. */
export const RENEWAL_FAILS = "credentials.renewal-fails";

/** The app's client secret is gone, and no access token is left that works without it. */
export const APP_SECRET_GONE = "credentials.app-secret-gone";
/** What the read of an app's client secret fails with when there is none to use: the store answered. */
const NO_APP_SECRET = new Set<string>([
  "oauth.secret-is-sign-in",
  "oauth.secret-missing",
  "oauth.secret-not-kept-here",
]);

/** Whether a renewal failed for want of its app's client secret, which asking again never mends. */
export const lacksAppSecret = (failure: Pick<Saying, "id">): boolean =>
  failure.id === APP_SECRET_GONE || NO_APP_SECRET.has(failure.id);

/** Whether an account cannot be renewed until its app's client secret is given again. */
export const awaitsAppSecret = ({
  last_error: failure,
}: Pick<AccountRecord, "last_error">): boolean =>
  failure !== undefined && lacksAppSecret(failure);

/** Whether it still works meanwhile: nothing but a renewal, or the secret given again, ends that. */
export const worksWithoutSecret = (
  record: Pick<AccountRecord, "last_error">
): boolean =>
  awaitsAppSecret(record) && record.last_error?.id !== APP_SECRET_GONE;

/** What connect says while it does not know what became of a key it was renewing (key-renewal.ts). */
export const KEY_REPLACING = "credentials.key-renewal-unknown";

const TROUBLES = new Map<string, AccountTrouble>([
  ["check.launch-downloading", "launch_downloading"],
  ["check.launch-failed", "launch_failed"],
  ["check.launch-refused", "key_refused"],
  ["check.not-launched", "awaits_launch"],
  [KEY_REPLACING, "key_replacing"],
  ["check.refused", "access_missing"],
  ["report.permission-missing", "access_missing"],
  ["credentials.client-refused", "key_refused"],
  ["credentials.key-refused", "key_refused"],
  ["credentials.key-refused-first-use", "key_refused"],
  ["report.sign-in-again", "key_refused"],
  [RENEWAL_FAILS, "renewal_refused"],
  [READ_DENIED, "saved_unreadable"],
  ["web-accounts.reason.check-refused", "sign_in_check_refused"],
  ["web-accounts.reason.check-status", "sign_in_check_refused"],
]);

/** What a phrase says is wrong with an account, where a page or an agent can act on it by name. */
export const troubleOf = (
  failure: Pick<Saying, "id"> | undefined
): AccountTrouble | undefined => {
  if (failure === undefined) {
    return undefined;
  }
  return lacksAppSecret(failure)
    ? "app_secret_missing"
    : TROUBLES.get(failure.id);
};

/** What stands against an account until something works, by its phrase. */
const STANDS = new Set<string>([
  APP_SECRET_GONE,
  "check.launch-downloading",
  "check.launch-failed",
  "check.refused",
  "check.unpaid",
  RENEWAL_FAILS,
]);

/** Whether what a check found stands against the account, and is not only a miss. */
export const staysSo = (failure: Pick<Saying, "id">): boolean =>
  STANDS.has(failure.id);

/** Whether something stands against an account now: it shows as an error. */
export const isRed = ({
  last_error: failure,
}: Pick<AccountRecord, "last_error">): boolean =>
  failure !== undefined && staysSo(failure);

/** Whether the service took the sign-in at the last check and refused the account itself. */
export const refusesAccount = ({
  last_error: failure,
}: Pick<AccountRecord, "last_error">): boolean =>
  failure?.id === "check.refused" || failure?.id === "check.unpaid";

/** Whether something its service said stands against an account until something works. */
export const isDoubted = (
  record: Pick<AccountRecord, "first_no" | "last_error">
): boolean => record.first_no !== undefined || isRed(record);

/** Whether a worker's request that goes through says something new of an account that is no key's. */
export const heedsUse = (record: AccountRecord, service: Service): boolean =>
  isDoubted(record) ||
  awaitsProof(record, service) ||
  // It goes on outweighing a check that still does not go through.
  (record.overruled_at !== undefined &&
    record.last_error !== undefined &&
    !worksWithoutSecret(record));

/** How long an account's use outweighs what a check of it was refused with. */
const USE_STANDS_MS = 24 * 3_600_000;

const within = (last: string | undefined, at: string) =>
  last !== undefined && Date.parse(at) - Date.parse(last) < USE_STANDS_MS;

/**
 * Whether a check that is refused says something of the account, and not only of itself. It does not
 * while a worker's requests go through where the check does not: one did in the last day. Nor, where
 * the account has others of a suite on, when the key worked at another of them in the last day, or
 * never at this one, as when its API alone is switched off: a key is not called broken for a service
 * its person never turned on. That it is to be paid for is said of the key wherever it is said.
 */
export const speaksForAccount = (
  record: Pick<
    AccountRecord,
    "key_worked_at" | "overruled_at" | "proved_at" | "used_at"
  >,
  service: Pick<Service, "id">,
  {
    at,
    on,
    unpaid,
  }: {
    readonly at: string;
    /** The services of the suite the account has on. */
    readonly on: readonly string[];
    readonly unpaid: boolean;
  }
): boolean => {
  if (within(record.overruled_at, at)) {
    return false;
  }
  if (on.every((id) => id === service.id)) {
    return true;
  }
  const used = record.used_at ?? {};
  if (
    Object.entries(used).some(
      ([id, last]) => id !== service.id && within(last, at)
    )
  ) {
    return false;
  }
  return (
    unpaid ||
    used[service.id] !== undefined ||
    (record.key_worked_at ?? record.proved_at) === undefined
  );
};

/** What a connected account's answer says of its proof. `member` is the service it is asked at. */
export const proofOf = (
  record: Known,
  member: Service | undefined
): AccountProof => {
  if (record.last_error?.id === "check.unpaid") {
    return "unpaid";
  }
  if (isRed(record)) {
    return "refused";
  }
  // It cannot be renewed, and goes on working for as long as its access token does.
  if (worksWithoutSecret(record) && provedAt(record, member) !== undefined) {
    return "proved";
  }
  if (record.last_error !== undefined || isMissed(record)) {
    return "unreachable";
  }
  if (provedAt(record, member) !== undefined) {
    return "proved";
  }
  return member !== undefined && canProve(member) ? "checking" : "none";
};
