import { Clock, Context, Effect, Layer } from "effect";
import { implement } from "iii-effect";

import { readAccounts, toAccount } from "./accounts.ts";
import {
  claudeAccountsDescribe,
  claudeAccountsList,
  codexAccountsDescribe,
  codexAccountsList,
} from "./contracts.ts";
import { present } from "./fields.ts";
import { open } from "./handlers.ts";
import { isSpent, meaningOf } from "./limits-windows.ts";

const families = {
  claude: { id: "claude-code", name: "Claude Code", runs: ["claude-code"] },
  codex: { id: "codex", name: "Codex", runs: ["openai-codex", "acp-codex"] },
} as const;
type Vendor = keyof typeof families;

const family = (vendor: Vendor) =>
  ({
    ...families[vendor],
    multi: true,
    sign_in: [],
    can: {
      add: false,
      set_default: false,
      update: false,
      remove: false,
      sign_out: false,
      rules: false,
      usage: true,
      pin: [],
    },
  }) as const;

const describe = (vendor: Vendor) =>
  Effect.succeed({
    contract: 1,
    owner: true,
    can_own: true,
    families: [family(vendor)],
  } as const);

export const claudeAccountsDescribeLive = implement(
  claudeAccountsDescribe,
  () => describe("claude")
);
export const codexAccountsDescribeLive = implement(codexAccountsDescribe, () =>
  describe("codex")
);

const read = Effect.gen(function* readOwnerReadings() {
  const { connection } = yield* open(undefined);
  const { entries, observedAt } = yield* readAccounts(connection, false);
  const forVendor = (vendor: Vendor) =>
    entries
      .filter((entry) => entry.provider === vendor && entry.disabled !== true)
      .map((entry, position) => {
        const { index, label, limits } = toAccount(connection.instance, entry);
        return {
          id: index,
          name:
            label.includes("[email]") || label.includes("@")
              ? `Account ${position + 1}`
              : label,
          limits: { observedAt: limits.observedAt, windows: limits.windows },
        };
      });
  return {
    claude: forVendor("claude"),
    codex: forVendor("codex"),
    revision: observedAt,
  };
});

export class OwnerReadings extends Context.Service<
  OwnerReadings,
  typeof read
>()("gateway/OwnerReadings") {
  static readonly layer = Layer.effect(
    OwnerReadings,
    Effect.cachedWithTTL(read, "30 seconds")
  );
}

type Reading = Effect.Success<typeof read>["claude"][number];

// A reset can pass while the proxy reading is still cached.
const accountAt = (
  { id, name, limits }: Reading,
  now: number,
  vendor: Vendor
) => {
  const running = limits.windows
    .flatMap((window) => {
      const { resetsAt } = window;
      const spent = isSpent(window);
      // A refusal can come without a number.
      const usedPercent = window.usedPercent ?? (spent ? 100 : undefined);
      if (usedPercent === undefined || usedPercent < 0) {
        return [];
      }
      // Codex can put the week first. Never infer a duration from position or plan.
      if (
        vendor === "codex" &&
        window.windowMinutes !== 300 &&
        window.windowMinutes !== 10_080
      ) {
        return [];
      }
      const meaning = meaningOf(vendor, window, undefined);
      if (meaning.kind !== "session" && meaning.kind !== "weekly") {
        return [];
      }
      const reset = resetsAt === undefined ? null : Date.parse(resetsAt);
      if (reset !== null && reset <= now) {
        return [];
      }
      return [
        {
          spent: spent && reset !== null,
          window: {
            ...present({
              model: window.name.startsWith("7d_")
                ? window.name.slice(3)
                : undefined,
            }),
            kind:
              meaning.kind === "session"
                ? ("five_hour" as const)
                : ("week" as const),
            // The proxy can read a little over the limit.
            used_percent: Math.min(100, usedPercent),
            resets_at_ms: reset,
          },
        },
      ];
    })
    .toSorted((a, b) => a.window.kind.localeCompare(b.window.kind));
  const windows = running.map(({ window }) => window);
  const usage =
    limits.observedAt === undefined || windows.length === 0
      ? null
      : { as_of_ms: Date.parse(limits.observedAt), windows };
  // The provider can refuse before its number says 100.
  const full =
    usage !== null &&
    running.some(({ spent, window }) => spent && !("model" in window));
  return {
    id,
    name,
    color: "blue",
    builtin: false,
    usage,
    state: full ? ("at_limit" as const) : ("ok" as const),
    used_by: { conversations: 0, windows: 0 },
  };
};

const list = (vendor: Vendor) =>
  Effect.gen(function* listAccounts() {
    const cached = yield* OwnerReadings;
    const readings = yield* cached;
    const now = yield* Clock.currentTimeMillis;
    return {
      contract: 1,
      harnesses: [
        {
          ...family(vendor),
          owner: `gateway-${vendor}`,
          state: "ready",
          default: null,
          revision: readings.revision,
          accounts: readings[vendor].map((account) =>
            accountAt(account, now, vendor)
          ),
          sign_ins: [],
        },
      ],
    } as const;
  });

export const claudeAccountsListLive = implement(claudeAccountsList, () =>
  list("claude")
);
export const codexAccountsListLive = implement(codexAccountsList, () =>
  list("codex")
);
