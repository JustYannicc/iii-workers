// Every failure connect raises with a reason is built here, from a `Said` (said.ts): one of
// connect's phrases with typed arguments, never a service's words. Each carries the phrase it was
// rendered from (`said`) beside its `reason`, so connect can say it again (`fromSaid`) without
// reading the reason. No other file of connect's builds one, which a test of connect's holds
// (tests/said-boundary.test.ts).
import {
  InputRefused,
  McpServerRefused,
  NotAKeeper,
  NotOwner,
  RequestRefused,
  ServiceKept,
  ServiceRejected,
  SignInFailed,
  StepAccountNotFound,
} from "./contracts.ts";
import { leftOpenAfter } from "./left-open.ts";
import { OAuthRejected } from "./oauth-rejected.ts";
import { OAuthUnavailable } from "./oauth-unavailable.ts";
import type { RenewalRefusal } from "./renewal-answer.ts";
import type { Saying } from "./said-spec.ts";
import { fromSaying, say, sayingOf } from "./said.ts";
import type { Code, Said, suiteNameOf } from "./said.ts";
import {
  AnswerTooLarge,
  InputNotGiven,
  ServiceRefused,
  ServiceUnavailable,
  SignInRequired,
  UnexpectedAnswer,
} from "./service-contract.ts";
import { TokenStoreFailed } from "./token-store-failed.ts";
import type { StoreOperation } from "./token-store-failed.ts";
import { ToolRefused } from "./tool-failures.ts";
import type { RefusedBy } from "./tool-failures.ts";

/** A failure's reason, rendered, and the phrase it was rendered from. */
const carried = (said: Said) => ({ reason: said.text, said: sayingOf(said) });

/**
 * Every failure built here, by identity, with the phrase it was built from: one decoded from
 * another worker's answer, or from the bus, is never in it, whatever it carries.
 */
const built = new WeakMap<object, Said>();

const kept = <F extends { readonly said?: Saying | undefined }>(
  failure: F
): F => {
  built.set(failure, fromSaying(failure.said));
  return failure;
};

/**
 * A failure connect built here, said again from the phrase it was built from; neither its
 * `reason` nor its `said` is read. Any other failure (from another worker or the bus) is said as
 * one generic phrase.
 */
export const fromSaid = (failure: { readonly _tag: string }): Said =>
  built.get(failure) ?? say("said.generic");

export const stepAccountNotFound = (
  input: { readonly service: string; readonly account?: string },
  available: readonly string[],
  reason: Said
) => kept(new StepAccountNotFound({ ...input, available, ...carried(reason) }));

/** A sign-in or a link that did not go through, and why, in connect's words. */
export const signInFailed = (kind: SignInFailed["kind"], reason: Said) =>
  kept(new SignInFailed({ kind, ...carried(reason) }));

/** A service connect could not ask, or whose answer it could not use, and why. */
export const unavailable = (service: string, reason: Said) =>
  kept(new ServiceUnavailable({ service, ...carried(reason) }));

/** The same for a request nobody took, marked so for the worker that asked. */
export const notSent = (service: string, reason: Said) =>
  kept(new ServiceUnavailable({ not_sent: true, service, ...carried(reason) }));

/**
 * A failure of a request that is sent a second time, after its service refused the first: that one did go
 * out, so nothing says any more that none did.
 */
export const sentBefore = <E extends { readonly _tag: string }>(
  failure: E
): E | ServiceUnavailable =>
  failure instanceof ServiceUnavailable && failure.not_sent === true
    ? unavailable(failure.service, fromSaid(failure))
    : failure;

/** The same after a tool call went out: no clear answer came, so what it did is not known. */
export const noClearAnswer = (service: string, reason: Said) =>
  kept(
    new ServiceUnavailable({ may_have_run: true, service, ...carried(reason) })
  );

/** The failures of changes that may have been made all the same, by identity. */
const open = new WeakSet<object>();
/**
 * The same for a request that asked for a change and may have arrived: it says that nobody can tell
 * whether the change was made. `reason` has no full stop.
 */
export const maybeMade = (service: string, reason: Said) => {
  const failure = unavailable(service, leftOpenAfter(reason));
  open.add(failure);
  return failure;
};
/** Whether a failure was built by `maybeMade`: that request is not to be sent again. */
export const isMaybeMade = (failure: ServiceUnavailable) => open.has(failure);

