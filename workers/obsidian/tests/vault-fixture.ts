// Every function the worker serves, for tests that serve them on a test worker.
import { explore } from "../src/explore.ts";
import { reads } from "../src/functions.ts";
import { records } from "../src/records.ts";
import { sync } from "../src/sync.ts";
import { writes } from "../src/writes.ts";

export const all = [
  ...reads,
  ...explore,
  ...writes,
  ...records,
  ...sync,
] as const;
