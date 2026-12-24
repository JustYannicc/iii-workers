// A backup ends with the bridge that asked for it (tests/suites/backup-ends.ts), when Anki's Python
// is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "the end of a backup, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/backup-ends.ts");
  }
);
