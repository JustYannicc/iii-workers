import type { PoolUsageSummaryResult } from "./pool-types.ts";
import { formatDayMonth, plural } from "./summary-format.ts";

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 2,
});

/**
 * The mock's legend line: where the counted requests come from, and what cost means. An import's
 * request count shows only when its completion certificate states one.
 */
export const Legend = function Legend({
  summary,
}: {
  summary: PoolUsageSummaryResult;
}) {
  const { sources } = summary.coverage;
  const [liveFrom] = sources
    .filter((source) => source.kind !== "import")
    .map((source) => source.firstAt)
    .filter((at): at is string => at !== null)
    .toSorted();
  // Days whose capture the producer couldn't prove; their totals may be missing requests.
  const gaps = summary.historyCoverage.gapDays.length;
  const imports = sources.filter(
    (source) =>
      source.kind === "import" &&
      source.firstAt !== null &&
      source.lastAt !== null
  );
  return (
    <div className="pool-provenance">
      {imports.map((source) => {
        // A completion certificate counts the rows of its own frozen span, so it names that span.
        const proof = source.completion;
        const rows = Number(proof?.verifiedRows);
        let verification = "";
        if (proof === undefined) {
          verification = ", not verified complete";
        } else if (Number.isFinite(rows) && rows > 0) {
          verification = `, ${compact.format(rows)} requests`;
        }
        return (
          <span key={source.source} className="pool-provenance-source">
            <span aria-hidden="true" className="pool-provenance-import" />
            Imported from CLIProxyAPI ·{" "}
            {formatDayMonth(
              proof?.frozenFrom ?? source.firstAt ?? summary.from,
              summary.timezone
            )}{" "}
            –{" "}
            {formatDayMonth(
              proof?.frozenTo ?? source.lastAt ?? summary.to,
              summary.timezone
            )}
            {verification}
          </span>
        );
      })}
      {liveFrom !== undefined && (
        <span className="pool-provenance-source">
          <span aria-hidden="true" className="pool-provenance-live" />
          Live pool from {formatDayMonth(liveFrom, summary.timezone)}
        </span>
      )}
      <span>Counts every request, whichever account served it.</span>
      {gaps > 0 && (
        <span>
          {plural(gaps, "day", "days")} in this range may be missing requests.
        </span>
      )}
      <span>
        Cost = what this would cost on the labs&apos; API, at models.dev prices.
        Your subscriptions cost less.
      </span>
      {summary.partial && (
        <span>
          Part of this range couldn&apos;t be read; totals cover what was.
        </span>
      )}
    </div>
  );
};
