// Loaded before a worker by its `dev` script (`node --import ../../scripts/engine-check.ts`), on
// every start and watch restart: exits unless III_URL is this worktree's scratch engine, or
// III_ALLOW_SHARED_ENGINE=1 is set. scratch-engine.ts says how it tells.
import { exitUnlessScratch } from "./scratch-engine.ts";

exitUnlessScratch();
