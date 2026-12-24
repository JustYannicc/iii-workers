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
 * Forty cards with three months of reviews and two without, written into a new collection as if studied here, and
 * for each card in `elsewhere` a memory that another device gave it, from reviews this collection
 * does not have. Of the two, the first has only a manual reschedule in the review log, the last
 * nothing. `rewrite` leaves what is kept of a card as an older Anki or another app would write it:
 * an empty text for nothing, its names in another order, or fewer digits and no decay, as Anki 25.02
 * did. Or it answers the forty in Anki, or gives five a stability that is 1% higher. It answers the
 * cards' ids. Open the collection only afterwards.
 */
export const studied = (
  folder: string,
  elsewhere: readonly number[] = [],
  rewrite:
    | "answered"
    | "as_it_is"
    | "emptied"
    | "higher"
    | "shortened"
    | "turned_round" = "as_it_is"
) => {
  const script = `
import json, os, random, sys, time
import anki.collection
import anki.lang
from anki.collection import Collection
anki.lang.set_lang("en_US")
folder, elsewhere, rewrite = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
os.makedirs(folder, exist_ok=True)
col = Collection(folder + "/collection.anki2")
random.seed(1)
now, entry = int(time.time() * 1000), 0
fresh = col.card_count() == 0
for at in range(42 if fresh else 0):
    note = col.new_note(col.models.by_name("Basic"))
    note.fields[0] = f"front {at}"
    col.add_note(note, 1)
    card = note.card_ids()[0]
    if at >= 40:
        col.db.execute("update cards set type=2, queue=2, due=5, ivl=30, factor=2500, reps=4 where id=?", card)
        if at == 40:
            col.db.execute("insert into revlog values (?,?,?,?,?,?,?,?,?)", now - 86400000, card, -1, 0, 30, 20, 2500, 0, 4)
        continue
    ago, interval, last, kind = 90, 1, -600, 0
    while ago > 0:
        rating = random.choice([1, 3, 3, 3, 4]) if kind else 3
        after = 1 if rating == 1 else max(1, int(interval * random.uniform(1.5, 2.6)))
        entry += 1
        col.db.execute("insert into revlog values (?,?,?,?,?,?,?,?,?)", now - ago * 86400000 + entry, card, -1, rating, after, last, 2500, 1000, kind)
        last = interval = after
        kind = 1
        ago -= interval
    col.db.execute("update cards set type=2, queue=2, due=5, ivl=?, factor=2500, reps=4 where id=?", interval, card)
for card in elsewhere:
    col.db.execute("update cards set data=? where id=?", json.dumps({"s": 55.5, "d": 4.4, "dr": 0.9}), card)
for card, data in col.db.all("select id, data from cards"):
    kept = json.loads(data or "{}")
    if rewrite == "emptied" and not kept:
        col.db.execute("update cards set data='' where id=?", card)
    if rewrite == "turned_round" and kept:
        col.db.execute("update cards set data=? where id=?", json.dumps(dict(reversed(kept.items()))), card)
    if rewrite == "shortened" and "s" in kept:
        kept.pop("decay", None)
        kept.update(s=round(kept["s"], 3), d=round(kept["d"], 3))
        col.db.execute("update cards set data=? where id=?", json.dumps(kept), card)
ids = col.db.list("select id from cards order by id")
for card in ids[:5] if rewrite == "higher" else []:
    kept = json.loads(col.db.scalar("select data from cards where id=?", card))
    col.db.execute("update cards set data=? where id=?", json.dumps({**kept, "s": kept["s"] * 1.01}), card)
for at, each in enumerate(ids[:40] if rewrite == "answered" else []):
    col.db.execute("update cards set due=? where id=?", col.sched.today, each)
    card = col.get_card(each)
    card.start_timer()
    states = col._backend.get_scheduling_states(card.id)
    col.sched.answer_card(col.sched.build_answer(card=card, states=states, rating=[1, 2, 3][at % 3]))
print(json.dumps(ids))
col.close()
`;
  const [command, argv] = pythonCommand(python, [
    "-I",
    "-c",
    script,
    folder,
    JSON.stringify(elsewhere),
    rewrite,
  ]);
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Array(Schema.Int))
  )(execFileSync(command, argv, { encoding: "utf-8" }).trim());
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
