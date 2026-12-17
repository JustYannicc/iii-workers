import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";
import { defineFunction } from "iii-effect/contract";

import type { Delivery, DeliveryResult } from "./outbox.ts";

const MessageInput = Schema.Struct({
  channel: Schema.String,
  client_msg_id: Schema.String,
  link_names: Schema.Boolean,
  mrkdwn: Schema.Boolean,
  parse: Schema.Literals(["none"]),
  text: Schema.String,
  thread_ts: Schema.NullOr(Schema.String),
  unfurl_links: Schema.Boolean,
  unfurl_media: Schema.Boolean,
});
const SlackResponse = Schema.Struct({
  ok: Schema.Boolean,
  ts: Schema.optionalKey(Schema.String),
});
const MessagePayload = Schema.Struct({
  action: Schema.optionalKey(
    Schema.Literals(["opened", "updated", "recovered"])
  ),
  details: Schema.optionalKey(Schema.String),
  eventId: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.Literals(["warning", "critical"])),
  text: Schema.optionalKey(Schema.String),
});

// iii's stock Slack worker is implemented in Rust and publishes no TypeScript
// contract package. This narrow caller contract mirrors PostMessageReq from
// iii-hq/workers/slack/src/functions/chat.rs, including only fields used here.
const postMessage = defineFunction({
  description: "Post a plain-text Watch alert through iii's Slack worker.",
  id: "slack::chat::post-message",
  input: MessageInput,
  output: SlackResponse,
});

export interface DeliveryConfig {
  readonly channel: string;
  readonly modelsUrl: string;
  readonly runbookUrl: string;
  readonly owner: string;
}

const UUID_V4 =
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu;
const SAFE_LABEL = /^[a-z\d][a-z\d._:-]{0,95}$/iu;
const SAFE_OWNER = /^[a-z\d][a-z\d ._-]{0,79}$/iu;
const CHANNEL_ID = /^[CGD][A-Z\d]{2,63}$/u;
const MAX_TEXT_LENGTH = 12_000;
const parsePayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(MessagePayload)
);

const safeUrl = (value: string): string | undefined => {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      return undefined;
    }
    return url.toString();
  } catch {
    return undefined;
  }
};

