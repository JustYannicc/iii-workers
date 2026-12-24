// What says it changes nothing leaves the collection as it was (tests/suites/undisturbed.ts), when
// Anki's Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "previews and dry runs, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/undisturbed.ts");
  }
);
