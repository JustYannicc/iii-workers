// A worker's process with a sign-in under way, for the test that kills it.
import { Effect } from "effect";

import { deskOver } from "../../src/desk.ts";

const desk = deskOver({
  entry: new URL("reader.ts", import.meta.url).pathname,
  notice: () => ({
    close: () => {
      // Nothing was shown.
    },
  }),
});
const reply = await Effect.runPromise(
  desk.unlock("https://process.example.org", "is busy", "0")
);
process.send?.("logins" in reply ? reply.logins[0]?.title : "none");
