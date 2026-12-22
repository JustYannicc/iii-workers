// gateway::team::forecast: watch::forecast's answer handed on to the page as the same value, for
// exactly the sizes the page asked. Everyone who can reach the page is an administrator; team
// members reach only the model endpoint, which carries no iii function.
import { forecast, ForecastBusy } from "health-contract/forecast";
import {
  ForecastAdditionLimit,
  ForecastView,
} from "health-contract/forecast-view";
import { CallFailed, implement } from "iii-effect";

import { passThrough } from "./panel-health.ts";
import { ForecastRetry, teamForecast } from "./panels-contract.ts";

export const teamForecastLive = implement(teamForecast, (input) =>
  passThrough(forecast, input, ForecastView, (failure) => {
    if (
      failure instanceof ForecastBusy ||
      (failure instanceof CallFailed && failure.code === "ForecastBusy")
    ) {
      return new ForecastRetry({ reason: "busy" });
    }
    return failure instanceof ForecastAdditionLimit ? failure : undefined;
  })
);
