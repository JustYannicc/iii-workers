// The sign-in connect calls a service's tools with, apart from the account's own: a service's MCP
// server may take only a client marked for agents. This is the one place that says whether an
// account has it. Until connect can make one no account has, so every call ends here, before
// anything is sent. The account's own sign-in is never used in its place, and a refusal of the
// sign-in for tools never touches it.
import { Context, Effect, Layer } from "effect";
import type { Redacted } from "effect";
import type { IIIWorker } from "iii-effect";

import { linkOf } from "./accounts.ts";
import type { AccountRecord, PublicUrl } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { signInRequired } from "./failures.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import type { ServiceUnavailable, SignInRequired } from "./service-contract.ts";

/** A token of one sign-in, and which sign-in that is: another one of the same account has another id. */
export interface ToolSignIn {
  readonly id: string;
  /** What the person agreed to when they made it. It is sent nowhere else (tool-call.ts). */
  readonly madeFor: {
    /** The origin of the service's `api.tools.url` then. */
    readonly origin: string;
    readonly service: string;
  };
  readonly token: Redacted.Redacted;
}

type Signed = Effect.Effect<
  ToolSignIn,
  ServiceUnavailable | SignInRequired,
  IIIWorker | PublicUrl
>;

export class ToolSignIns extends Context.Service<
  ToolSignIns,
  {
    /** The account's sign-in for tools, or `SignInRequired` saying that it has none or it ended. */
    readonly current: (service: Service, record: AccountRecord) => Signed;
    /** After the service refused `rejected`: that sign-in with a newer token, never `rejected` again. */
    readonly renewed: (
      service: Service,
      record: AccountRecord,
      rejected: ToolSignIn
    ) => Signed;
    /** The service refused the renewed one too: the sign-in is over, and its person is asked. */
    readonly ended: (
      service: Service,
      record: AccountRecord,
      refused: ToolSignIn
    ) => Effect.Effect<SignInRequired, never, IIIWorker | PublicUrl>;
  }
>()("connect/ToolSignIns") {}

/** `SignInRequired` for the sign-in for tools: which one, and why. */
export const toolSignInRequired = (record: AccountRecord, reason: Said) =>
  linkOf(record).pipe(
    Effect.map((url) =>
      signInRequired({
        account: record.account,
        reason,
        service: record.service,
        sign_in_url: url,
      })
    )
  );

/** No account has a sign-in for tools. */
export const noToolSignIns = Layer.succeed(ToolSignIns, {
  current: (_service, record) =>
    toolSignInRequired(record, say("tools.no-sign-in")).pipe(
      Effect.flatMap(Effect.fail)
    ),
  ended: (service, record) =>
    toolSignInRequired(
      record,
      say("tools.sign-in-ended", { service: nameOf(service) })
    ),
  renewed: (_service, record) =>
    toolSignInRequired(record, say("tools.no-sign-in")).pipe(
      Effect.flatMap(Effect.fail)
    ),
});
