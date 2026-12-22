import type { UsageCheck } from "gateway/managed";

// Only a complete check can clear that provider's warnings. A skipped
// probe or an older proxy gives no evidence of recovery.
export const usageHistory = () => {
  const counts = new Map<string, number>();
  const active = new Set<string>();
  let latest: UsageCheck | undefined;
  return {
    observe(check: UsageCheck | undefined) {
      latest = check;
      if (!check) {
        return;
      }
      for (const code of active) {
        const checked =
          code === "invalid_header" ||
          check.checked.some((provider) => code.startsWith(`${provider}_`));
        if (checked && !check.codes.includes(code)) {
          active.delete(code);
        }
      }
      for (const code of check.codes) {
        if (!active.has(code)) {
          active.add(code);
          counts.set(
            code,
            Math.min(Number.MAX_SAFE_INTEGER, (counts.get(code) ?? 0) + 1)
          );
        }
      }
    },
    snapshot() {
      if (!latest) {
        return;
      }
      return {
        checked: latest.checked,
        codes: latest.codes,
        counts: Object.fromEntries(counts),
      };
    },
  };
};
