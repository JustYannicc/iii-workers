// Claude's limit resets: the grants its usage answer lists, and the claim that uses one.
// Follows T3 Code (https://github.com/pingdotgg/t3code, apps/server/src/provider/claudeResetCredits.ts),
// Copyright (c) 2026 T3 Tools Inc., MIT; see NOTICE.
import { Effect, Option, Schema } from "effect";

import { toUtc } from "./limits.ts";
import { decodeId, ended, MaybeMoment, windowOf } from "./resets-ask.ts";
import type {
  Ask,
  Grant,
  Limits,
  Reading,
  Unknown,
  Vendor,
} from "./resets-ask.ts";
import type { Reset } from "./resets-contract.ts";

const PROFILE = "https://api.anthropic.com/api/oauth/profile";
const USAGE =
  "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1";
const PROGRAM = "cedar_ember";

const Profile = Schema.Struct({
  account: Schema.optionalKey(
    Schema.Struct({ uuid: Schema.optionalKey(Schema.String) })
  ),
  organization: Schema.optionalKey(
    Schema.Struct({
      // Only words for the question: an odd one never makes the resets unknown.
      name: Schema.optionalKey(Schema.Unknown),
      uuid: Schema.optionalKey(Schema.String),
    })
  ),
});
const OrganizationName = Schema.Struct({
  organization: Schema.Struct({ name: Schema.String }),
});
const decodeName = Schema.decodeUnknownOption(OrganizationName);
const nameOf = (profile: typeof Profile.Type) => {
  const named = decodeName(profile);
  const words = Option.isSome(named)
    ? named.value.organization.name.replaceAll(/\s+/gu, " ").trim()
    : "";
  return words === "" ? undefined : words.slice(0, 80);
};
const isUuid = Schema.is(
  Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu)
  )
);

const Left = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const ClaudeGrant = Schema.Struct({
  clears: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  cooldown_until: MaybeMoment,
  ends_at: MaybeMoment,
  gives_back_weekly: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,40}$/u)),
  paused: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  resets_left: Left,
  starts_at: MaybeMoment,
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usable_now: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  use_requires_limit: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});
const decodeClaudeGrant = Schema.decodeUnknownOption(ClaudeGrant);

const ClaudeUsage = Schema.Struct({
  cedar_ember: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        eligible: Schema.Boolean,
        grants: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
      })
    )
  ),
});

const decodeUsage = Schema.decodeUnknownOption(ClaudeUsage);

const BY_TYPE = new Map<string, Reset["refills"]>([
  ["fable", "fable"],
  ["full", "both"],
  ["session", "five_hour"],
  ["weekly", "week"],
]);

const byCleared = (clears: readonly string[]): Reset["refills"] => {
  const known = new Set(clears);
  const session = known.delete("five_hour");
  const week = known.delete("seven_day");
  if (known.size > 0 || !(session || week)) {
    return "not_stated";
  }
  if (session && week) {
    return "both";
  }
  return session ? "five_hour" : "week";
};

/**
 * What a grant refills, from the fields Claude Code groups them by: one that gives weekly usage back
 * is a Fable reset, else its type, else the limits it clears. Where those say nothing known, or
 * contradict each other, the page says it is not stated: a use cannot be undone.
 */
const refillsOf = (grant: typeof ClaudeGrant.Type): Reset["refills"] => {
  if (grant.gives_back_weekly === true) {
    return "fable";
  }
  const cleared = byCleared(grant.clears ?? []);
  if (grant.type === undefined || grant.type === null) {
    return cleared;
  }
  const typed = BY_TYPE.get(grant.type) ?? "not_stated";
  const silent = (grant.clears ?? []).length === 0;
  return silent || typed === cleared || typed === "fable"
    ? typed
    : "not_stated";
};

const later = (at: string | null | undefined, now: number) =>
  at !== undefined && at !== null && Date.parse(at) > now
    ? toUtc(at)
    : undefined;

const blockedOf = (
  grant: typeof ClaudeGrant.Type,
  now: number
): Pick<Grant, "blocked" | "from"> => {
  if (grant.paused === true) {
    return { blocked: "paused" };
  }
  const starts = later(grant.starts_at, now);
  if (starts !== undefined) {
    return { blocked: "not_started", from: starts };
  }
  const rested = later(grant.cooldown_until, now);
  if (rested !== undefined) {
    return { blocked: "cooldown", from: rested };
  }
  if (grant.usable_now === true) {
    return {};
  }
  return {
    blocked: grant.use_requires_limit === true ? "needs_limit" : "not_now",
  };
};

