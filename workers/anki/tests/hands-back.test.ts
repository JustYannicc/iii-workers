// What an edit replaced comes back and undoes it, on Anki's own library, when its Python is there.
import { needs, pythonMissing } from "./python-env.ts";

await needs(
  "what an edit replaced, on Anki's own library",
  pythonMissing(),
  async () => {
    await import("./suites/hands-back.ts");
  }
);
