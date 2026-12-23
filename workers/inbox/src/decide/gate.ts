// approval-gate's functions this page calls, and a decision signed with this worker's own key. The
// gate knows the key from its start, so holding the name `inbox` is not enough to decide.
import { createHash, createPublicKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

import { Effect, Option, Predicate, Schema } from "effect";
import { call, CallFailed, defineFunction } from "iii-effect";
import { argumentsDigest, canonicalJson } from "person-approval/canonical";

import { InboxError } from "../contracts.ts";
import { heldId } from "./place.ts";

const optionalString = Schema.optionalKey(Schema.String);

const Held = Schema.Struct({
  /** What a folder request asks for. */
  access_request: Schema.optionalKey(
    Schema.Struct({
      attempted_path: optionalString,
      requested_root: Schema.String,
    })
  ),
  account: optionalString,
  approved: Schema.optionalKey(Schema.Boolean),
  /** The whole arguments, values under credentials' names hidden by the gate. */
  arguments: Schema.optionalKey(Schema.Json),
  asked_by: optionalString,
  expires_at: Schema.optionalKey(Schema.Int),
  function_call_id: Schema.String,
  function_id: Schema.String,
  held_by_gate: Schema.optionalKey(Schema.Boolean),
  implicit_namespace: optionalString,
  kind: Schema.Literals(["function", "filesystem_access"]),
  namespace: optionalString,
  pending_at: Schema.Int,
  session_id: Schema.String,
  summary: optionalString,
});
export type HeldCall = typeof Held.Type;

export const listPending = defineFunction({
  description: "Lists the calls approval-gate holds.",
  id: "approval::list-pending",
  input: Schema.Struct({
    cursor: optionalString,
    limit: Schema.optionalKey(Schema.Int),
  }),
  output: Schema.Struct({
    next_cursor: optionalString,
    pending: Schema.Array(Held),
  }),
});

const ReadSchema = Schema.Struct({
  full_arguments: Schema.Literal(true),
  function_call_id: Schema.String,
  session_id: Schema.String,
});
const READ = "approval::get-pending";

export const readHeld = defineFunction({
  description: "Reads one held call with its whole arguments.",
  id: READ,
  input: Schema.Struct({
    ...ReadSchema.fields,
    nonce: Schema.String,
    signature: Schema.String,
  }),
  output: Schema.NullOr(Schema.Struct({ pending: Held })),
});

const DecisionSchema = Schema.Struct({
  decision: Schema.Literals(["allow", "deny"]),
  expected: Schema.Struct({
    arguments_digest: optionalString,
    kind: Schema.Literals(["function", "filesystem_access"]),
    pending_at: Schema.Int,
  }),
  function_call_id: Schema.String,
  namespace: optionalString,
  session_id: Schema.String,
});
export type Decision = typeof DecisionSchema.Type;

const RESOLVE = "approval::resolve";

export const challenge = defineFunction({
  description: "Asks for the message to sign for one decision.",
  id: "approval::challenge",
  input: Schema.Struct({
    function_id: Schema.Literals([RESOLVE, READ]),
    request: Schema.Union([DecisionSchema, ReadSchema]),
  }),
  output: Schema.Struct({ message: Schema.String, nonce: Schema.String }),
});

export const resolve = defineFunction({
  description: "Applies a person's decision to one held call.",
  id: RESOLVE,
  input: Schema.Struct({
    ...DecisionSchema.fields,
    nonce: Schema.String,
    signature: Schema.String,
  }),
  output: Schema.Struct({
    floor_refusal: optionalString,
    /** An open list: a value this page does not know means it is not known what happened. */
    outcome: optionalString,
    resolved: Schema.Boolean,
  }),
});

const MOST_LISTED = 200;

/** Every call the gate lists, one it released without learning how it ended among them. */
export const heldCalls = Effect.gen(function* listHeld() {
  const all: HeldCall[] = [];
  let cursor: string | undefined;
  do {
    const page: typeof listPending.output.Type = yield* call(
      listPending,
      cursor === undefined
        ? { limit: MOST_LISTED }
        : { cursor, limit: MOST_LISTED }
    );
    all.push(...page.pending);
    cursor = page.next_cursor;
  } while (cursor !== undefined);
  return all;
});

/** The decision on exactly the call `held` describes: the digest is of the arguments as read here. */
export const decisionOn = (
  held: HeldCall,
  decision: Decision["decision"]
): Decision => {
  const { kind, pending_at } = held;
  const base = {
    decision,
    expected:
      held.arguments === undefined
        ? { kind, pending_at }
        : {
            arguments_digest: argumentsDigest(held.arguments),
            kind,
            pending_at,
          },
    function_call_id: held.function_call_id,
    session_id: held.session_id,
  };
  return held.namespace === undefined
    ? base
    : { ...base, namespace: held.namespace };
};

/**
 * Whether what waits now is exactly what a page showed: the same request with the same values, and
 * not allowed meanwhile. A call can come back under its link with another request, such as access to
 * a folder, and a Deny sent while an allowed call runs could end that one.
 */
export const isSameRequest = (shown: HeldCall, now: HeldCall) => {
  const asked = (held: HeldCall) => {
    const { expected, namespace } = decisionOn(held, "deny");
    const folder = held.access_request?.requested_root;
    return JSON.stringify([
      expected.pending_at,
      expected.kind,
      expected.arguments_digest ?? null,
      held.function_id,
      namespace ?? null,
      folder ?? null,
      held.approved === true,
    ]);
  };
  return asked(shown) === asked(now);
};

// --- An OpenSSH signature (PROTOCOL.sshsig), as `ssh-keygen -Y sign -n approval` makes it.
const NAMESPACE = "approval";
const HASH = "sha512";
const KEY_TYPE = "ssh-ed25519";
const PEM_LINE = 70;

const field = (value: Buffer | string) => {
  const bytes = Buffer.from(value);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
};

const Jwk = Schema.Struct({ x: Schema.String });

/** The public key in OpenSSH's own encoding. */
const publicBlob = (key: KeyObject) => {
  const { x } = Schema.decodeUnknownSync(Jwk)(
    createPublicKey(key).export({ format: "jwk" })
  );
  return Buffer.concat([field(KEY_TYPE), field(Buffer.from(x, "base64url"))]);
};

/** The public key as one OpenSSH line, what the gate is started with. */
export const publicLine = (key: KeyObject) =>
  `${KEY_TYPE} ${publicBlob(key).toString("base64")}`;

export const sshSignature = (key: KeyObject, message: string) => {
  const digest = createHash(HASH).update(message, "utf-8").digest();
  const signed = Buffer.concat([
    Buffer.from("SSHSIG"),
    field(NAMESPACE),
    field(""),
    field(HASH),
    field(digest),
  ]);
  const signature = Buffer.concat([
    field(KEY_TYPE),
    field(sign(null, signed, key)),
  ]);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const blob = Buffer.concat([
    Buffer.from("SSHSIG"),
    version,
    field(publicBlob(key)),
    field(NAMESPACE),
    field(""),
    field(HASH),
    field(signature),
  ]).toString("base64");
  const lines = blob.match(new RegExp(`.{1,${PEM_LINE}}`, "gu")) ?? [];
  return [
    // check-public: allow-next-line the fixed first line of an OpenSSH signature, not a host
    "-----BEGIN SSH SIGNATURE-----",
    ...lines,
    // check-public: allow-next-line the fixed last line of an OpenSSH signature, not a host
    "-----END SSH SIGNATURE-----",
    "",
  ].join("\n");
};

const Message = Schema.fromJsonString(
  Schema.Struct({
    decision: Schema.String,
    held: Schema.NullOr(
      Schema.Struct({ arguments_digest: Schema.NullOr(Schema.String) })
    ),
    nonce: Schema.String,
    request: Schema.Json,
  })
);

type Asked =
  | { readonly function_id: typeof RESOLVE; readonly request: Decision }
  | {
      readonly function_id: typeof READ;
      readonly request: typeof ReadSchema.Type;
    };

/** Whether the text to sign is this request, on this call, and nothing else. */
const isFor = (
  { decision, held, nonce: named, request }: typeof Message.Type,
  nonce: string,
  asked: Asked
) => {
  const wanted =
    asked.function_id === RESOLVE
      ? Schema.encodeSync(DecisionSchema)(asked.request)
      : Schema.encodeSync(ReadSchema)(asked.request);
  return (
    decision === asked.function_id &&
    named === nonce &&
    canonicalJson(request) === canonicalJson(wanted) &&
    (asked.function_id === READ ||
      asked.request.decision === "deny" ||
      held?.arguments_digest === asked.request.expected.arguments_digest)
  );
};

/**
 * This worker's signature for one request, over the gate's single-use challenge. For a decision the
 * gate also says when it holds no such call any more: someone answered it before.
 */
const signedFor = (key: KeyObject, asked: Asked) =>
  Effect.gen(function* signRequest() {
    const { message, nonce } = yield* call(challenge, asked);
    const read = Schema.decodeUnknownOption(Message)(message);
    if (Option.isNone(read)) {
      return "refused" as const;
    }
    if (asked.function_id === RESOLVE && read.value.held === null) {
      return "already_settled" as const;
    }
    return isFor(read.value, nonce, asked)
      ? { nonce, signature: sshSignature(key, message) }
      : ("refused" as const);
  });

/** The held call a link names, whole. None when nothing waits under that name any more. */
export const heldNamed = (key: KeyObject, id: string) =>
  Effect.gen(function* findHeld() {
    const found = (yield* heldCalls).find(
      (held) => heldId(held.session_id, held.function_call_id) === id
    );
    if (found === undefined) {
      return Option.none<HeldCall>();
    }
    const request = {
      full_arguments: true,
      function_call_id: found.function_call_id,
      session_id: found.session_id,
    } as const;
    const signed = yield* signedFor(key, { function_id: READ, request });
    if (Predicate.isString(signed)) {
      return yield* new InboxError({ reason: "unavailable" });
    }
    const whole = yield* call(readHeld, { ...request, ...signed });
    return Option.fromNullishOr(whole?.pending);
  });

/**
 * What became of a decision. `refused`: this answer ran nothing. `waiting`: released, and it waits for another
 * answer. `unknown`: the call may have run, may still run, or never started, and nothing here
 * repeats it.
 */
export type Outcome =
  | "already_settled"
  | "refused"
  | "settled"
  | "unknown"
  | "waiting";

/** Longer than the gate waits for the harness, so its own answer comes first. */
const RESOLVE_TIMEOUT = "45 seconds";
/**
 * Whether the gate refused before it released anything. Its own code comes first in the message;
 * what follows can quote a call.
 */
const isRefusal = (message: string) => {
  const code = /approval\/(?<code>\w+)/u.exec(message)?.groups?.code;
  return code === "invalid_payload" || code === "not_a_decider";
};
const isKnown = Schema.is(
  Schema.Literals(["already_settled", "refused", "settled", "waiting"])
);

/** Sends the decision once. Nothing here is retried. */
export const decide = (key: KeyObject, decision: Decision) =>
  Effect.gen(function* sendDecision() {
    const signed = yield* signedFor(key, {
      function_id: RESOLVE,
      request: decision,
    }).pipe(Effect.orElseSucceed(() => "refused" as const));
    if (Predicate.isString(signed)) {
      return signed;
    }
    return yield* call(
      resolve,
      { ...decision, ...signed },
      { timeout: RESOLVE_TIMEOUT }
    ).pipe(
      Effect.map(({ outcome }): Outcome =>
        isKnown(outcome) ? outcome : "unknown"
      ),
      Effect.catch((error) =>
        Effect.succeed<Outcome>(
          error instanceof CallFailed && isRefusal(error.message)
            ? "refused"
            : "unknown"
        )
      )
    );
  });
