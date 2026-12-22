import type { Schema } from "effect";
import { isObjectOrArray } from "effect/Predicate";

type Selection = (value: Schema.Json) => boolean;

const present: Selection = (value) => value !== null;
const active: Selection = (value) =>
  value !== null && (!isObjectOrArray(value) || Object.keys(value).length > 0);
const multiple: Selection = (value) => value !== null && value !== 1;
const generation: Selection = (value) => {
  if (!active(value)) {
    return false;
  }
  if (!isObjectOrArray(value)) {
    return true;
  }
  return Object.entries(value).some(
    ([key, count]) =>
      (key !== "candidateCount" && key !== "candidate_count") || count !== 1
  );
};
const continuation: Selection = (value) => {
  if (!active(value)) {
    return false;
  }
  return (
    !isObjectOrArray(value) ||
    Object.entries(value).some(
      ([key, mode]) => key !== "type" || mode !== "create"
    )
  );
};

// The first active selection wins, independent of the caller's key order.
// Even an empty search options object requests search. A null country
// explicitly disables inferring a country from the connection.
const selections = {
  compaction: present,
  thread: continuation,
  functions: active,
  function_call: (value) =>
    active(value) && value !== "none" && value !== "auto",
  web_search_options: present,
  n: multiple,
  candidateCount: multiple,
  candidate_count: multiple,
  generationConfig: generation,
  generation_config: generation,
  modalities: (value) =>
    active(value) &&
    !(Array.isArray(value) && value.every((mode) => mode === "text")),
  audio: active,
  output_format: active,
  container: active,
  stream_id: present,
  max_tool_calls: present,
  max_reasoning_tokens: present,
  inference_geo: present,
  storage_routing: active,
  request_country: () => true,
  billing_policy: active,
  fallback_credit_token: active,
  fallbacks: active,
  moderation: active,
  prompt_cache_retention: present,
} satisfies Record<string, Selection>;

const omit = (reason: string) => ({ reason });

// Keep local uses and rewrites explicit. Unknown extensions never enter
// the shared account body. A caller's fields retain their original order.
export const requestFields = {
  ...selections,
  generate: "prepare",
  model: "canonical",
  type: "envelope",
  prompt_cache_key: "affinity",
  stream: "stream",
  stream_options: "usage",
  store: "stateless",
  background: "foreground",
  prompt: "invalid",
  previous_response_id: "reference",
  conversation: "reference",
  file_id: "reference",
  vector_store_ids: "reference",
  container_id: "reference",
  assistant_id: "reference",
  thread_id: "reference",
  mcp_servers: "reference",
  session_id: "reference",
  prompt_id: "reference",
  client_metadata: omit("Keep client traces local."),
  metadata: omit("Do not attach caller labels to a shared account."),
  user: omit("Keep end-user identities local."),
  safety_identifier: omit(
    "Do not attribute shared requests to a caller's identifier."
  ),
  event_id: omit("The upstream POST has no client event correlation."),
  service_tier: omit("The pool chooses the processing tier."),
  speed: omit("The pool chooses the inference speed."),
  access_programs: omit("Only the shared subscription's standing applies."),
  context_management: omit(
    "Clients supply their own edits by default. The pool cannot guarantee them."
  ),
  diagnostics: omit("No shared cache history for client diagnostics."),
  safeguards: omit(
    "Client tool safeguards cannot be transferred to the shared account."
  ),
  prediction: omit("Prediction is an optional acceleration hint."),
  image: omit("The provider chooses image context compression."),
  background_options: omit("Only foreground requests are admitted."),
  prompt_cache_options: omit(
    "Cache breakpoints and requested minimum lifetimes are hints."
  ),
  input: "copy",
  messages: "copy",
  instructions: "copy",
  system: "copy",
  tool_choice: "copy",
  tools: "copy",
  parallel_tool_calls: "copy",
  response_format: "copy",
  text: "copy",
  max_tokens: "copy",
  max_output_tokens: "copy",
  max_completion_tokens: "copy",
  temperature: "copy",
  top_p: "copy",
  top_k: "copy",
  stop: "copy",
  stop_sequences: "copy",
  seed: "copy",
  frequency_penalty: "copy",
  presence_penalty: "copy",
  reasoning: "copy",
  reasoning_effort: "copy",
  include: "copy",
  truncation: "copy",
  thinking: "copy",
  output_config: "copy",
  cache_control: "copy",
  verbosity: "copy",
  logprobs: "copy",
  top_logprobs: "copy",
  logit_bias: "copy",
} as const;

const rules = new Map(Object.entries(requestFields));
export const sharedReference = (key: string) => rules.get(key) === "reference";
export const copiedField = (key: string) => {
  const rule = rules.get(key);
  return rule === "copy" || rule === "stream" || rule === "usage";
};

const selectionNames = Object.keys(selections).filter(
  (key): key is keyof typeof selections => Object.hasOwn(selections, key)
);
export type RefusedField = keyof typeof selections | "generate" | "stream";

export const fieldRefusals = () => {
  const counts = new Map<RefusedField, number>();
  return {
    record: (field: RefusedField) => {
      if (
        field === "generate" ||
        field === "stream" ||
        Object.hasOwn(selections, field)
      ) {
        counts.set(field, Math.min(65_535, (counts.get(field) ?? 0) + 1));
      }
    },
    snapshot: () => (counts.size > 0 ? Object.fromEntries(counts) : undefined),
  };
};

export const unsupportedField = (
  body: Schema.JsonObject,
  websocket: boolean
): RefusedField | undefined => {
  for (const key of selectionNames) {
    const value = body[key];
    if (value !== undefined && selections[key](value)) {
      return key;
    }
  }
  return websocket && body.stream === false ? "stream" : undefined;
};
