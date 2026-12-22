// What the Forecast panel draws once a read is shown: the Enough section's row grid, chips and
// captions, from the panel's model alone.
import { Verdict } from "../pool/enough-accounts-view.tsx";
import type { ForecastModel } from "./forecast-words.ts";

const columns = "pool-capacity-columns";

const Rows = ({ model }: { model: ForecastModel }) => (
  <div className="pool-bordered">
    <div aria-hidden="true" className={`${columns} pool-capacity-table-head`}>
      <span>Provider</span>
      <span>Accounts</span>
      <span>Needed now</span>
      <span>
        {model.addedHeadcount === null
          ? "Added people"
          : `At ${model.addedHeadcount} people`}
      </span>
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
            <span>{row.review ? "—" : row.now}</span>
            <span>{row.review ? "—" : (row.added ?? "—")}</span>
            <div className="pool-phone-full">
              {row.review ? (
                <span className="pool-capacity-chip pool-chip-muted">
                  <span aria-hidden="true" className="pool-chip-dot" />
                  Review
                </span>
              ) : (
                <Verdict verdict={row.verdict} />
              )}
            </div>
          </div>
          {row.review && (
            <div className="pool-quiet-body">
              <p>Current enrolment · {row.now}</p>
              {row.added !== null && (
                <p>
                  At {model.addedHeadcount} people · {row.added}
                </p>
              )}
            </div>
          )}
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
