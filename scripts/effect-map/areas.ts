// The matrix's areas in the order docs/effect-on-iii.md shows them. Each area is one file under
// rows/, so a change to one area touches one file.
import { area as ai } from "./rows/ai.ts";
import { area as calls } from "./rows/calls.ts";
import { area as cluster } from "./rows/cluster.ts";
import { area as http } from "./rows/http.ts";
import { area as inProcess } from "./rows/in-process.ts";
import { area as observability } from "./rows/observability.ts";
import { area as packages } from "./rows/packages.ts";
import { area as scheduling } from "./rows/scheduling.ts";
import { area as settings } from "./rows/settings.ts";
import { area as sql } from "./rows/sql.ts";
import { area as storage } from "./rows/storage.ts";
import { area as workflows } from "./rows/workflows.ts";
import type { Area } from "./types.ts";

export const AREAS: readonly Area[] = [
  calls,
  workflows,
  scheduling,
  storage,
  sql,
  settings,
  observability,
  ai,
  http,
  cluster,
  inProcess,
  packages,
];
