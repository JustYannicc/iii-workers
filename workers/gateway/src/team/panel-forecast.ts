// gateway::team::forecast: watch::forecast's answer handed on to the page as the same value, for
// exactly the sizes the page asked. Everyone who can reach the page is an administrator; team
// members reach only the model endpoint, which carries no iii function.
import { forecast } from "health-contract/forecast";
import {
  ForecastAdditionLimit,
  ForecastView,
} from "health-contract/forecast-view";
import { implement } from "iii-effect";

import { passThrough } from "./panel-health.ts";
import { teamForecast } from "./panels-contract.ts";

export const teamForecastLive = implement(teamForecast, (input) =>
  passThrough(forecast, input, ForecastView, (failure) =>
    failure instanceof ForecastAdditionLimit ? failure : undefined
  )
);
