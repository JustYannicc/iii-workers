// A vendor asked about one account through the proxy's api-call, with the account's own sign-in,
// and what both vendors' answers become. The addresses are fixed in resets-claude.ts and
// resets-codex.ts; nothing a caller sends ever becomes one.
import { Effect, Schema } from "effect";

import { present } from "./fields.ts";
import type { Connection } from "./management.ts";
import type { AccountResets, Reset, ResetResult } from "./resets-contract.ts";

export type Limits = NonNullable<ResetResult["limits"]>;
export type Unknown = Extract<AccountResets, { state: "unknown" }>["reason"];
export type Outcome = ResetResult["outcome"];

/** The accounts the proxy lists, as far as their resets need it. Never logged. */
export const ResetFiles = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      account_type: Schema.optionalKey(Schema.String),
      auth_index: Schema.String,
      disabled: Schema.optionalKey(Schema.Boolean),
      email: Schema.optionalKey(Schema.NullOr(Schema.String)),
      id_token: Schema.optionalKey(
        Schema.Struct({
          chatgpt_account_id: Schema.optionalKey(Schema.String),
          plan_type: Schema.optionalKey(Schema.String),
        })
      ),
      provider: Schema.String,
      rate_limit_tier: Schema.optionalKey(Schema.String),
    })
  ),
});
export type ResetFile = (typeof ResetFiles.Type)["files"][number];

/** A reset the vendor lists, with the id that uses it. */
export interface Grant extends Pick<Reset, "blocked" | "from" | "says"> {
  readonly id: string;
  readonly left: number;
  readonly refills: Reset["refills"];
  readonly until?: string | undefined;
}

export interface Reading {
  readonly grants: readonly Grant[];
  /** What tells the account from every other at the vendor, only ever hashed. */
  readonly identity: string;
  readonly organization?: string;
  /** The organization's name, when the vendor says it. */
  readonly organizationName?: string | undefined;
  readonly unreadable: number;
  /** Resets the vendor lists that are neither on offer nor known to be used, by id; undefined: no id. */
  readonly unsettled: readonly (string | undefined)[];
  /** The limits, when the vendor states them in the same answer. */
  readonly windows?: Limits["windows"] | undefined;
}

/** One use, ready to send: where to, and what the vendor asks for. */
export interface Use {
  readonly data: Readonly<Record<string, string>>;
  readonly url: string;
}

/** What the gateway knows of one vendor's reset endpoints. */
export interface Vendor {
  readonly headers: (file: ResetFile) => Readonly<Record<string, string>>;
  readonly limits: (ask: Ask) => Effect.Effect<Limits["windows"], Unknown>;
  readonly read: (
    ask: Ask,
    file: ResetFile,
    now: number
  ) => Effect.Effect<Reading, Unknown>;
  readonly use: (reading: Reading, grant: string, request: string) => Use;
  /** The vendor's word for how a use went; undefined when its answer holds none. */
  readonly word: (body: string) => string | undefined;
}

/** One read of the vendor for one account, decoded, or why there is none. */
export type Ask = <A>(
  url: string,
  schema: Schema.Decoder<A>
) => Effect.Effect<A, Unknown>;

// The proxy waits 60 seconds for a vendor. Waiting a little longer hears its own verdict.
const SPEND_SECONDS = 65;

const Relayed = Schema.Struct({
  body: Schema.String,
  status_code: Schema.Int,
});

/** The vendor's answer as the proxy relays it: its status and its body, unread. */
const relayed = (
  connection: Connection,
  file: ResetFile,
  headers: Readonly<Record<string, string>>,
  url: string,
  spend?: Readonly<Record<string, string>>
) =>
  connection
    .write("POST", "api-call", Relayed, {
      body: {
        auth_index: file.auth_index,
        header: headers,
        method: spend === undefined ? "GET" : "POST",
        url,
        ...present({ data: spend && JSON.stringify(spend) }),
      },
      ...present({ seconds: spend && SPEND_SECONDS }),
    })
    .pipe(Effect.map(({ body }) => body));

const REFUSED = new Map<number, "not_allowed" | "rate_limited" | "signed_out">([
  [401, "signed_out"],
  [403, "not_allowed"],
  [429, "rate_limited"],
]);

/** Reads the vendor for one account. */
export const asking =
  (connection: Connection, file: ResetFile, vendor: Vendor): Ask =>
  (url, schema) =>
    relayed(connection, file, vendor.headers(file), url).pipe(
      Effect.mapError((failure): Unknown =>
        // The proxy refuses with 400 when it has no usable sign-in for the account.
        failure._tag === "UnexpectedAnswer" && failure.status === 400
          ? "signed_out"
          : "no_answer"
      ),
      Effect.flatMap(({ body, status_code: status }) => {
        if (status < 200 || status >= 300) {
          return Effect.fail<Unknown>(REFUSED.get(status) ?? "provider_error");
        }
        return Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(
          Effect.mapError((): Unknown => "unreadable")
        );
      })
    );

// An answer that is not one of these says nothing certain, Claude's own `unavailable` included.
const ANSWERS = new Map<string, Outcome>([
  ["already_redeemed", "already_used"],
  ["already_used", "already_used"],
  ["cooldown", "cooldown"],
  ["ineligible", "not_offered"],
  ["no_credit", "not_offered"],
  ["not_limited", "not_needed"],
  ["nothing_to_reset", "not_needed"],
  ["reset", "reset"],
]);

// How the proxy says it asked nobody: no usable sign-in for the account, no such address.
const TURNED_AWAY = new Map<number, Outcome>([
  [400, "signed_out"],
  [404, "not_sent"],
]);

/**
 * Sends one use, once. Whatever leaves it open whether the vendor took it is `no_answer`; only an
 * answer that settles it is anything else.
 */
export const sendUse = (
  connection: Connection,
  file: ResetFile,
  vendor: Vendor,
  { data, url }: Use
): Effect.Effect<Outcome> =>
  relayed(connection, file, vendor.headers(file), url, data).pipe(
    Effect.map(({ body, status_code: status }): Outcome =>
      status >= 200 && status < 300
        ? (ANSWERS.get(vendor.word(body) ?? "") ?? "no_answer")
        : (REFUSED.get(status) ?? "no_answer")
    ),
    Effect.catchTags({
      InstanceUnreachable: () => Effect.succeed<Outcome>("no_answer"),
      // The proxy turned the request away before it asked anyone.
      ManagementClosed: () => Effect.succeed<Outcome>("not_sent"),
      ManagementRefused: () => Effect.succeed<Outcome>("not_sent"),
      UnexpectedAnswer: ({ status }) =>
        Effect.succeed<Outcome>(TURNED_AWAY.get(status) ?? "no_answer"),
    })
  );

const Moment = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u
  ),
  Schema.makeFilter((text) => !Number.isNaN(Date.parse(text)))
);
export const MaybeMoment = Schema.optionalKey(Schema.NullOr(Moment));

/** The id of a listed reset, also of one that cannot be read as one. */
export const decodeId = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String })
);

export const ended = (at: string | null | undefined, now: number) =>
  at !== undefined && at !== null && Date.parse(at) <= now;

export const windowOf = (
  name: string,
  used: number | null | undefined,
  resetsAt: string | undefined,
  windowMinutes?: number
): Limits["windows"] =>
  // A window of 0 minutes is one the plan does not have, as in the accounts' own reading.
  used === null || used === undefined || windowMinutes === 0
    ? []
    : [
        {
          leftPercent: Math.max(0, 100 - used),
          name,
          usedPercent: used,
          ...present({ resetsAt, windowMinutes }),
        },
      ];
