// Writes backend-contract.json: the backend contract for a backend not written in TypeScript.
import { writeFileSync } from "node:fs";

import { contractText } from "../src/contract-document.ts";

writeFileSync(
  new URL("../backend-contract.json", import.meta.url),
  contractText()
);
