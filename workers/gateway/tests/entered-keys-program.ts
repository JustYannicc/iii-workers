// Asks for the usage once per made-up answer, in a process of its own: the test reads all it prints.
import { call } from "iii-effect";

import { usageRead } from "../src/contracts.ts";
import { answered, unreadable } from "./entered-keys-answers.ts";
import { accountList } from "./fixtures.ts";
import { harness } from "./harness.ts";

const answers = [
  { text: JSON.stringify(answered) },
  ...unreadable.map(([, answer]) => answer),
];
const results = await Promise.all(
  answers.map(async (answer) => {
    const { eventsOf, run } = harness({
      "api-key-usage": answer,
      "auth-files": { body: accountList },
    });
    const result = await run(call(usageRead, {}));
    await eventsOf(usageRead.id);
    return result;
  })
);
const succeeded = results.filter(({ _tag }) => _tag === "Success");
process.stdout.write(`calls: ${succeeded.length}\n`);
