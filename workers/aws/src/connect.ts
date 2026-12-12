/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What this worker asks of connect, in the shape it asks a connect that signs in to AWS.
//
// Connect has neither of the two things AWS needs (its README): a
// sign-in through IAM Identity Center's device authorization, and requests signed with AWS
// Signature Version 4 using the credentials of a role picked per call. This file is the whole
// seam: the description the worker registers, and connect::request with the fields it adds.
// Nothing else here knows how AWS is signed in to, and no credential reaches this worker: the
// portal's bearer token and a role's keys stay inside connect. README.md, "Needs from Connect",
// says what connect has to do with each field.
import {
  AccountLabel,
  registerService as connectRegister,
  RequestFailure,
  request as connectRequest,
} from "connect/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { call, defineFunction } from "iii-effect";

import { AwsAccountId, RoleName } from "./shapes.ts";

/** The managed MCP server's origin, and the name and region its signatures are made for. */
export const MCP = {
  // check-public: allow-next-line AWS's public managed MCP server address
  origin: "https://aws-mcp.us-east-1.api.aws",
  path: "/mcp",
  region: "us-east-1",
  service: "aws-mcp",
} as const;

/**
 * How connect signs a person in to AWS and where requests go. The access portal's address is each
 * sign-in's own (a site, as a self-hosted GitLab's is), and so is the region its Identity Center
 * lives in; the portal API lives in that region. Requests to the portal carry the sign-in's
 * bearer token; requests to a `signed` origin are signed with the credentials of the role the
 * call names, which connect takes from the portal for that one request.
 */
export const description = {
  api: {
    base_url: "https://portal.sso.{region}.amazonaws.com",
    // Answers' headers a caller needs, beside the ones connect passes back already.
    pass_headers: ["mcp-session-id"],
    signed: [
      {
        base_url: MCP.origin,
        name: "mcp",
        region: MCP.region,
        service: MCP.service,
      },
    ],
  },
  auth: {
    // Device authorization at oidc.{region}.amazonaws.com: register a public client, start a
    // device authorization for the portal's start URL, show the person the link and code, poll
    // for the token, renew it with the refresh token.
    scopes: ["sso:account:access"],
    type: "aws_identity_center",
  },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    name: "AWS access portal",
    region: "Identity Center region",
  },
} as const;

const Signed = Schema.Struct({
  name: Schema.String,
  base_url: Schema.String,
  service: Schema.String,
  region: Schema.String,
});

/** connect::services::register for a service that signs in through Identity Center. */
export const register = defineFunction({
  description: connectRegister.description,
  error: connectRegister.error,
  id: "connect::services::register",
  input: Schema.Struct({
    api: Schema.Struct({
      base_url: Schema.String,
      pass_headers: Schema.Array(Schema.String),
      signed: Schema.Array(Signed),
    }),
    auth: Schema.Struct({
      scopes: Schema.Array(Schema.String),
      type: Schema.Literal("aws_identity_center"),
    }),
    id: Schema.String,
    name: Schema.String,
    site: Schema.Struct({
      example: Schema.String,
      kind: Schema.Literal("host"),
      name: Schema.String,
      region: Schema.String,
    }),
  }),
  output: connectRegister.output,
});

/**
 * connect::request with what AWS adds: `sign` sends the request to one of the description's
 * signed origins, signed as the role it names; `headers` are the protocol headers a call sends
 * (never a credential: connect refuses one).
 */
export const request = defineFunction({
  description: connectRequest.description,
  error: RequestFailure,
  id: "connect::request",
  input: Schema.Struct({
    accept: Schema.optionalKey(Schema.String),
    account: Schema.optionalKey(AccountLabel),
    body: Schema.optionalKey(Schema.Json),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    method: Schema.Literals(["GET", "POST", "DELETE"]),
    path: Schema.String,
    query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    service: Schema.Literal("aws"),
    sign: Schema.optionalKey(
      Schema.Struct({
        account_id: AwsAccountId,
        origin: Schema.Literal("mcp"),
        role: RoleName,
        wait_seconds: Schema.Int.check(
          Schema.isBetween({ maximum: 3600, minimum: 1 })
        ).annotate({
          description:
            "How long connect waits for the answer: as long as the caller waits, since a script runs as long as it runs.",
        }),
      })
    ),
  }),
  // The body as this worker reads it: JSON, or text (an event stream), or null; connect parses it.
  output: Schema.Struct({
    account: AccountLabel,
    body: Schema.Json,
    content_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    labels: Schema.optionalKey(Schema.Array(Schema.String)),
    status: Schema.Int,
  }),
});
export type Sent = typeof request.input.Type;
export type Reply = typeof request.output.Type;

const logRefusal = (refused: { readonly message: string }) =>
  Effect.logError(
    `connect did not take the AWS description, so nobody can sign in to AWS: ${refused.message}`
  );

/** Connect did not answer (not running yet), as opposed to answering no. */
const notYet = (failure: { readonly _tag: string; readonly code?: string }) =>
  failure._tag === "CallFailed" && failure.code !== "invalid_input";

/**
 * Tells connect about AWS when the worker starts, as every service does. Either may start first,
 * so it asks again every 5 seconds until connect answers. A connect that does not know Identity
 * Center refuses the description; that is logged and the worker serves on, its functions
 * failing with ConnectNotReady.
 */
export const registered = Layer.effectDiscard(
  call(register, description).pipe(
    Effect.tapError((failure) =>
      notYet(failure)
        ? Effect.logWarning(`connect is not answering yet: ${failure.message}`)
        : Effect.void
    ),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), while: notYet }),
    Effect.catch(logRefusal),
    Effect.forkScoped
  )
);
