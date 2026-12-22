// Wire names only. Refresh each set from its own serializer or create
// parameters. Exclude SDK header arguments and serde-skipped fields.
const names = (text: string) => text.trim().split(/\s+/u);

// openai/openai-node src/resources/responses/responses.ts
// blob 4d666ce17ccaa68d687d230e8c0f746d41f11fa4, ResponseCreateParamsBase
// and ResponseCreate (WebSocket).
const responses = names(`
  access_programs background background_options context_management conversation
  image include input instructions max_output_tokens max_tool_calls metadata
  model moderation parallel_tool_calls previous_response_id prompt
  prompt_cache_key prompt_cache_options prompt_cache_retention reasoning
  safety_identifier service_tier storage_routing store stream stream_options
  temperature text tool_choice tools top_logprobs top_p truncation user
`);

// openai/openai-node src/resources/chat/completions/completions.ts
// blob 11bb2c01079ab352d386676c3ada4cb028b4f989, ChatCompletionCreateParamsBase.
const chat = names(`
  messages model audio frequency_penalty function_call functions logit_bias
  logprobs max_completion_tokens max_tokens metadata modalities moderation n
  parallel_tool_calls prediction presence_penalty prompt_cache_key
  prompt_cache_options prompt_cache_retention reasoning_effort response_format
  safety_identifier seed service_tier stop store stream stream_options
  temperature tool_choice tools top_logprobs top_p user verbosity web_search_options
`);

// anthropics/anthropic-sdk-typescript src/resources/{,beta/}messages/messages.ts
// MessageCreateParamsBase, blobs 4d416134509f0dc576b4bece136d511a8d748030
// and 646917124d000c3a01908ddd63e1c568e70b26c5. Include legacy output_format.
const messages = names(`
  max_tokens messages model cache_control container diagnostics inference_geo
  metadata output_config service_tier speed stop_sequences stream system
  thinking tool_choice tools
`);
const beta = [
  ...messages,
  ...names(`
  billing_policy compaction context_management fallback_credit_token fallbacks
  mcp_servers output_format thread
`),
];

// openai/codex rust-v0.178.0 codex-rs/codex-api/src/common.rs
// blob 16a0f5bb4b7935c6683e410a0f80d89bfb54c688, ResponsesApiRequest
// and ResponseCreateWsRequest.
const codex = names(`
  model stream service_tier input tools tool_choice parallel_tool_calls
  reasoning store stream_options include prompt_cache_key prompt_cache_options
  text client_metadata access_programs request_country
`);
export const codexSocket = [
  ...codex,
  "type",
  "previous_response_id",
  "generate",
];

// Claude Code interactive requests can also include safeguards.
export const claude = [...beta, "safeguards"];

export const clientFields = {
  responses,
  websocket: [...responses, "type", "generate", "stream_id"],
  chat,
  messages,
  beta,
  codex,
  codexSocket,
  claude,
  extensions: names(`
    event_id candidateCount candidate_count generationConfig generation_config
    max_reasoning_tokens temperature top_p top_k file_id vector_store_ids
    container_id assistant_id thread_id session_id prompt_id
  `),
};
