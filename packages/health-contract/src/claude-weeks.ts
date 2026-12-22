import * as Schema from "effect/Schema";

const accounts = Schema.Int.check(Schema.isGreaterThan(0));
const time = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
);

// Keep the two distributions separate. A pair of reset times could act
// as a persistent label for one account.
const group = Schema.Struct({
  accounts,
  blocked: Schema.Literals([
    "opus",
    "sonnet",
    "both",
    "fable",
    "opus_fable",
    "sonnet_fable",
    "all",
  ]),
  alternative: Schema.Literals([
    "opus",
    "sonnet",
    "other",
    "opus_other",
    "sonnet_other",
    "none",
    "shared",
    "common",
    "unknown",
  ]),
});
const reset = Schema.Struct({
  accounts,
  family: Schema.Literals(["opus", "sonnet", "fable"]),
  at: Schema.NullOr(time),
});
export const ClaudeWeeksView = Schema.Struct({
  expiresAt: time,
  incomplete: Schema.Boolean,
  groups: Schema.Array(group),
  resets: Schema.Array(reset),
}).check(
  Schema.makeFilter(({ groups, resets, expiresAt }) => {
    const uniqueGroups = new Set(
      groups.map((g) => `${g.blocked}/${g.alternative}`)
    );
    const uniqueTimes = new Set(
      resets.map((r) => `${r.family}/${String(r.at)}`)
    );
    if (
      uniqueGroups.size !== groups.length ||
      uniqueTimes.size !== resets.length
    ) {
      return false;
    }
    for (const family of ["opus", "sonnet", "fable"] as const) {
      const blocked = groups.filter(
        (g) =>
          g.blocked === "all" ||
          (g.blocked === "both" && family !== "fable") ||
          g.blocked.split("_").includes(family)
      );
      const times = resets.filter((r) => r.family === family);
      const reported = blocked.reduce((sum, g) => sum + g.accounts, 0);
      if (
        reported !== times.reduce((sum, r) => sum + r.accounts, 0) ||
        blocked.some((g) => g.alternative.split("_").includes(family))
      ) {
        return false;
      }
    }
    return resets.every(
      ({ at }) =>
        at === null ||
        (at >= expiresAt && at - expiresAt <= 604_860_000 && at % 60_000 === 0)
    );
  })
);
export type WeekReport = typeof ClaudeWeeksView.Type;
export type WeekGroup = typeof group.Type;
export type WeekReset = typeof reset.Type;
