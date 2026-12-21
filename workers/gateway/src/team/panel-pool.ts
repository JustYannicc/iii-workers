import { implement } from "iii-effect";
import { Status, status } from "managed-contract/status";

import { passThrough } from "./panel-health.ts";
import { teamPool } from "./panels-contract.ts";

export const teamPoolLive = implement(teamPool, () =>
  passThrough(status, {}, Status)
);
