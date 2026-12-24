// The open collection stays the worker's alone (tests/suites/locked.ts), when Anki's Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "the lock on the collection, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/locked.ts");
  }
);
