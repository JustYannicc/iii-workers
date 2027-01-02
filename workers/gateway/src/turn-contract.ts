// One model turn the front door relayed, as facts: who asked, which model, how it went, the
// tokens. Never the text of the request or the answer, never a key.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { EstimateReason, priceStatus } from "./cap-contract.ts";

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Box = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u)
).annotate({
  description: "The caller's X-Signalbox-Box label, for recording only.",
});

export const Turn = Schema.Struct({
  box: Schema.optionalKey(Box),
  client: Schema.String.annotate({
    description:
      "The caller's key, as key-<first 6 of its SHA-256>; never the key",
  }),
  conversation: Schema.String.annotate({
    description:
      "The conversation the turn belongs to: the tool's thread id when it sends one (hashed), else the client and tool",
  }),
  cleanup: Schema.optionalKey(
    Schema.Struct({
      answerCharacters: Count,
      characters: Count,
      model: Schema.optionalKey(Schema.String),
      result: Schema.Literals(["cleaned", "unchanged", "skipped"]),
    }).annotate({
      description:
        "A dictation the voice worker answered for: the text's length before and after, the model Voice used, and whether the text was cleaned, came back unchanged (nothing to change, under four words, or clean-up is off in Voice) or was handed back because the clean-up failed. Never the text.",
    })
  ),
  closedBy: Schema.optionalKey(
    Schema.Literal("socket").annotate({
      description:
        "The socket ended before the response had its own ending. Duration is an upper bound.",
    })
  ),
  durationMs: Schema.Int,
  firstByteMs: Schema.optionalKey(Schema.Int),
  instance: Schema.String,
  method: Schema.String,
  model: Schema.optionalKey(Schema.String),
  outcome: Schema.Literals([
    "completed",
    "client-gone",
    "interrupted",
    "upstream-failed",
    "timed-out",
  ]),
  priority: Schema.optionalKey(
    Schema.Literals(["high", "normal", "low"]).annotate({
      description:
        "The caller's priority from its X-Signalbox-Priority header, which is not passed to the proxy. The recorded priority does not affect routing.",
    })
  ),
  path: Schema.String.annotate({
    description: "The request's path, without its query",
  }),
  proxyTrace: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The proxy's X-Cpa-Trace-Id, to find its own record of the request",
    })
  ),
  requestAttribution: Schema.optionalKey(
    Schema.Literals([
      "prewarm",
      "client-event",
      "preparation",
      "ambiguous",
      "unknown",
    ]).annotate({
      description:
        "How the proxy response was linked to a request. Ambiguous preparation or generation is recorded separately.",
    })
  ),
  responseKey: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)).annotate({
      description:
        "The first 32 hex digits of the SHA-256 of the upstream response ID.",
    })
  ),
  speech: Schema.optionalKey(
    Schema.Struct({
      bytes: Count,
      characters: Count,
      durationSecs: Schema.optionalKey(Schema.Finite),
      fellBack: Schema.optionalKey(Schema.Boolean),
      model: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
    }).annotate({
      description:
        "A text the voice worker read aloud: its length, the sound's size and length, the model and provider Voice used, and whether another voice had to stand in. Never the text.",
    })
  ),
  status: Schema.optionalKey(Schema.Int),
  streamed: Schema.Boolean,
  upstreamSent: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "The HTTP request was flushed to the upstream connection or the proxy replied.",
    })
  ),
  tokens: Schema.optionalKey(
    Schema.Struct({
      cacheRead: Schema.optionalKey(Count),
      cacheWrite: Schema.optionalKey(Count),
      input: Schema.optionalKey(Count),
      output: Schema.optionalKey(Count),
      reasoning: Schema.optionalKey(Count),
      total: Schema.optionalKey(Count),
    })
  ),
  tool: Schema.optionalKey(
    Schema.String.annotate({
      description: "The caller's user agent, its first word",
    })
  ),
  ...priceStatus,
  estimateReason: Schema.optionalKey(EstimateReason),
  chargedInput: Schema.optionalKey(Schema.NullOr(Count)),
  chargedOutput: Schema.optionalKey(Schema.NullOr(Count)),
  estimatedUsd: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  usageUnknown: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description: "The relay ended without any provider token counts.",
    })
  ),
  usageEstimated: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The cap includes an estimated or unbounded charge. See estimateReason and the charged amounts.",
    })
  ),
  transport: Schema.optionalKey(Schema.Literals(["websocket", "http"])),
  websocket: Schema.Boolean,
});
export type TurnFacts = typeof Turn.Type;

export const SocketError = Schema.Struct({
  attribution: Schema.Literals(["client-event", "unattributed"]),
  instance: Schema.String,
  status: Schema.optionalKey(Schema.Int),
});
export type SocketErrorFacts = typeof SocketError.Type;

export const turn = defineFunction({
  description:
    "Records one model turn the front door relayed: caller, model, outcome, timings and tokens, never text. Called by the gateway itself; observe it to react to turns.",
  id: "gateway::turn",
  input: Turn,
  output: Schema.Struct({}),
  private: true,
});
