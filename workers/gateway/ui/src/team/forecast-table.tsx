// What the Forecast panel draws once a read is shown: the Enough section's row grid, chips and
// captions, from the panel's model alone.
import { Verdict } from "../pool/enough-accounts-view.tsx";
import type { ForecastCell, ForecastModel } from "./forecast-words.ts";

const columns = "pool-capacity-columns";

const Count = ({ value, label }: { value: ForecastCell; label: string }) => (
  <span>
    <span className="pool-screen-reader-only pool-forecast-label">
      {label}{" "}
    </span>
    {value !== null && "minimum" in value ? (
      <>
        <span aria-hidden="true">≥ {value.minimum}</span>
        <span className="pool-screen-reader-only">
          at least {value.minimum}
        </span>
      </>
    ) : (
      (value?.text ?? "—")
    )}
  </span>
);

const addedLabel = (model: ForecastModel) =>
  model.addedHeadcount === null
    ? "Added people"
    : `At ${model.addedHeadcount} people`;

const Rows = ({ model }: { model: ForecastModel }) => (
  <div className="pool-bordered">
    <div aria-hidden="true" className={`${columns} pool-capacity-table-head`}>
      <span>Provider</span>
      <span>Accounts</span>
      <span>Needed now</span>
      <span>{addedLabel(model)}</span>
      <span>Verdict</span>
    </div>
    <ul>
      {model.rows.map((row, index) => (
        <li
          aria-labelledby={`forecast-provider-${row.key}`}
          className={`pool-capacity-row ${index === 0 ? "" : "pool-rule-above"}`}
          key={row.key}
        >
          <div className={columns}>
            <span
              className="pool-lab-title"
              id={`forecast-provider-${row.key}`}
            >
              {row.name}
            </span>
            <span className="pool-lab-detail">{row.accounts}</span>
            <Count value={row.now} label="Needed now" />
            <Count value={row.added} label={addedLabel(model)} />
            <div className="pool-phone-full">
              {row.review ? (
                <span
                  className={`pool-capacity-chip ${row.review.short ? "pool-chip-short" : "pool-chip-muted"}`}
                >
                  <span aria-hidden="true" className="pool-chip-dot" />
                  {row.review.short ? "Not enough" : row.review.chip}
                </span>
              ) : (
                <Verdict verdict={row.verdict} />
              )}
            </div>
          </div>
          {row.review && <p className="pool-quiet-body">{row.review.reason}</p>}
          {row.note !== null && <p className="pool-quiet-body">{row.note}</p>}
        </li>
      ))}
    </ul>
  </div>
);

export const ForecastShown = ({ model }: { model: ForecastModel }) => (
  <>
    {model.rows.length === 0 ? (
      <p>No provider can be sized yet.</p>
    ) : (
      <Rows model={model} />
    )}
    <p className="pool-caption-pretty">
      {[
        model.enrolled,
        model.monthNow === null ? null : `Now: ${model.monthNow}`,
        model.monthAdded === null || model.addedHeadcount === null
          ? null
          : `At ${model.addedHeadcount} people: ${model.monthAdded}`,
      ]
        .filter((part): part is string => part !== null)
        .join(" · ")}
    </p>
  </>
);
