// What agents may not call, and in mode default_deny what decides the rest. A person changes these
// in iii while the worker runs; the next call an agent makes is checked against them.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import defaultDeny from "./default-deny.json" with { type: "json" };
import { OWN_SESSION_READS } from "./own-session.ts";
import type { OwnSessionRead } from "./own-session.ts";

/**
 * The functions an agent on a stock iii engine can use to reach secrets, a shell on the host, the
 * host's files or the engine itself, by another worker's hand. Each glob comes with why, in
 * `default-deny.json`, so whatever compares a deployment's list against this one reads data, not
 * code.
 */
export const DEFAULT_DENY: readonly string[] = defaultDeny.map(
  (entry) => entry.glob
);

// failure-detail is generated per worker for bound internal reads; agents get their own failures
// through the harness path and never need direct access to this route.

/**
 * The functions an agent may call only when they are marked read-only where they come from: an
 * MCP server's tools through mcp-client, whose server marks each one or not (`readOnlyHint`).
 * A server's tools change without anyone here naming them, so they are judged by the mark.
 */
export const DEFAULT_READ_ONLY_ONLY: readonly string[] = ["mcp::*"];

/**
 * judge::evaluate: one call is one model request over the state it is given (a typical judgment is
 * about a hundred tokens in and ten out; the hub allows up to 8 MiB and five minutes), paid from the
 * operator's model accounts. A person who has agents use TypeSafe for every bounded judgment makes
 * dozens an hour on a busy day, a few hundred at most; 20 a minute and 500 a day leave that alone and
 * stop a loop within a minute.
 */
export const DEFAULT_RATE_LIMITS = [
  { functions: "judge::evaluate", perDay: 500, perMinute: 20 },
] as const;

const ids = (title: string, description: string) =>
  Schema.Array(Schema.String)
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed<readonly string[]>([])));

const forbidden = ["rules", "never"];
export const forbiddenHoldList = (list: string) => forbidden.includes(list);

// The configuration worker rejects these on save. Still read an older entry whole so its
// other restrictions take effect. Hold checks the names itself before touching the gate.
const holdList = Schema.String.check(
  Schema.makeFilter(() => true, {
    toJsonSchema: () => ({ not: { enum: forbidden } }),
  })
);

