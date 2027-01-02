// Every function the worker serves, for tests that serve them on a test worker.
import { binned } from "../src/bin.ts";
import { contentsLive } from "../src/contents.ts";
import { explore } from "../src/explore.ts";
import { reads } from "../src/functions.ts";
import { paged } from "../src/page.ts";
import { records } from "../src/records.ts";
import { sync } from "../src/sync.ts";
import { writes } from "../src/writes.ts";

export const all = [
  ...reads,
  contentsLive,
  ...explore,
  ...writes,
  ...records,
  ...binned,
  ...paged,
  ...sync,
] as const;
