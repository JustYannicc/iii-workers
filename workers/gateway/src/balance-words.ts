// Each account's share in plain words, as the rule states it: "20% left, resets in 1h: most of
// the new conversations", "used up for 9h: none". Times are relative, so no time zone is needed.
import type { ShareReason } from "./balance-contract.ts";
import type { Assessed } from "./balance-rule.ts";
import type { RuleParameters } from "./balance-settings.ts";

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** "45m", "3h", "2d 4h": how long from now. */
export const inText = (at: string | undefined, now: number) => {
  const minutes = Math.max(
    0,
    Math.round((Date.parse(at ?? "") - now) / 60_000)
  );
  if (!Number.isFinite(minutes)) {
    return "a while";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
};

/** How much of the new conversations a share is, in words. */
export const portionText = (share: number) => {
  if (share >= 0.5) {
    return "most of the new conversations";
  }
  if (share >= 0.2) {
    return "a good part of the new conversations";
  }
  return share > 0.05
    ? "some of the new conversations"
    : "a few of the new conversations";
};

export const whyOf = (
  one: Assessed,
  share: number,
  now: number,
  settings: RuleParameters
): string => {
  const left = one.left === undefined ? "" : `${percent(one.left)} left`;
  const until = inText(one.until, now);
  const words: Record<ShareReason, () => string> = {
    cooling: () => `cooling down for ${until}: none`,
    even: () =>
      left === ""
        ? "another account has no reading yet: an even share"
        : `${left}, but another account has no reading yet: an even share`,
    "no-reading": () =>
      settings.unknown === "even"
        ? "no reading yet: an even share"
        : "no reading yet: the average share",
    off: () => "turned off: none",
    pinned: () => `pinned at ${percent(share)}`,
    reading: () =>
      `${left}, resets in ${inText(one.resetsAt, now)}: ${portionText(share)}`,
    refused: () => `refused for ${until}: none`,
    reserve: () =>
      `${left}, under the reserve of ${settings.reservePercent}%: none`,
    skipped: () => "skipped by a pin: none",
    unavailable: () => "unavailable at the proxy: none",
    "used-up": () => `used up for ${until}: none`,
  };
  return words[one.reason]();
};
