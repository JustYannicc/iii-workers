// Another Anki device for the tests, such as a person's computer: its own collection, opened with
// the same bridge to Anki's library, talking to the same sync server as the worker. It speaks the
// bridge's protocol directly, without the worker.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";

import { machine, pythonCommand } from "../src/machine.ts";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const RUN = here("../python/run.py");

/** The Python with Anki's library, as the worker runs it: ANKI_PYTHON, else uv fetching anki. */
export const { python } = machine();

const Reply = Schema.Struct({
  defect: Schema.optionalKey(Schema.String),
  failure: Schema.optionalKey(Schema.Struct({ _tag: Schema.String })),
  ok: Schema.Boolean,
  result: Schema.optionalKey(Schema.Unknown),
  wrote: Schema.optionalKey(Schema.Boolean),
});
const decodeReply = Schema.decodeUnknownSync(Schema.fromJsonString(Reply));

export const device = async () => {
  const [command, argv] = pythonCommand(python, ["-I", RUN]);
  const child = spawn(command, argv, {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  await lines.next();
  /** One request; its answer, success or failure. */
  const ask = async (
    op: string,
    args: Record<string, unknown> = {}
  ): Promise<typeof Reply.Type> => {
    child.stdin.write(`${JSON.stringify({ args, id: 1, op })}\n`);
    const line = await lines.next();
    return decodeReply(String(line.value));
  };
  /** One request that must succeed; its result. */
  const must = async (op: string, args: Record<string, unknown> = {}) => {
    const reply = await ask(op, args);
    assert.ok(reply.ok, `${op}: ${JSON.stringify(reply)}`);
    return reply.result;
  };
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
  };
  return { ask, close, must };
};

/** What tests/undisturbed.py finds of each operation that says it changes nothing, by its name. */
export const undisturbed = (folder: string) => {
  const [command, argv] = pythonCommand(python, [
    "-I",
    here("undisturbed.py"),
    here("../python"),
    folder,
  ]);
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        found: Schema.Record(
          Schema.String,
          Schema.Record(Schema.String, Schema.Boolean)
        ),
        owed: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
        refused: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
      })
    )
  )(execFileSync(command, argv, { encoding: "utf-8" }));
};

/**
 * What Anki on a computer can do and the worker refuses: add a field to a note type, which forces
 * a full sync, then upload over the server, as a person would choose in Anki's full-sync prompt.
 */
export const fullUploadFromComputer = (
  folder: string,
  endpoint: string,
  username: string,
  password: string
) => {
  const script = `
import sys
import anki.collection
import anki.lang
from anki.collection import Collection
anki.lang.set_lang("en_US")
folder, endpoint, user, password = sys.argv[1:5]
col = Collection(folder + "/collection.anki2")
auth = col.sync_login(user, password, endpoint)
col.sync_collection(auth, False)
m = col.models.by_name("Basic")
col.models.add_field(m, col.models.new_field("Extra"))
col.models.update_dict(m)
col.close_for_full_sync()
col.full_upload_or_download(auth=auth, server_usn=None, upload=True)
print("uploaded")
`;
  const [command, argv] = pythonCommand(python, [
    "-I",
    "-c",
    script,
    folder,
    endpoint,
    username,
    password,
  ]);
  // The worker's processes are its own children, so blocking this one for the upload is fine.
  return execFileSync(command, argv, { encoding: "utf-8" }).trim();
};