export const settings = defineSettings({
  description:
    "Choose which functions agents can call and when a person must approve each call.",
  sections: [
    { title: "Access rules", fields: ["mode", "deny"] },
    {
      title: "Read-only checks",
      fields: ["readOnlyOnly", "trustedMcpServers"],
    },
    {
      title: "Rules for default_deny mode",
      fields: ["reviewedWorkers", "reads", "asks", "holdServersAlsoIn"],
    },
    {
      title: "Only in chats a person started",
      fields: [
        "personChats",
        "personTurns",
        "personHarnesses",
        "personAnyHarness",
      ],
    },
    {
      title: "Less in the chats of other harnesses",
      fields: ["limitedToTurns", "limitedNever", "unlimitedHarnesses"],
    },
    { title: "Chats' own files and messages", fields: ["ownSessionReads"] },
    { title: "Without the approval gate", fields: ["changesNeedGate"] },
  ],
  schema: Schema.Struct({
    deny: Schema.Array(Schema.String)
      .annotate({
        title: "Always block",
        description:
          "Block matching functions before checking any other rule, using * for any text and namespace/pattern for one namespace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DENY))),
    readOnlyOnly: Schema.Array(Schema.String)
      .annotate({
        title: "Require a read-only mark",
        description:
          "Let agents use matching functions only while they are marked as only reading, or in default_deny mode once you approve one that needs your approval.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_READ_ONLY_ONLY))
      ),
    trustedMcpServers: Schema.Array(Schema.String)
      .annotate({
        title: "Trusted MCP servers",
        description:
          "Only trust read-only marks on tools from the MCP servers named here, using service-* for every account of one service and leaving the list empty to trust none.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed<readonly string[]>([]))
      ),
    rateLimits: Schema.Array(
      Schema.Struct({
        functions: Schema.String.annotate({
          title: "Functions",
          description:
            "The functions that share this limit, using * for any text and namespace/pattern for one namespace, with only the first matching entry counting for a call.",
        }),
        perMinute: Schema.optionalKey(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
            title: "Calls a minute",
            description:
              "How many calls all agents together may make in one minute before more are refused, or leave it out for no limit per minute.",
          })
        ),
        perDay: Schema.optionalKey(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
            title: "Calls a day",
            description:
              "How many calls all agents together may make in one day, starting at 00:00 UTC, before more are refused, or leave it out for no limit per day.",
          })
        ),
      })
    )
      .annotate({
        title: "Limits on agents' calls",
        description:
          "How often agents may call a function before more calls are refused, with no limit on functions that no entry names.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_RATE_LIMITS))),
    mode: Schema.Literals(["list", "default_deny"])
      .annotate({
        title: "Access mode",
        description:
          "list allows calls that pass the blocking and read-only checks, while default_deny also needs your own choice, the lists below or a reviewed worker’s marks to allow them.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("list" as const))),
    ownSessionReads: Schema.Array(Schema.Literals(OWN_SESSION_READS))
      .annotate({
        title: "Reads kept to the agent's own chat",
        description:
          "Refuse the reads you choose here when an agent uses them on another chat, since a read you leave out can reach any chat's files or messages if the other rules allow it.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(
          Effect.succeed<readonly OwnSessionRead[]>([])
        )
      ),
    changesNeedGate: Schema.Boolean.annotate({
      title: "Refuse changes while the approval gate is away",
      description:
        "As long as approval-gate isn't connected, let agents only read in default_deny mode and call nothing in list mode.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    reviewedWorkers: ids(
      "Reviewed workers",
      "Trust how these workers classify their functions for agents, using name@version to trust only one version."
    ),
    reads: ids(
      "Functions allowed as reads",
      "Let agents call these functions without asking, each written as a function ID or namespace/ID, unless it also needs approval or you chose otherwise for it."
    ),
    asks: ids(
      "Functions that need approval",
      "In default_deny mode, run these functions only once you approve the call or choose Approve always in that chat, and block them while the approval gate does not ask for them."
    ),
    holdServersAlsoIn: Schema.Array(holdList)
      .annotate({
        title: "Other lists for held MCP servers",
        description:
          "Where the gate has more than one list of functions that ask, the others to add the pattern to.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed<readonly string[]>([]))
      ),
    personChats: ids(
      "Functions for chats a person started",
      "In default_deny mode, let agents call these functions only in a chat a person started, each written as a function ID or namespace/ID."
    ),
    personTurns: ids(
      "Functions that also need a person's turn",
      "In default_deny mode, let agents call these functions only in a chat a person started and only while nothing from outside, such as an email, began or joined the current turn."
    ),
    personHarnesses: ids(
      "Harnesses whose chats count",
      "Count only chats that run in the harnesses named here, such as claude-code, as chats a person started, with an empty list counting none."
    ),
    personAnyHarness: ids(
      "Functions open in every harness",
      "For these of the functions above, count chats in any harness, going by who began the turn alone in iii’s own chats, each written as a function ID or namespace/ID."
    ),
    limitedToTurns: ids(
      "Only in a person's turn",
      "In the chats of every harness that is not free of these limits, block matching functions while something from outside, such as an email or a schedule nobody asked for, began or joined the current turn, using * for any text."
    ),
    limitedNever: ids(
      "Never in those chats",
      "In the chats of every harness that is not free of these limits, always block matching functions, using * for any text."
    ),
    unlimitedHarnesses: ids(
      "Harnesses free of these limits",
      "Let chats in the harnesses named here, such as iii, go past the two lists above, with an empty list holding every harness to them."
    ),
  }),
});
