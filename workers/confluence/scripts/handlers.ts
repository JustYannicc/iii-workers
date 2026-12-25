// Writes src/generated-handlers.ts from src/marks.ts: one handler per generated function that asks
// or refuses, written out so that `pnpm check:worker` reads each approval. Run it after changing a
// mark; tests/generated.test.ts fails when the file is not what this writes.
//   pnpm --filter confluence handlers
import { writeFileSync } from "node:fs";

import { handlersFile } from "atlassian/handlers";

import { TABLES } from "../src/api.ts";
import { marks } from "../src/marks.ts";

/** The file's text. */
export const generatedHandlers = async () => await handlersFile(TABLES, marks);

if (import.meta.main) {
  writeFileSync(
    new URL("../src/generated-handlers.ts", import.meta.url),
    await generatedHandlers()
  );
}
