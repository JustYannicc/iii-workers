/* oxlint-disable no-redeclare -- a schema and its type share one name, as Effect schemas do */
// Stands in for python/run.py: it never answers `follow`, and answers `speak` with every request
// it was sent before.
import process from "node:process";
import { createInterface } from "node:readline";

import { Schema } from "effect";

const Request = Schema.fromJsonString(
  Schema.Struct({ id: Schema.Int, op: Schema.String })
);

type Request = typeof Request.Type;
type Message =
  | { readonly ready: true; readonly version: string }
  | {
      readonly id: number;
      readonly ok: true;
      readonly result: readonly Request[];
    };

const say = (message: Message) =>
  process.stdout.write(`${JSON.stringify(message)}\n`);
const asked: Request[] = [];

say({ ready: true, version: "1.13.8" });
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = Schema.decodeUnknownSync(Request)(line);
  if (request.op === "speak") {
    say({ id: request.id, ok: true, result: asked });
  } else {
    asked.push(request);
  }
});
