// A made-up proxy with one Claude and one Codex account behind it, and the two vendors' reset
// endpoints as the proxy's api-call reaches them. Nothing here is a real account, id or answer.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";

import { resetsList, resetUse } from "../src/contracts.ts";
import { claudeActive, codexIdle, FIXTURE_NOW } from "./fixtures.ts";
import { harness } from "./harness.ts";
import type { Answer, noteInMemory, Seen } from "./harness.ts";

export const CLAUDE = claudeActive.auth_index;
export const CODEX = codexIdle.auth_index;
export const ORG = "11111111-2222-4333-8444-555555555555";
const HOLDER = "99999999-8888-4777-8666-555555555555";
export const LATER = "2026-03-20T13:46:00Z";

export const PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
export const USAGE_URL =
  "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1";
export const CLAIM_URL = `https://api.anthropic.com/api/organizations/${ORG}/reset_rate_limits`;
export const CREDITS_URL =
  "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
export const CONSUME_URL = `${CREDITS_URL}/consume`;
export const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

interface GrantFields {
  readonly clears?: readonly string[] | undefined;
  readonly cooldown_until?: string;
  readonly ends_at?: string;
  readonly gives_back_weekly?: boolean;
  readonly id?: string;
  readonly paused?: boolean;
  readonly resets_left?: number;
  readonly starts_at?: string;
  readonly type?: string;
  readonly usable_now?: boolean | undefined;
  readonly use_requires_limit?: boolean;
}

interface CreditFields {
  readonly reset_type?: string;
  readonly description?: string;
  readonly expires_at?: string | null;
  readonly id?: string;
  readonly status?: string;
}

/** As JSON writes it: a field set to undefined is not there. */
const jsonOf = (fields: CreditFields | GrantFields) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    JSON.stringify(fields)
  );

export const grant = (fields: GrantFields = {}) =>
  jsonOf({
    clears: ["seven_day"],
    ends_at: LATER,
    id: "grant_week",
    resets_left: 2,
    usable_now: true,
    ...fields,
  });

export const credit = (fields: CreditFields = {}) =>
  jsonOf({
    expires_at: LATER,
    id: "credit_one",
    reset_type: "codex_rate_limits",
    status: "available",
    ...fields,
  });

const ApiCall = Schema.Struct({
  auth_index: Schema.String,
  data: Schema.optionalKey(Schema.String),
  header: Schema.Record(Schema.String, Schema.String),
  method: Schema.String,
  url: Schema.String,
});
const decodeCall = Schema.decodeUnknownSync(ApiCall);
export type ApiCallSeen = typeof ApiCall.Type;

/** What a vendor said, as the proxy's api-call hands it on. */
export const said = (
  body: Schema.Json,
  status = 200,
  /** Seconds it takes. */
  after = 0
): Answer => ({
  ...(after > 0 && { after }),
  body: { body: JSON.stringify(body), header: {}, status_code: status },
});

export const world = (
  given: {
    readonly answers?: Readonly<Record<string, Answer>>;
    /** Answers of one account alone, by its index. */
    readonly answersOf?: Readonly<
      Record<string, Readonly<Record<string, Answer>>>
    >;
    readonly credits?: Schema.JsonArray;
    readonly files?: readonly unknown[];
    readonly grants?: Schema.JsonArray;
    readonly holder?: string;
    readonly notify?: NonNullable<Parameters<typeof harness>[1]>["notify"];
    readonly resetNote?: ReturnType<typeof noteInMemory>;
    readonly now?: number;
    readonly caller?: string | null;
    readonly resetQuota?: Answer;
    readonly state?: MemoryState;
  } = {}
) => {
  const calls: ApiCallSeen[] = [];
  const cleared: unknown[] = [];
  const vendor = new Map<string, Answer>(
    Object.entries({
      [PROFILE_URL]: said({
        account: { email: "active@example.com", uuid: given.holder ?? HOLDER },
        organization: { name: "Example", uuid: ORG },
      }),
      [USAGE_URL]: said({
        cedar_ember: {
          eligible: true,
          grants: given.grants ?? [grant()],
          next_grant_id: null,
        },
        five_hour: { resets_at: LATER, utilization: 0 },
        limits: [
          {
            kind: "weekly_scoped",
            percent: 40,
            resets_at: LATER,
            scope: { model: { display_name: "Fable" } },
          },
        ],
        seven_day: { resets_at: LATER, utilization: 12.5 },
      }),
      [CLAIM_URL]: said({ result: "reset" }),
      [CREDITS_URL]: said({ credits: given.credits ?? [credit()] }),
      [CONSUME_URL]: said({ code: "reset", windows_reset: 2 }),
      [CODEX_USAGE_URL]: said({
        rate_limit: {
          primary_window: {
            limit_window_seconds: 18_000,
            reset_at: 1_774_014_360,
            used_percent: 0,
          },
          secondary_window: {
            limit_window_seconds: 604_800,
            reset_at: 1_774_014_360,
            used_percent: 3,
          },
        },
      }),
      ...given.answers,
    })
  );
  const respond = ({ body, url }: Seen): Answer | undefined => {
    if (url.pathname.endsWith("/reset-quota")) {
      cleared.push(body);
      return given.resetQuota ?? { body: { status: "ok" } };
    }
    if (!url.pathname.endsWith("/api-call")) {
      return undefined;
    }
    const received = decodeCall(body);
    calls.push(received);
    return (
      given.answersOf?.[received.auth_index]?.[received.url] ??
      vendor.get(received.url) ??
      said({ error: "no such address" }, 404)
    );
  };
  const state = given.state ?? memoryState();
  const proxy = harness(
    {
      "auth-files": {
        body: { files: given.files ?? [claudeActive, codexIdle] },
      },
    },
    {
      caller: given.caller === undefined ? "browser:models" : given.caller,
      now: () => given.now ?? FIXTURE_NOW,
      ...(given.notify !== undefined && { notify: given.notify }),
      ...(given.resetNote !== undefined && { resetNote: given.resetNote }),
      respond,
      state,
    }
  );
  const list = async () => {
    const result = await proxy.run(call(resetsList, {}));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success;
  };
  /** What the page reads before it asks the person. */
  const check = async (index: string) => {
    const result = await proxy.run(call(resetsList, { index }));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return result.success.accounts;
  };
  const account = async (index: string) => {
    const { accounts } = await list();
    const found = accounts.find((entry) => entry.index === index);
    assert.ok(found);
    return found;
  };
  /** What the page sends for the first reset it offers a button for. */
  const press = async (index: string) => {
    const found = await account(index);
    assert.ok(found.state === "read", JSON.stringify(found));
    const offer = found.resets.find(
      (reset) => reset.offer !== undefined
    )?.offer;
    assert.ok(offer !== undefined, JSON.stringify(found));
    return { account: found.account, index, offer };
  };
  const use = async (input: typeof resetUse.input.Type) =>
    await proxy.run(call(resetUse, input));
  const spends = () => calls.filter(({ method }) => method === "POST");
  return {
    ...proxy,
    account,
    calls,
    check,
    cleared,
    list,
    press,
    spends,
    state,
    use,
  };
};
