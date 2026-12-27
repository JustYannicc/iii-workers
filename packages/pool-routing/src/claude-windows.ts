// Exact canonical IDs from the Claude catalog of the CLIProxyAPI release that
// examples/cliproxy embeds. A new spelling keeps all family limits until its
// scope is established. The tests hold this list to that catalog.
export const claudeFamilies: ReadonlyMap<
  string,
  "opus" | "sonnet" | "fable" | "other"
> = new Map([
  ["claude-3-5-haiku-20241022", "other"],
  ["claude-3-7-sonnet-20250219", "sonnet"],
  ["claude-fable-5", "fable"],
  ["claude-fable-5-1", "fable"],
  ["claude-fable-5-2", "fable"],
  ["claude-haiku-4-5-20251001", "other"],
  ["claude-haiku-5-5", "other"],
  ["claude-opus-4-20250514", "opus"],
  ["claude-opus-4-1-20250805", "opus"],
  ["claude-opus-4-5-20251101", "opus"],
  ["claude-opus-4-6", "opus"],
  ["claude-opus-4-7", "opus"],
  ["claude-opus-4-8", "opus"],
  ["claude-opus-5", "opus"],
  ["claude-opus-5-5", "opus"],
  ["claude-opus-5-6", "opus"],
  ["claude-sonnet-4-20250514", "sonnet"],
  ["claude-sonnet-4-5-20250929", "sonnet"],
  ["claude-sonnet-4-6", "sonnet"],
  ["claude-sonnet-5", "sonnet"],
  ["claude-sonnet-5-5", "sonnet"],
  ["claude-sonnet-5-6", "sonnet"],
]);

// Apply only to an already validated set of reported counters.
export const claudeWindowApplies = (model: string, name: string) => {
  const known = claudeFamilies.get(model);
  if (known && name === "seven_day_opus") {
    return known === "opus";
  }
  if (known && name === "seven_day_sonnet") {
    return known === "sonnet";
  }
  if (known && name === "seven_day_fable") {
    return known === "fable";
  }
  return true;
};

/** Whether a model has something left of every limit it needs. Another
 * family's empty week does not count unless keys share it, since routing then
 * allows no last resort. No limit at all is no evidence. */
export const hasQuotaLeft = (
  model: string,
  limits: readonly {
    readonly name: string | undefined;
    readonly remaining: number;
    readonly shared: boolean;
  }[]
) =>
  limits.length > 0 &&
  limits.every(
    ({ name, remaining, shared }) =>
      remaining > 0 ||
      (!shared && name !== undefined && !claudeWindowApplies(model, name))
  );

const names = new Set([
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
  "seven_day_fable",
]);

const families = ["seven_day_opus", "seven_day_sonnet", "seven_day_fable"];

// History can lack terms that a live route must carry.
interface Counter {
  readonly shared: boolean;
  readonly cadence?: string | undefined;
  readonly timeZone?: string | undefined;
  readonly kind?: string | undefined;
  readonly unit: string;
  readonly limit: number | null;
  readonly observedAt: number;
  readonly periodMs: number | null;
  readonly resetAt: number | null;
  readonly remaining: number;
}

const invalidTerms = (w: Counter, name: string, observedAt: number) =>
  w.cadence !== "fixed" ||
  w.timeZone !== undefined ||
  w.kind !== "quota" ||
  w.unit !== "basis_points" ||
  w.limit !== 10_000 ||
  w.observedAt !== observedAt ||
  w.periodMs !== (name === "five_hour" ? 18_000_000 : 604_800_000);

/** How far past one full period a subscription reset may lie. The provider's
 * clock can run ahead of ours, and it can round a reset to the minute. The
 * proxy has the same bound: `resetLeadMs` in examples/cliproxy. */
export const RESET_LEAD_MS = 60_000;

const invalidReset = (
  { resetAt, observedAt, periodMs }: Counter,
  now: number
) =>
  resetAt !== null &&
  (!Number.isSafeInteger(resetAt) ||
    resetAt <= now ||
    resetAt - observedAt > (periodMs ?? 0) + RESET_LEAD_MS);

const invalidBalance = ({ remaining }: Counter) =>
  !Number.isSafeInteger(remaining) || remaining < 0 || remaining > 10_000;

interface ReportedLimits {
  readonly provider: string;
  readonly billing: string;
  readonly quotaScope?: string | undefined;
  readonly noSession?: true | undefined;
  readonly noWeek?: true | undefined;
  readonly observedAt: number;
  readonly windows: readonly (Counter & { readonly bucket: string })[];
}

const plans = new Map([
  ["claude", { short: "five_hour", week: "seven_day", names }],
  [
    "codex",
    {
      short: "primary",
      week: "secondary",
      names: new Set(["primary", "secondary"]),
    },
  ],
]);

/** Only the proxy's own Claude and Codex readers apply that bound. */
export const resetLead = ({
  provider,
  billing,
}: Pick<ReportedLimits, "provider" | "billing">) =>
  billing === "quota" && plans.has(provider) ? RESET_LEAD_MS : 0;

// A dropped counter on its own does not establish a plan without a session.
const completeDatedLimits = ({ provider, windows }: ReportedLimits) => {
  const plan = plans.get(provider);
  const reported = new Set(
    windows.map((w) => w.bucket.slice(w.bucket.lastIndexOf("-") + 1))
  );
  if (!plan || ![...reported].some((name) => plan.names.has(name))) {
    return true;
  }
  return (
    reported.has(plan.short) &&
    reported.has(plan.week) &&
    !windows.some((w) => invalidReset(w, w.observedAt))
  );
};