/**
 * The kit's own word that connect certainly never took a request, for a worker that has it from elsewhere:
 * connect not knowing the worker's service, as right after a restart, is a defect of the kit's `send`, and
 * comes before anything is sent. `wasNotAsked` is true of it.
 */
export const notAsked = (service: string) =>
  unavailable(service, say("kit.connect-not-asked"));

/**
 * Whether connect certainly never took this one request of the worker's own, so that it was not sent
 * and may be made again. Only the kit's own word counts: any other failure without an answer may have
 * come after it was sent. It says nothing of a request made before it, nor of what another worker did
 * whose failure this is.
 */
export const wasNotAsked = (failure: { readonly _tag: string }): boolean =>
  failure instanceof ServiceUnavailable &&
  failure.may_have_run !== true &&
  failure.said?.id === "kit.connect-not-asked";

/**
 * Whether this one request certainly was not sent. By the kit's word: connect never took it, or it is not
 * one connect takes, and then making it again is of no use. By connect's (`not_sent`): it found no address,
 * or nobody took the connection. So nobody says of it that the change may have been made. For what may be
 * made again, ask `wasNotAsked`; false leaves as much open as there.
 */
export const wasNotSent = (failure: { readonly _tag: string }): boolean =>
  wasNotAsked(failure) ||
  (failure instanceof ServiceUnavailable &&
    failure.may_have_run !== true &&
    (failure.not_sent === true || failure.said?.id === "kit.request-unfit"));

/** What a refusal says beside its reason: the service, the status, and what the service declared. */
interface RefusedFields {
  code?: string;
  fields?: readonly string[];
  redirected_to?: string;
  retry_after?: number;
  service: string;
  status: number;
}

/**
 * A service that answered a request with a refusal: its status, connect's words for it, and the
 * service's code when its description declares it; for a redirect that was not followed, the host
 * it leads to; and the names of the fields it objected to, when it lists them.
 */
export const serviceRefused = (
  service: string,
  status: number,
  reason: Said,
  code?: string,
  retryAfter?: number,
  redirectedTo?: string,
  objectedTo?: readonly string[]
) => {
  const fields: RefusedFields = { service, status };
  if (objectedTo !== undefined) {
    fields.fields = objectedTo;
  }
  if (redirectedTo !== undefined) {
    fields.redirected_to = redirectedTo;
  }
  if (code !== undefined) {
    fields.code = code;
  }
  if (retryAfter !== undefined) {
    fields.retry_after = retryAfter;
  }
  return kept(new ServiceRefused({ ...fields, ...carried(reason) }));
};

/** What a refused tool call says: the status it stands for, its declared code, and what it left open. */
interface ToolFailed {
  readonly code: string;
  readonly mayHaveRun: boolean;
  readonly retryAfter?: number | undefined;
  readonly status: number;
}

/** A tool call the service answered with a failure of its own, in connect's words for its status. */
export const toolFailed = (
  service: string,
  { code, mayHaveRun, retryAfter, status }: ToolFailed,
  reason: Said
) => {
  const refused = serviceRefused(service, status, reason, code, retryAfter);
  if (!mayHaveRun) {
    return refused;
  }
  const fields: RefusedFields & { may_have_run: true } = {
    code,
    may_have_run: true,
    service,
    status,
  };
  if (retryAfter !== undefined) {
    fields.retry_after = retryAfter;
  }
  return kept(new ServiceRefused({ ...fields, ...carried(reason) }));
};

interface ToolRefusedFields {
  by: RefusedBy;
  may_have_run?: true;
  part_done?: true;
  renews_at?: string;
  service: string;
}

/** A tool call refused by a person, an administrator, the service's list or its limit. */
export const toolRefused = (
  service: string,
  by: RefusedBy,
  mayHaveRun = false,
  renewsAt?: string,
  partDone = false
) => {
  const fields: ToolRefusedFields = { by, service };
  if (partDone) {
    fields.part_done = true;
  }
  if (mayHaveRun) {
    fields.may_have_run = true;
  }
  if (renewsAt !== undefined) {
    fields.renews_at = renewsAt;
  }
  return new ToolRefused(fields);
};

