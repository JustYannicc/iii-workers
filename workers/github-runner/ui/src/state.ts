// The page's data, as Effect atoms: no React here, so tests read them directly.
import { query } from "iii-effect-ui";
import { configChangeId } from "iii-effect/client";

import { status, statusChanged } from "../../src/contracts.ts";

/** What each repository is doing. Read again whenever that changes. */
export const board = query(status, {}, [
  statusChanged,
  configChangeId("github-runner"),
]);