// Codex has no further weeks, and always dates the one it reports.
const codexWeekAlone = ({ windows, observedAt }: ReportedLimits) => {
  const [week] = windows;
  return (
    windows.length === 1 &&
    week !== undefined &&
    /^[a-z][a-z0-9-]{0,47}-secondary$/u.test(week.bucket) &&
    week.resetAt !== null &&
    !invalidReset(week, week.observedAt) &&
    !invalidTerms(week, "secondary", observedAt)
  );
};

// Which common limits a Claude reading has to hold. A plan without a week for
// all models still has a session, and a week of at least one family.
const completeClaudeLimits = (
  { noSession, noWeek }: Pick<ReportedLimits, "noSession" | "noWeek">,
  seen: ReadonlySet<string>
) =>
  seen.has("five_hour") === (noSession !== true) &&
  seen.has("seven_day") === (noWeek !== true) &&
  (noWeek !== true ||
    (noSession !== true && families.some((name) => seen.has(name))));

// Only the proxy can attest to a plan without one of the common limits, and
// only its Claude reader to a balance without a reset time.
// Check every counter, including those a model-specific route may omit.
export const validUndatedLimits = (route: ReportedLimits) => {
  if (
    route.noSession !== true &&
    route.noWeek !== true &&
    !route.windows.some((w) => w.resetAt === null)
  ) {
    return completeDatedLimits(route);
  }
  if (route.billing !== "quota" || route.quotaScope !== undefined) {
    return false;
  }
  if (route.provider === "codex") {
    return route.noWeek !== true && codexWeekAlone(route);
  }
  if (route.provider !== "claude" || route.windows.length > names.size) {
    return false;
  }
  const [first] = route.windows;
  if (!first) {
    return false;
  }
  const prefix = first.bucket.slice(0, first.bucket.lastIndexOf("-"));
  if (!/^[a-z][a-z0-9-]{0,47}$/u.test(prefix)) {
    return false;
  }
  const seen = new Set<string>();
  for (const w of route.windows) {
    const name = w.bucket.slice(prefix.length + 1);
    if (
      !w.bucket.startsWith(`${prefix}-`) ||
      !names.has(name) ||
      seen.has(name) ||
      w.shared !== first.shared ||
      invalidBalance(w) ||
      invalidTerms(w, name, route.observedAt) ||
      invalidReset(w, w.observedAt)
    ) {
      return false;
    }
    seen.add(name);
  }
  return completeClaudeLimits(route, seen);
};

interface ClaudeReading<W extends Counter> {
  readonly provider: string;
  readonly billing: string;
  readonly quotaScope?: string | undefined;
  readonly noSession?: true | undefined;
  readonly noWeek?: true | undefined;
  readonly model: string;
  readonly observedAt: number;
  readonly windows: readonly W[];
}

// Whether a reading can tell the families apart: a known model on a
// subscription of its own, with nothing but complete and well-formed limits.
const separable = <W extends Counter>(
  route: ClaudeReading<W>,
  now: number,
  nameOf: (window: W) => string | undefined
) => {
  if (
    route.provider !== "claude" ||
    route.billing !== "quota" ||
    route.quotaScope !== undefined ||
    !claudeFamilies.has(route.model) ||
    route.windows.length > names.size
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (const w of route.windows) {
    const name = nameOf(w);
    if (
      name === undefined ||
      !names.has(name) ||
      seen.has(name) ||
      w.shared ||
      invalidBalance(w) ||
      invalidTerms(w, name, route.observedAt) ||
      invalidReset(w, now)
    ) {
      return false;
    }
    seen.add(name);
  }
  return completeClaudeLimits(route, seen);
};

const slug = /^[a-z][a-z0-9-]{0,47}$/u;

/** Names live limits by their bucket, `<subscription>-<name>`. An account has
 * one subscription, so all of its buckets begin alike. */
export const bucketNames = () => {
  let scope: string | undefined;
  return ({ bucket }: { readonly bucket: string }) => {
    const end = bucket.lastIndexOf("-");
    const prefix = bucket.slice(0, end);
    scope ??= prefix;
    return scope === prefix && slug.test(prefix)
      ? bucket.slice(end + 1)
      : undefined;
  };
};

/** The limits a request for this model has to fit in, books on and is ranked
 * by. Another family's week is none of them. If the reading leaves any doubt
 * about that, every limit counts. */
export const limitsFor = <W extends Counter & { readonly bucket: string }>(
  route: ClaudeReading<W>,
  now: number
): readonly W[] => {
  const nameOf = bucketNames();
  return separable(route, now, nameOf)
    ? route.windows.filter((w) =>
        claudeWindowApplies(route.model, nameOf(w) ?? "")
      )
    : route.windows;
};

// A zero must belong exclusively to a different family. The live caller
// supplies checked bucket suffixes. History retains names beside opaque aliases.
export const positiveClaudeWindows = <W extends Counter>(
  route: ClaudeReading<W>,
  now: number,
  nameOf: (window: W) => string | undefined
) => {
  if (
    !separable(route, now, nameOf) ||
    route.windows.some(
      (w) =>
        w.remaining === 0 && claudeWindowApplies(route.model, nameOf(w) ?? "")
    )
  ) {
    return;
  }
  const positive = route.windows.filter((w) => w.remaining !== 0);
  return positive.length === route.windows.length ? undefined : positive;
};