/** A failure of a tool that only reads: it changes nothing, so nothing is left open. */
export const readFailed = <E extends { readonly _tag: string }>(
  failure: E
): AnswerTooLarge | E | ServiceRefused | ServiceUnavailable | ToolRefused => {
  if (failure instanceof AnswerTooLarge) {
    const { bytes, most, service } = failure;
    return new AnswerTooLarge({ bytes, most, service });
  }
  if (failure instanceof ServiceUnavailable) {
    const { reason, service } = failure;
    return kept(
      new ServiceUnavailable(
        failure.said === undefined
          ? { reason, service }
          : { reason, said: failure.said, service }
      )
    );
  }
  if (failure instanceof ServiceRefused) {
    return serviceRefused(
      failure.service,
      failure.status,
      fromSaying(failure.said),
      failure.code,
      failure.retry_after
    );
  }
  return failure instanceof ToolRefused
    ? toolRefused(
        failure.service,
        failure.by,
        false,
        failure.renews_at,
        failure.part_done
      )
    : failure;
};

/** An answer that is not what the function expected, and why. */
export const unexpectedAnswer = (service: string, reason: Said) =>
  kept(new UnexpectedAnswer({ service, ...carried(reason) }));

/** A request connect will not send, and why. */
export const requestRefused = (reason: Said) =>
  kept(new RequestRefused(carried(reason)));

/** A description, app or input connect will not take, and why. */
export const serviceRejected = (reason: Said) =>
  kept(new ServiceRejected(carried(reason)));

/** An input that cannot be given or removed as asked, and why. */
export const inputRefused = (reason: Said) =>
  kept(new InputRefused(carried(reason)));

/** A request whose input for one person is not given for them, and why. */
export const inputNotGiven = (reason: Said) =>
  kept(new InputNotGiven(carried(reason)));

/** An account that needs its person, and why, with where they sign in again. */
export const signInRequired = (fields: {
  readonly account: string;
  readonly reason: Said;
  readonly service: string;
  readonly sign_in_url: string;
}) =>
  kept(
    new SignInRequired({
      account: fields.account,
      service: fields.service,
      sign_in_url: fields.sign_in_url,
      ...carried(fields.reason),
    })
  );

/** A refusal of the authorization server's that lasts, by its code, in connect's words. */
export const oauthRejected = (code: Code, reason: Said) =>
  kept(new OAuthRejected({ code, ...carried(reason) }));

/** An authorization server that could not be asked, and why. */
export const oauthUnavailable = (reason: Said) =>
  kept(new OAuthUnavailable(carried(reason)));

/** Why a sign-in did not begin at its service, for the person: refused, or not reached at all. */
export const notBegun = (
  suite: ReturnType<typeof suiteNameOf>,
  failure: OAuthRejected | OAuthUnavailable
) =>
  signInFailed(
    "service",
    say(
      failure._tag === "OAuthRejected" || failure.at_start === true
        ? "sign-in.refused-at-start"
        : "sign-in.not-reached",
      { suite }
    )
  );

/** A sign-in's start the service answered and refused, which says nothing of a grant. */
export const refusedAtStart = (failure: OAuthRejected | OAuthUnavailable) =>
  kept(new OAuthUnavailable({ at_start: true, ...carried(fromSaid(failure)) }));

/** What a token endpoint's refusal of a renewal is, as a failure: by what it says (renewal-answer.ts). */
export const renewalRefused = (
  refusal: RenewalRefusal,
  code: Code,
  reason: Said
) => {
  if (refusal === "ended") {
    return oauthRejected(code, reason);
  }
  return refusal === "passing"
    ? oauthUnavailable(reason)
    : kept(new OAuthUnavailable({ refusal, ...carried(reason) }));
};

/** A description connect keeps rather than removes, and why. */
export const serviceKept = (reason: Said) =>
  kept(new ServiceKept(carried(reason)));

/** A caller that keeps no web sessions, and why. */
export const notAKeeper = (reason: Said) =>
  kept(new NotAKeeper(carried(reason)));

/** An MCP server connect does not add, remove or take a suggestion of, and why. */
export const mcpServerRefused = (
  code: McpServerRefused["code"],
  reason: Said,
  service?: string
) =>
  kept(
    new McpServerRefused({
      code,
      ...carried(reason),
      ...(service !== undefined && { service }),
    })
  );

/** A call only the worker that registered the service may make, from another or from nobody. */
export const notOwner = (service: string) => new NotOwner({ service });

/** What the token store did not do, and why. */
export const tokenStoreFailed = (operation: StoreOperation, reason: Said) =>
  kept(new TokenStoreFailed({ operation, ...carried(reason) }));
