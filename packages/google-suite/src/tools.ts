// What Google's Workspace MCP servers answer beside a tool's result, as a description's `api.tools`
// says it (connect's README, Tools of the service's own): how a person's no, an administrator's
// block and a spent quota read, and the day Google counts in. The same for every product.
import type { Service } from "connect/service";

type Tools = NonNullable<Service["api"]["tools"]>;

/** Google's error in the result of a call that failed. Google leaves it out for some services. */
const ERROR = "/_meta/google.com~1error";

const PERSON = ["UserDeniedAction"];
const ADMINISTRATOR = ["AdminPolicyBlock"];
/** A quota's codes, of the newer APIs and the older ones. */
const LIMIT = [
  "RESOURCE_EXHAUSTED",
  "RATE_LIMIT_EXCEEDED",
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
  "dailyLimitExceeded",
];

/** https://developers.google.com/workspace/guides/mcp-elicitation, "Error handling and parameter binding" */
const errors: NonNullable<Tools["errors"]> = {
  administrator: {
    codes: ADMINISTRATOR,
    texts: [
      "Action could not be completed. Your administrator has blocked third-party agents from performing this action.",
    ],
  },
  at: [
    `${ERROR}/details/0/reason`,
    `${ERROR}/details/1/reason`,
    `${ERROR}/status`,
  ],
  // google.rpc.Code, after the reasons that say more.
  codes: [
    ...PERSON,
    ...ADMINISTRATOR,
    ...LIMIT,
    "ABORTED",
    "ALREADY_EXISTS",
    "CANCELLED",
    "DATA_LOSS",
    "DEADLINE_EXCEEDED",
    "FAILED_PRECONDITION",
    "INTERNAL",
    "INVALID_ARGUMENT",
    "NOT_FOUND",
    "OUT_OF_RANGE",
    "PERMISSION_DENIED",
    "UNAUTHENTICATED",
    "UNAVAILABLE",
    "UNIMPLEMENTED",
    "UNKNOWN",
  ],
  limit: { codes: LIMIT },
  person: {
    codes: PERSON,
    texts: ["Action canceled. The user declined the confirmation request."],
  },
  status_at: `${ERROR}/code`,
};

/** The same page, "Approval choices reference". Both choices apply to this call alone. */
const QUESTIONS = { allows: ["ALLOW_ONCE"], refuses: ["DENY_ONCE"] };

/** Calls a day for each product, from every account and failed ones included, on the tier without billing. */
const MOST_A_DAY = 5000;

/**
 * A product's MCP server as its worker's description gives it: its address, the tools the worker
 * calls, those of them Google counts as several requests (the product's quota page, "MCP toolset
 * quotas"), and every permission Google lists for that server, so a tool added later needs no new
 * sign-in (https://developers.google.com/workspace/guides/configure-mcp-servers).
 */
export const googleTools = ({
  counts = {},
  names,
  scopes,
  url,
}: {
  readonly counts?: Readonly<Record<string, number>>;
  readonly names: readonly string[];
  readonly scopes: readonly string[];
  readonly url: string;
}): Tools => ({
  day: { counts, most: MOST_A_DAY, time_zone: "America/Los_Angeles" },
  errors,
  names,
  questions: QUESTIONS,
  scopes,
  url,
});
