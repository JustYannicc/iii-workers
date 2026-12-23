// Made-up limit resets for the page's tests and for looking at the page outside the console.
import { present } from "../../src/fields.ts";
import type {
  AccountResets,
  ResetResult,
  resetUse,
} from "../../src/resets-contract.ts";
import type { Account } from "../src/types.ts";
import { stamp } from "./usage-rows.ts";

const DAY = 86_400_000;
const SCENES = [
  "available",
  "lost",
  "moved",
  "none",
  // An earlier use got no answer, and its hold is over.
  "open",
  "unknown",
] as const;
export type ResetScene = (typeof SCENES)[number];

export const sceneOf = (name: string | null): ResetScene =>
  SCENES.find((scene) => scene === name) ?? "available";

const claudeResets = (left: number) => [
  {
    batches: [
      ...(left > 1 ? [{ left: 1, until: stamp(5 * DAY) }] : []),
      { left: 1, until: stamp(20 * DAY) },
    ],
    left,
    offer: `week-${left}`,
    refills: "week" as const,
  },
  {
    batches: [{ left: 1, until: stamp(12 * DAY) }],
    left: 1,
    offer: "fable",
    refills: "fable" as const,
  },
];

const UNKNOWN = { claude: "no_organization", codex: "signed_out" } as const;

const codexResets = [
  {
    batches: [{ left: 1, until: stamp(9 * DAY) }],
    left: 1,
    offer: "codex",
    refills: "not_stated" as const,
    says: "Reset your current usage limits",
  },
];

const before = (provider: "claude" | "codex") => ({
  observedAt: stamp(0),
  signals: {},
  windows:
    provider === "claude"
      ? [
          { name: "5h", resetsAt: stamp(2 * 3_600_000), usedPercent: 61 },
          { name: "7d", resetsAt: stamp(4 * DAY), usedPercent: 88 },
        ]
      : [{ name: "primary", usedPercent: 97, windowMinutes: 10_080 }],
});

const fresh = (): ResetResult => ({
  limits: {
    observedAt: stamp(0),
    signals: {},
    windows: [
      { leftPercent: 91, name: "5h", resetsAt: stamp(3 * 3_600_000) },
      { leftPercent: 100, name: "7d", resetsAt: stamp(4 * DAY) },
    ],
  },
  outcome: "reset",
  provider: "claude",
});

export const fixtureResets = (scene: ResetScene = "available") => {
  /** The account a reset was sent for, if one was. */
  let usedOn: string | undefined;
  const entryOf = (
    { enabled, index }: Account,
    provider: "claude" | "codex"
  ): AccountResets => {
    if (!enabled || scene === "unknown") {
      return {
        index,
        provider,
        reason: enabled ? UNKNOWN[provider] : "turned_off",
        state: "unknown",
      };
    }
    const all =
      provider === "claude"
        ? claudeResets(index === usedOn && scene !== "lost" ? 1 : 2)
        : codexResets;
    const resets = scene === "none" ? [] : all;
    const entry = {
      account: `account-${index.slice(0, 6)}`,
      index,
      provider,
      state: "read",
    } as const;
    return index === usedOn && scene === "lost"
      ? {
          ...entry,
          resets: resets.map(({ offer: _held, ...reset }) => reset),
          unanswered: { at: stamp(0), heldUntil: stamp(180_000) },
        }
      : {
          ...entry,
          resets,
          ...(scene === "open" && {
            unanswered: { at: stamp(-600_000) },
          }),
        };
  };
  return {
    list: (accounts: readonly Account[], index?: string) => ({
      accounts: accounts.flatMap((account) => {
        const { kind } = account;
        if (
          (kind !== "claude" && kind !== "codex") ||
          (index !== undefined && index !== account.index)
        ) {
          return [];
        }
        const entry = entryOf(account, kind);
        if (index === undefined || entry.state === "unknown") {
          return [entry];
        }
        return [
          scene === "moved"
            ? { ...entry, resets: [] }
            : {
                ...entry,
                holder: {
                  label: account.label,
                  ...present({ email: account.email, plan: account.plan }),
                },
                limits: before(kind),
              },
        ];
      }),
      instance: "fixture",
      readAt: stamp(0),
    }),
    use: ({ index }: typeof resetUse.input.Type): ResetResult => {
      usedOn = index;
      if (scene === "lost") {
        return { outcome: "no_answer", provider: "claude" };
      }
      return fresh();
    },
  };
};
