// Codex's reset credits: the ones OpenAI lists for an account, and the request that redeems one.
// Follows T3 Code (https://github.com/pingdotgg/t3code, apps/server/src/usage/cliproxyApi.ts),
// Copyright (c) 2026 T3 Tools Inc., MIT; see NOTICE.
import { Effect, Option, Schema } from "effect";

import { present, withoutEmails } from "./fields.ts";
import { fromUnix, toUtc } from "./limits.ts";
import { decodeId, ended, MaybeMoment, windowOf } from "./resets-ask.ts";
import type {
  Ask,
  Grant,
  Limits,
  Reading,
  ResetFile,
  Unknown,
  Vendor,
} from "./resets-ask.ts";

const CREDITS = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const USAGE = "https://chatgpt.com/backend-api/wham/usage";

const Credit = Schema.Struct({
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  expires_at: MaybeMoment,
  id: Schema.NonEmptyString,
  reset_type: Schema.Literal("codex_rate_limits"),
  status: Schema.String,
});
const decodeCredit = Schema.decodeUnknownOption(Credit);
const Credits = Schema.Struct({ credits: Schema.Array(Schema.Unknown) });

const wordsOf = (text: string | null | undefined) => {
  const words = withoutEmails(text ?? "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return words === "" ? undefined : words.slice(0, 160);
};

/** With these a credit's own status says how a use of it ended. */
const SETTLED = new Set(["available", "redeemed"]);

const readCodex = (ask: Ask, file: ResetFile, now: number) =>
  Effect.gen(function* readCodexResets() {
    const workspace = file.id_token?.chatgpt_account_id?.trim() ?? "";
    const seat = file.email?.trim().toLowerCase() ?? "";
    // Without the address one seat of a workspace cannot be told from another.
    if (workspace === "" || seat === "") {
      return yield* Effect.fail<Unknown>("no_account_id");
    }
    const { credits } = yield* ask(CREDITS, Credits);
    const grants: Grant[] = [];
    let unreadable = 0;
    const unsettled: (string | undefined)[] = [];
    for (const raw of credits) {
      const credit = decodeCredit(raw);
      if (credit._tag === "None") {
        unreadable += 1;
        unsettled.push(Option.getOrUndefined(decodeId(raw))?.id);
      } else if (
        credit.value.status === "available" &&
        !ended(credit.value.expires_at, now)
      ) {
        const says = wordsOf(credit.value.description);
        grants.push({
          id: credit.value.id,
          left: 1,
          // OpenAI names no window for a credit, only its own sentence about it.
          refills: "not_stated",
          until: toUtc(credit.value.expires_at),
          ...present({ says }),
        });
      } else if (
        // A use of it is under way, also when its end passes meanwhile.
        credit.value.status === "redeeming" ||
        // A status nobody knows may say the same, but not of a credit that is over.
        !(
          SETTLED.has(credit.value.status) ||
          ended(credit.value.expires_at, now)
        )
      ) {
        unsettled.push(credit.value.id);
      }
    }
    return {
      grants,
      // Every seat of a workspace has the workspace's id: the sign-in's address tells them apart.
      identity: `${workspace}/${seat}`,
      unreadable,
      unsettled,
    } satisfies Reading;
  });

const CodexWindow = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({
      limit_window_seconds: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
      reset_at: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
      used_percent: Schema.Finite,
    })
  )
);
const CodexLimits = Schema.Struct({
  rate_limit: Schema.NullOr(
    Schema.Struct({
      primary_window: CodexWindow,
      secondary_window: CodexWindow,
    })
  ),
});

const codexWindow = (
  name: string,
  window: typeof CodexWindow.Type | undefined
): Limits["windows"] => {
  const seconds = window?.limit_window_seconds ?? undefined;
  return windowOf(
    name,
    window?.used_percent,
    fromUnix(window?.reset_at ?? undefined),
    seconds === undefined ? undefined : Math.round(seconds / 60)
  );
};

const Consumed = Schema.fromJsonString(Schema.Struct({ code: Schema.String }));
const decodeConsumed = Schema.decodeUnknownOption(Consumed);

export const codex: Vendor = {
  headers: (file) => ({
    Authorization: "Bearer $TOKEN$",
    "Chatgpt-Account-Id": file.id_token?.chatgpt_account_id ?? "",
    "Content-Type": "application/json",
    "OpenAI-Beta": "codex-1",
    Originator: "Codex Desktop",
  }),
  limits: (ask) =>
    ask(USAGE, CodexLimits).pipe(
      Effect.map(({ rate_limit: limit }) => [
        ...codexWindow("primary", limit?.primary_window),
        ...codexWindow("secondary", limit?.secondary_window),
      ])
    ),
  read: readCodex,
  use: (_reading, grant, request) => ({
    data: { credit_id: grant, redeem_request_id: request },
    url: `${CREDITS}/consume`,
  }),
  word: (body) => {
    const consumed = decodeConsumed(body);
    return consumed._tag === "Some" ? consumed.value.code : undefined;
  },
};
