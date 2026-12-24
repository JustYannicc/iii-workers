// What a backup does to the old ones when something goes wrong (tests/suites/backup-faults.ts), when
// Anki's Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "the faults of a backup, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/backup-faults.ts");
  }
);
