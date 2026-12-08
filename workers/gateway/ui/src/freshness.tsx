// "Updated 2 min ago": when the proxy's account list was read. A failed re-read says so, and that
// the figures on screen are the last ones read, instead of passing them off as current. The page
// announces a failure through its LiveRegion; this line only shows it.
import { agoText, whenText } from "./format.ts";

export const Freshness = ({
  observedAt,
  updating,
  failed,
  now,
  onRetry,
}: {
  observedAt: string | null;
  updating: boolean;
  failed: boolean;
  now: number;
  onRetry: () => void;
}) => {
  const at = observedAt === null ? Number.NaN : Date.parse(observedAt);
  const known = Number.isFinite(at);
  return (
    <p
      className="gateway-ui-freshness"
      title={known ? `Read ${whenText(at)}` : undefined}
    >
      {known && <span>Updated {agoText(at, now)}</span>}
      {updating && !failed && (
        <span>
          {known ? " · " : ""}
          Updating…
        </span>
      )}
      {failed && (
        <>
          <span className="gateway-ui-freshness-failed">
            {known ? " · " : ""}
            Couldn't update
          </span>
          {" · "}
          <button className="gateway-ui-link" onClick={onRetry} type="button">
            Try again
          </button>
        </>
      )}
    </p>
  );
};
