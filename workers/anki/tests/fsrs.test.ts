// FSRS switched and fitted (tests/suites/fsrs.ts), when Anki's Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "FSRS switched on and off, and its parameters fitted, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/fsrs.ts");
  }
);
