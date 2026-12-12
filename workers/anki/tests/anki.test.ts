// The worker against Anki's own library and sync server (tests/suites/collection.ts), when Anki's
// Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "the collection, sync and studying, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/collection.ts");
  }
);