const ClaudeWindow = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({
      resets_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
      utilization: Schema.NullOr(Schema.Finite),
    })
  )
);
const ClaudeLimits = Schema.Struct({
  five_hour: ClaudeWindow,
  limits: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          percent: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
          resets_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
          scope: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                model: Schema.optionalKey(
                  Schema.NullOr(Schema.Struct({ display_name: Schema.String }))
                ),
              })
            )
          ),
        })
      )
    )
  ),
  seven_day: ClaudeWindow,
});
const decodeLimits = Schema.decodeUnknownOption(ClaudeLimits);

const windowsOf = (usage: typeof ClaudeLimits.Type): Limits["windows"] => [
  ...windowOf(
    "5h",
    usage.five_hour?.utilization,
    toUtc(usage.five_hour?.resets_at)
  ),
  ...windowOf(
    "7d",
    usage.seven_day?.utilization,
    toUtc(usage.seven_day?.resets_at)
  ),
  ...(usage.limits ?? []).flatMap((limit) =>
    limit.kind === "weekly_scoped" && limit.scope?.model
      ? windowOf(
          `7d_${limit.scope.model.display_name}`,
          limit.percent,
          toUtc(limit.resets_at)
        )
      : []
  ),
];

const readClaude = (ask: Ask, now: number) =>
  Effect.gen(function* readClaudeResets() {
    // The proxy keeps the organization with the sign-in but does not list it, so the account's own
    // profile says which one the reset belongs to.
    const profile = yield* ask(PROFILE, Profile);
    const organization = profile.organization?.uuid;
    const holder = profile.account?.uuid;
    if (!(isUuid(organization) && isUuid(holder))) {
      return yield* Effect.fail<Unknown>("no_organization");
    }
    const answer = yield* ask(USAGE, Schema.Unknown);
    const usage = decodeUsage(answer);
    if (Option.isNone(usage)) {
      return yield* Effect.fail<Unknown>("unreadable");
    }
    const { cedar_ember: offered } = usage.value;
    if (offered === undefined || offered === null) {
      return yield* Effect.fail<Unknown>("not_in_answer");
    }
    const listed = offered.eligible ? (offered.grants ?? []) : [];
    const grants: Grant[] = [];
    const unsettled: (string | undefined)[] = [];
    for (const raw of listed) {
      const grant = decodeClaudeGrant(raw);
      if (grant._tag === "None") {
        unsettled.push(Option.getOrUndefined(decodeId(raw))?.id);
      } else if (
        grant.value.resets_left > 0 &&
        !ended(grant.value.ends_at, now)
      ) {
        grants.push({
          ...blockedOf(grant.value, now),
          id: grant.value.id,
          left: grant.value.resets_left,
          refills: refillsOf(grant.value),
          until: toUtc(grant.value.ends_at),
        });
      }
    }
    return {
      grants,
      identity: `${organization}/${holder}`,
      organization,
      organizationName: nameOf(profile),
      unreadable: unsettled.length,
      unsettled,
      windows: Option.getOrUndefined(
        Option.map(decodeLimits(answer), (limits) => windowsOf(limits))
      ),
    } satisfies Reading;
  });

const Claimed = Schema.fromJsonString(Schema.Struct({ result: Schema.String }));
const decodeClaimed = Schema.decodeUnknownOption(Claimed);

export const claude: Vendor = {
  headers: () => ({
    Authorization: "Bearer $TOKEN$",
    "Content-Type": "application/json",
    "User-Agent": "claude-cli/2.1.357 (external, cli)",
    "anthropic-beta": "oauth-2025-04-20",
  }),
  limits: (ask) =>
    ask(USAGE, ClaudeLimits).pipe(Effect.map((usage) => windowsOf(usage))),
  read: (ask, _file, now) => readClaude(ask, now),
  // The organization is a checked UUID, so the address stays the one written here.
  use: ({ organization = "" }, grant, request) => ({
    data: { grant_id: grant, program: PROGRAM, request_id: request },
    url: `https://api.anthropic.com/api/organizations/${organization}/reset_rate_limits`,
  }),
  word: (body) => {
    const claimed = decodeClaimed(body);
    return claimed._tag === "Some" ? claimed.value.result : undefined;
  },
};