const scrubText = (value: string): string => {
  const sanitized = value
    .replaceAll(/\b[A-Z\d._%+-]+@[A-Z\d.-]+\.[A-Z]{2,}\b/giu, "[email]")
    .replaceAll(/<@[A-Z\d]+(?:\|[^>]*)?>/giu, "[mention]")
    .replaceAll(/\bU[A-Z\d]{8,}\b/gu, "[user]")
    .replaceAll(/\baccount(?:\s+|=)[A-Z\d._-]+\b/giu, "account [redacted]")
    .replaceAll(/\bxox[baprs]-[A-Z\d-]+\b/giu, "[credential]")
    .replaceAll(/https?:\/\/[^\s<>]+/giu, "[link]")
    .replaceAll(/[*_~`]/gu, "");
  return Array.from(sanitized, (character) => {
    const point = character.codePointAt(0) ?? 0;
    const directionalControl =
      (point >= 0x20_2a && point <= 0x20_2e) ||
      (point >= 0x20_66 && point <= 0x20_69);
    return (point === 9 || point === 10 || (point >= 32 && point !== 127)) &&
      !directionalControl
      ? character
      : " ";
  })
    .join("")
    .slice(0, MAX_TEXT_LENGTH);
};

const digestText = (text: string | undefined): string | undefined => {
  if (text === undefined) {
    return undefined;
  }
  const sanitized = scrubText(text).trim();
  return sanitized.length > 0 ? sanitized : undefined;
};

const incidentText = (
  payload: typeof MessagePayload.Type,
  deliveryKind: Delivery["kind"],
  config: DeliveryConfig
): string | undefined => {
  const { action } = payload;
  const { provider } = payload;
  const { kind } = payload;
  if (
    action === undefined ||
    provider === undefined ||
    kind === undefined ||
    !SAFE_LABEL.test(provider) ||
    !SAFE_LABEL.test(kind) ||
    payload.eventId === undefined ||
    (deliveryKind === "incident" && payload.severity === undefined)
  ) {
    return undefined;
  }

  const expectedAction =
    deliveryKind === "incident"
      ? action === "opened" || action === "updated"
      : action === "recovered";
  if (!expectedAction) {
    return undefined;
  }

  const modelsUrl = safeUrl(config.modelsUrl);
  const runbookUrl = safeUrl(config.runbookUrl);
  const owner = scrubText(config.owner).trim();
  if (
    modelsUrl === undefined ||
    runbookUrl === undefined ||
    owner.length === 0 ||
    !SAFE_OWNER.test(owner)
  ) {
    return undefined;
  }

  let heading: string;
  if (deliveryKind === "recovery") {
    heading = "RECOVERED";
  } else if (payload.severity === "critical") {
    heading = "CRITICAL";
  } else {
    heading = "WARNING";
  }
  const details = scrubText(payload.details ?? "").trim();
  const summary = details.length > 0 ? ` ${details}` : "";
  return `${heading} · ${provider} · ${kind} · ${action}.${summary} On-call: ${owner}. Models: ${modelsUrl} · Runbook: ${runbookUrl}`;
};

const messageText = (
  delivery: Delivery,
  config: DeliveryConfig
): string | undefined => {
  if (delivery.payload.length > 32_000) {
    return undefined;
  }
  const owner = scrubText(config.owner).trim();
  if (owner.length === 0 || !SAFE_OWNER.test(owner)) {
    return undefined;
  }
  const payload = parsePayload(delivery.payload);
  if (payload._tag === "None") {
    return undefined;
  }
  if (delivery.kind === "digest") {
    if (payload.value.kind !== "digest") {
      return undefined;
    }
    const text = digestText(payload.value.text);
    return text === undefined ? undefined : `${text}\nOn-call: ${owner}`;
  }
  if (payload.value.eventId !== delivery.eventId) {
    return undefined;
  }
  return incidentText(payload.value, delivery.kind, config);
};

const PERMANENT_CODES = new Set([
  "FORBIDDEN",
  "denied",
  "function_not_found",
  "held",
  "invalid_input",
]);
const PERMANENT_SLACK_ERRORS = [
  "account_inactive",
  "channel_not_found",
  "invalid_auth",
  "invalid_arguments",
  "is_archived",
  "missing_scope",
  "not_in_channel",
  "token_revoked",
];

const isPermanentFailure = (failure: CallFailed): boolean => {
  if (PERMANENT_CODES.has(failure.code)) {
    return true;
  }
  const message = failure.message.toLowerCase();
  return PERMANENT_SLACK_ERRORS.some((part) => message.includes(part));
};

const failedDelivery = (failure: CallFailed): DeliveryResult => ({
  failure: isPermanentFailure(failure) ? "permanent" : "transient",
  kind: "failed",
});

/** Send one already-claimed outbox item through iii's stock Slack worker. */
export const deliver = (
  delivery: Delivery,
  config: DeliveryConfig
): Effect.Effect<DeliveryResult, never, IIIWorker> => {
  const text = messageText(delivery, config);
  if (
    text === undefined ||
    !UUID_V4.test(delivery.eventId) ||
    !CHANNEL_ID.test(config.channel)
  ) {
    return Effect.succeed({ failure: "permanent", kind: "failed" });
  }

  const input = {
    channel: config.channel,
    client_msg_id: delivery.eventId,
    link_names: false,
    mrkdwn: false,
    parse: "none" as const,
    text,
    thread_ts: delivery.threadTs,
    unfurl_links: false,
    unfurl_media: false,
  };

  return call(postMessage, input).pipe(
    Effect.map((response): DeliveryResult =>
      response.ts === undefined ||
      !response.ok ||
      !/^\d{10,}\.\d{6}$/u.test(response.ts)
        ? { failure: "permanent", kind: "failed" }
        : { kind: "sent", threadTs: response.ts }
    ),
    // Swallowed on purpose: record the retry or dead letter and alarm without logging private Slack errors.
    Effect.catchTag("CallFailed", (failure) =>
      Effect.succeed(failedDelivery(failure))
    )
  );
};
