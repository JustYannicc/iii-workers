// An account list shaped like CLIProxyAPI v8.1's `GET /v0/management/auth-files`: the field
// and header names are the proxy's and the vendors'; every value is made up.

export const OBSERVED_AT = "2026-03-14T15:26:40.045+02:00";
export const FIXTURE_NOW = Date.parse("2026-03-14T12:00:00Z");

export const claudeSpent = {
  account: "spent@example.com",
  account_type: "oauth",
  auth_index: "aaaaaa1111111111",
  cooldowns: [
    {
      reason: "credential_quota",
      remaining_seconds: 3600,
      retry_at: "2026-03-14T14:00:00.5Z",
      scope: "credential",
    },
    {
      backoff_level: 0,
      http_status: 429,
      model_key: "claude-sonnet-5-5",
      reason: "quota",
      remaining_seconds: 3600,
      retry_at: "2026-03-14T14:00:00.5Z",
      scope: "model",
    },
  ],
  disabled: false,
  email: "spent@example.com",
  failed: 1,
  id: "claude-spent.json",
  label: "spent@example.com",
  model_quotas: {
    "claude-sonnet-5-5": {
      observed_at: "2026-03-14T09:00:00.7+02:00",
      signals: {
        "Anthropic-Ratelimit-Unified-7d-Reset": "1796000000",
        "Anthropic-Ratelimit-Unified-7d-Status": "rejected",
        "Anthropic-Ratelimit-Unified-7d-Utilization": "1.0",
      },
    },
  },
  name: "claude-spent.json",
  next_retry_after: "2026-03-14T16:00:00.5+02:00",
  path: "/data/auths/claude-spent.json",
  provider: "claude",
  quota: {
    observed_at: "2026-03-14T09:00:00.7+02:00",
    signals: {
      "Anthropic-Ratelimit-Unified-7d-Reset": "1796000000",
      "Anthropic-Ratelimit-Unified-7d-Status": "rejected",
      "Anthropic-Ratelimit-Unified-7d-Surpassed-Threshold": "1.0",
      "Anthropic-Ratelimit-Unified-7d-Utilization": "1.0",
      "Anthropic-Ratelimit-Unified-Overage-Status": "rejected",
      "Anthropic-Ratelimit-Unified-Representative-Claim": "seven_day",
      "Anthropic-Ratelimit-Unified-Reset": "1796000000",
      "Anthropic-Ratelimit-Unified-Status": "rejected",
      "Retry-After": "3600",
    },
  },
  recent_requests: [
    { failed: 0, success: 3, time: "19:30-19:40" },
    { failed: 1, success: 0, time: "19:40-19:50" },
  ],
  runtime_only: false,
  source: "file",
  status: "error",
  status_message:
    '{"type":"error","error":{"type":"rate_limit_error","message":"Limit reached for spent@example.com."},"request_id":"req_1"}',
  success: 3,
  type: "claude",
  unavailable: true,
};

export const claudeActive = {
  account: "active@example.com",
  auth_index: "bbbbbb2222222222",
  cooldowns: [],
  disabled: false,
  email: "active@example.com",
  failed: 0,
  id: "claude-active.json",
  label: "active@example.com",
  model_quotas: {},
  name: "claude-active.json",
  path: "/data/auths/claude-active.json",
  provider: "claude",
  quota: {
    observed_at: "2026-03-14T15:26:39.9+02:00",
    signals: {
      "Anthropic-Ratelimit-Unified-7d-Reset": "1798000000",
      "Anthropic-Ratelimit-Unified-7d-Status": "allowed_warning",
      "Anthropic-Ratelimit-Unified-7d-Utilization": "0.85",
      "Anthropic-Ratelimit-Unified-7d_oi-Usage-Scope": "0123456789ab",
      "Anthropic-Ratelimit-Unified-Status": "allowed_warning",
    },
  },
  recent_requests: [
    { failed: 0, success: 7, time: "19:30-19:40" },
    { failed: 0, success: 9, time: "19:40-19:50" },
  ],
  status: "active",
  status_message: "",
  success: 16,
  unavailable: false,
};

export const codexIdle = {
  account: "codex@example.com",
  auth_index: "cccccc3333333333",
  cooldowns: [],
  disabled: false,
  email: "codex@example.com",
  failed: 0,
  id: "codex-codex.json",
  id_token: {
    chatgpt_account_id: "acct-secret-id",
    chatgpt_subscription_active_start: "2026-11-01T00:00:00Z",
    chatgpt_subscription_active_until: "2027-01-01T00:00:00Z",
    plan_type: "plus",
  },
  label: "codex@example.com",
  name: "codex-codex.json",
  path: "/data/auths/codex-codex.json",
  provider: "codex",
  quota: { signals: {} },
  recent_requests: [],
  status: "active",
  success: 0,
  unavailable: false,
  websockets: true,
};

/** An API key from the proxy's config: the proxy puts the key itself in `account`. */
export const apiKey = {
  account: "sk-the-api-key-itself",
  account_type: "api_key",
  auth_index: "dddddd4444444444",
  disabled: true,
  id: "xai-key",
  name: "xai-key",
  provider: "xai",
  status: "disabled",
  unavailable: false,
};

export const accountList = {
  files: [claudeSpent, claudeActive, codexIdle, apiKey],
  observed_at: OBSERVED_AT,
};

export const versionHeaders = {
  "x-cpa-build-date": "2026-01-01T00:00:00Z",
  "x-cpa-commit": "abc1234",
  "x-cpa-version": "v8.1.0",
};
