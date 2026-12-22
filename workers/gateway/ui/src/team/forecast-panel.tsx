// A managed team pool's capacity forecast, in the place and words of the personal page's "Do we
// have enough accounts?": per provider a verdict for current enrolment and the accounts it needs,
// and the same for people the administrator asks to add. Drawn only from a fresh read: a failed,
// busy or late read clears it and offers Try again, and a gateway not configured for a team pool
// draws nothing.
import { Input } from "@iii-dev/console-ui";
import { useAtom, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { useState } from "react";

import { InlineError } from "../bits.tsx";
import { Button } from "../pool/controls.tsx";
import { ForecastShown } from "./forecast-table.tsx";
import { addedPeople, forecastModel } from "./forecast-words.ts";
import { forecastAdded, forecastFor, gauges } from "./panels-state.ts";

// Plan waits while a read runs: Watch reads one forecast at a time, so a second would be busy.
const AddPeople = ({
  exactMaximum,
  maximum,
}: {
  exactMaximum: number | undefined;
  maximum: number | undefined;
}) => {
  const [added, setAdded] = useAtom(forecastAdded);
  const [text, setText] = useState(added === 0 ? "" : String(added));
  const people = maximum === undefined ? null : addedPeople(text, maximum);
  return (
    <form
      className="pool-section-heading"
      onSubmit={(event) => {
        event.preventDefault();
        if (people !== null) {
          setAdded(people);
        }
      }}
    >
      <label className="gateway-ui-field">
        <span className="gateway-ui-quiet">Plan for more people</span>
        <Input
          autoComplete="off"
          inputMode="numeric"
          onChange={setText}
          placeholder={maximum === undefined ? "" : `1 to ${maximum}`}
          value={text}
        />
      </label>
      <Button disabled={people === null} size="sm" type="submit">
        Plan
      </Button>
      {maximum !== undefined && exactMaximum !== undefined && (
        <output>
          Exact forecasts allow up to {exactMaximum} additional people.
          {exactMaximum < maximum && (
            <>
              {" "}
              For requests above {exactMaximum} and up to {maximum}, the answer
              may include weekly minimums only. Exact placement and cost are not
              computed.
            </>
          )}
        </output>
      )}
      {maximum !== undefined && exactMaximum === undefined && (
        <output>
          For this pool, enter up to {maximum} additional people per forecast.
        </output>
      )}
      {added !== 0 && (
        <Button
          onClick={() => {
            setText("");
            setAdded(0);
          }}
          size="sm"
          variant="ghost"
        >
          Clear
        </Button>
      )}
    </form>
  );
};

const ForecastResults = () => {
  const added = useAtomValue(forecastAdded);
  const read = forecastFor(added);
  const panel = useAtomValue(read.panel);
  const retry = useAtomSet(read.retry);
  if (panel.kind === "unavailable") {
    return null;
  }
  const view = panel.kind === "shown" ? panel.value : null;
  const model = view ? forecastModel(view) : null;
  const maximum =
    panel.kind === "failed"
      ? panel.maxAdded
      : (view?.maxWithMinimum ?? view?.maxAdded);
  const exactMaximum =
    view?.maxWithMinimum === undefined ? undefined : view.maxAdded;
  if (model && model.enrollmentNotice !== null) {
    return (
      <>
        <p>{model.enrollmentNotice}</p>
        <Button
          onClick={() => {
            retry(undefined);
          }}
          variant="outline"
        >
          Refresh
        </Button>
      </>
    );
  }
  return (
    <>
      {model && model.learning !== null && <p>{model.learning}</p>}
      <AddPeople exactMaximum={exactMaximum} maximum={maximum} />
      {panel.kind === "reading" && <p>Reading the forecast…</p>}
      {panel.kind === "failed" && panel.maxAdded === undefined && (
        <div role="alert">
          <InlineError
            message={
              panel.timedOut
                ? "The forecast took too long to read."
                : "Couldn't read the forecast. It may be busy with another read."
            }
          />
          <Button
            onClick={() => {
              retry(undefined);
            }}
            variant="outline"
          >
            Try again
          </Button>
        </div>
      )}
      {model && <ForecastShown model={model} />}
    </>
  );
};

// Mount the forecast read only when requested. Opening the overview
// should never start two independent history replays.
export const ForecastPanel = () => {
  const [shown, setShown] = useState(false);
  const capacity = useAtomValue(gauges.panel);
  if (capacity.kind === "unavailable") {
    return null;
  }
  return (
    <section
      aria-labelledby="forecast-heading"
      className="pool-capacity"
      data-gateway-team="forecast"
    >
      <div className="pool-section-heading">
        <h2 className="pool-capacity-title" id="forecast-heading" tabIndex={-1}>
          Do we have enough accounts?
        </h2>
        <span className="pool-caption-pretty">
          The forecast is calculated on request and takes several seconds.
        </span>
      </div>
      {shown ? (
        <ForecastResults />
      ) : (
        <Button
          variant="outline"
          disabled={capacity.kind === "reading"}
          onClick={() => {
            setShown(true);
          }}
        >
          Show forecast
        </Button>
      )}
    </section>
  );
};
