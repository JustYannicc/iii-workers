// What a preview says, against what Anki's own library then does (tests/suites/approved.ts), when
// Anki's Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "previews and what they hold a deletion to, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/approved.ts");
  }
);
