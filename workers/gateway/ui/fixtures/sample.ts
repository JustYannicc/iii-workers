// A made-up account list in the shape gateway::accounts::list returns, for the page's tests and for
// looking at the page outside the console. Every name, plan and figure is invented.
import type { AccountList } from "../src/types.ts";

/** The moment the sample is read at. */
export const SAMPLE_NOW = Date.parse("2026-03-14T12:00:00Z");

export const sampleList: AccountList = {
  accounts: [
    {
      available: true,
      cooldowns: [],
      enabled: true,
      index: "aaaaaa1111111111",
      kind: "claude",
      label: "claude-work",
      limits: {
        observedAt: "2026-03-14T11:58:00Z",
        signals: {},
        status: "allowed",
        windows: [
          {
            leftPercent: 51,
            name: "7d",
            resetsAt: "2026-03-16T08:00:00Z",
            status: "allowed",
            usedPercent: 49,
          },
          {
            leftPercent: 74,
            name: "5h",
            resetsAt: "2026-03-14T15:00:00Z",
            status: "allowed",
            usedPercent: 26,
          },
        ],
      },
      modelLimits: {},
      plan: "default_claude_max_20x",
      status: "active",
    },
    {
      available: false,
      cooldowns: [
        {
          reason: "credential_quota",
          remainingSeconds: 7200,
          retryAt: "2026-03-14T14:00:00Z",
          scope: "credential",
        },
      ],
      enabled: true,
      index: "bbbbbb2222222222",
      kind: "claude",
      label: "claude-spare",
      lastError: "rate_limit_error: Limit reached for [email].",
      limits: {
        observedAt: "2026-03-14T10:00:00Z",
        signals: {},
        status: "rejected",
        windows: [
          {
            leftPercent: 0,
            limitReached: true,
            name: "7d",
            resetsAt: "2026-03-15T09:00:00Z",
            status: "rejected",
            usedPercent: 100,
          },
        ],
      },
      modelLimits: {},
      nextRetryAt: "2026-03-14T14:00:00Z",
      plan: "default_claude_max_20x",
      status: "error",
    },
    {
      available: false,
      cooldowns: [],
      enabled: true,
      index: "cccccc3333333333",
      kind: "claude",
      label: "claude-old",
      lastError: "authentication_error: OAuth token has expired.",
      limits: { signals: {}, windows: [] },
      modelLimits: {},
      status: "error",
    },
    {
      available: true,
      cooldowns: [
        {
          httpStatus: 429,
          model: "gpt-6-codex",
          reason: "quota",
          remainingSeconds: 1800,
          retryAt: "2026-03-14T12:30:00Z",
          scope: "model",
        },
      ],
      enabled: true,
      index: "dddddd4444444444",
      kind: "codex",
      label: "codex-main",
      limits: {
        observedAt: "2026-03-14T11:50:00Z",
        signals: {},
        windows: [
          {
            leftPercent: 18,
            name: "primary",
            resetsAt: "2026-03-17T05:00:00Z",
            usedPercent: 82,
            windowMinutes: 10_080,
          },
        ],
      },
      modelLimits: {},
      plan: "pro",
      status: "active",
    },
    {
      available: false,
      cooldowns: [],
      enabled: false,
      index: "eeeeee5555555555",
      kind: "xai",
      label: "xai-key",
      limits: { signals: {}, windows: [] },
      modelLimits: {},
      status: "disabled",
    },
  ],
  instance: "main",
  observedAt: "2026-03-14T11:58:30Z",
};
