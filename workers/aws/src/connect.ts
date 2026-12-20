// What this worker tells connect, and how it reads connect's answers.
//
// Connect signs a person in to AWS through IAM Identity Center's device authorization, and signs
// each request to AWS's MCP server with AWS Signature Version 4, as the role a call names, with
// that role's credentials taken from the portal for that request (connect's README). This file is
// the whole seam: the description the worker registers, and how connect::request's answers are
// read. Nothing else here knows how AWS is signed in to, and no credential reaches this worker: the
// portal's bearer token and a role's keys stay inside connect.
import { registerService } from "connect/contracts";
import type { request } from "connect/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type { Json } from "effect/Schema";
import { call } from "iii-effect";

/** The managed MCP server's origin, and the name and region its signatures are made for. */
export const MCP = {
  // check-public: allow-next-line AWS's public managed MCP server address
  origin: "https://aws-mcp.us-east-1.api.aws",
  /** The name the description gives the signed origin, which a request's `sign.origin` names. */
  name: "mcp",
  path: "/mcp",
  region: "us-east-1",
  service: "aws-mcp",
  /** The session id the server gives at initialize, sent back on every later request. */
  sessionHeader: "mcp-session-id",
  /** The protocol version the session runs at, sent on every request after initialize. */
  versionHeader: "mcp-protocol-version",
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
    pass_headers: [MCP.sessionHeader],
    // The protocol headers a request may carry; connect refuses any other.
    send_headers: [MCP.sessionHeader, MCP.versionHeader],
    signed: [
      {
        base_url: MCP.origin,
        name: MCP.name,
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
  connecting: {
    site_from: {
      how: "In the AWS access portal, choose Access keys for a permission set, then IAM Identity Center credentials. Paste the SSO Start URL as shown there, and the SSO Region unless the start URL names it.",
      url: "https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html",
    },
  },
  id: "aws",
  name: "AWS",
  site: {
    example: "example.awsapps.com",
    kind: "host",
    // Connect takes the start URL as pasted (https://d-…awsapps.com/start, or a regional portal
    // whose address names its region) and keeps the portal by its host.
    name: "SSO Start URL from Access keys in the AWS access portal",
    region:
      "SSO Region from IAM Identity Center credentials (empty when the start URL names it)",
  },
} as const;

export type Sent = typeof request.input.Type;

/** Connect's answer, its body read as JSON: connect passes parsed JSON, text or null. */
export type Reply = Omit<typeof request.output.Type, "body"> & {
  readonly body: Json;
};

/**
 * An answer as this worker reads it. Connect's body is always JSON, text or null; one that is not
 * is a fault in connect, not an answer, so it fails loudly rather than reading as nothing.
 */
export const readReply = (reply: typeof request.output.Type) =>
  Schema.decodeUnknownEffect(Schema.Json)(reply.body).pipe(
    Effect.map((body): Reply => ({ ...reply, body })),
    Effect.orDie
  );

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
 * failing with ConnectNotReady. Connect's service kit (`defineService(…).registered`) asks again
 * on every refusal; this stops at a refusal of the description itself (`invalid_input`), which
 * asking again cannot change.
 */
export const registered = Layer.effectDiscard(
  call(registerService, description).pipe(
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
