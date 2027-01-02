import assert from "node:assert/strict";
import {
  chmodSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { onTestFinished, test } from "vitest";

import { keyCommand } from "../src/key-command.ts";
import { fingerprint, isName, openKeyList } from "../src/key-list.ts";
import type { KeyList } from "../src/key-list.ts";
import { keyPlace } from "../src/key-place.ts";
import { makeSessions } from "../src/key-sessions.ts";
import { ADDRESS, keyFile, keyList, makeDevice } from "./key-device.ts";

const NOW = 1_800_000_000_000;
const PHONE = "192.0.2.7";

const letIn = (
  list: KeyList,
  code: string,
  key: string,
  now: number,
  from?: string
) => list.letIn({ code, from, key, says: "Phone" }, now);
const MINUTE = 60_000;

test("a code lets one key in, once, within ten minutes", () => {
  const list = keyList();
  const { key } = makeDevice();
  assert.equal(letIn(list, "0000-0000-0000", key, NOW), undefined);
  const { code, endsAt } = list.newCode(NOW);
  assert.match(code, /^(?:[0-9A-HJKMNP-TV-Z]{4}-){2}[0-9A-HJKMNP-TV-Z]{4}$/u);
  assert.equal(endsAt, NOW + 10 * MINUTE);
  assert.equal(letIn(list, code, key, endsAt), undefined);
  // As a person may type it.
  const typed = code.toLowerCase().replaceAll("-", " ").replaceAll("0", "o");
  assert.equal(letIn(list, typed, key, NOW + 1), 1);
  assert.equal(letIn(list, code, makeDevice().key, NOW + 2), undefined);
  assert.deepEqual(list.devices(), [
    {
      key,
      let_in_at: NOW + 1,
      nr: 1,
      reads: 0,
      says: "Phone",
      taken_back_at: null,
    },
  ]);
  assert.deepEqual(list.standing(key), { is: "in", nr: 1 });
});

test("a newer code voids the earlier one, and five wrong ones void the newer", () => {
  const list = keyList();
  const { key } = makeDevice();
  const first = list.newCode(NOW);
  const second = list.newCode(NOW);
  assert.equal(letIn(list, first.code, key, NOW), undefined);
  for (let wrong = 0; wrong < 4; wrong += 1) {
    letIn(list, "0000-0000-0000", key, NOW);
  }
  assert.equal(letIn(list, second.code, key, NOW), undefined);
  assert.deepEqual(list.standing(key), { is: "unknown" });
});

test("letting a device in happens whole or not at all", () => {
  const file = keyFile();
  const list = keyList(file);
  const { key } = makeDevice();
  const { code } = list.newCode(NOW);
  const beside = new DatabaseSync(file);
  onTestFinished(() => {
    beside.close();
  });
  // The code is already used up when this stops the device from getting onto the list.
  beside.exec(
    "CREATE TRIGGER full BEFORE INSERT ON devices BEGIN SELECT RAISE(ABORT, 'full'); END"
  );
  assert.throws(() => letIn(list, code, key, NOW), /full/u);
  beside.exec("DROP TRIGGER full");
  assert.equal(letIn(list, code, key, NOW), 1);
  // While another process changes the list, nothing is decided on what it held before.
  beside.exec("BEGIN IMMEDIATE");
  assert.throws(() => letIn(list, code, key, NOW), /locked/u);
  beside.exec("ROLLBACK");
});

test("whoever was let in before there were two kinds goes on reading", () => {
  const file = keyFile();
  keyList(file).close();
  const { key } = makeDevice();
  const before = new DatabaseSync(file);
  before.exec("ALTER TABLE devices DROP COLUMN reads");
  before.exec("ALTER TABLE code DROP COLUMN reads");
  before
    .prepare("INSERT INTO devices (key, says, let_in_at) VALUES (?, ?, ?)")
    .run(key, "Phone", NOW);
  before.close();
  const list = keyList(file);
  assert.equal(list.reads(1), true);
  const other = makeDevice().key;
  assert.equal(letIn(list, list.newCode(NOW).code, other, NOW), 2);
  assert.equal(list.reads(2), false);
});

test("a new code for a known device says anew what it may, and the person hears of it", () => {
  const list = keyList();
  const { key } = makeDevice();
  const again = (reads: boolean, now: number) => {
    const { code } = list.newCode(now, { reads });
    assert.equal(letIn(list, code, key, now), 1);
    const told = list.untold().length === 0;
    list.told(1, now);
    return { reads: list.reads(1), told };
  };
  assert.deepEqual(again(false, NOW), { reads: false, told: false });
  assert.deepEqual(again(false, NOW + 1), { reads: false, told: true });
  assert.deepEqual(again(true, NOW + 2), { reads: true, told: false });
  assert.deepEqual(again(false, NOW + 3), { reads: false, told: false });
});

test("a code for one device counts only from its addresses", () => {
  const list = keyList();
  const { key } = makeDevice();
  const { code } = list.newCode(NOW, {
    machines: [PHONE, "2001:db8::7"],
  });
  assert.equal(letIn(list, code, key, NOW), undefined);
  assert.equal(letIn(list, code, key, NOW, "192.0.2.8"), undefined);
  assert.equal(letIn(list, code, key, NOW, "2001:db8::7"), 1);
});

test("wrong codes void only the code that waits: a new one counts at once", () => {
  const list = keyList();
  const { key } = makeDevice();
  for (let round = 0; round < 10; round += 1) {
    const { code } = list.newCode(NOW);
    for (let wrong = 0; wrong < 5; wrong += 1) {
      letIn(list, "0000-0000-0000", key, NOW);
    }
    assert.equal(letIn(list, code, key, NOW), undefined);
  }
  assert.equal(letIn(list, list.newCode(NOW).code, key, NOW), 1);
});

test("a list that was moved away or replaced lets nobody in until a new start", () => {
  const file = keyFile();
  const list = keyList(file);
  assert.equal(letIn(list, list.newCode(NOW).code, makeDevice().key, NOW), 1);
  renameSync(file, `${file}.old`);
  assert.throws(() => list.isIn(1), /not the file/u);
  keyList(file);
  assert.throws(() => list.isIn(1), /not the file/u);
  assert.throws(() => list.newCode(NOW), /not the file/u);
});

test("a key that was taken back stays out, and its code stays for a new one", () => {
  const list = keyList();
  const { key } = makeDevice();
  assert.equal(letIn(list, list.newCode(NOW).code, key, NOW), 1);
  assert.equal(list.takeBack(1, NOW + 1), true);
  assert.equal(list.takeBack(1, NOW + 2), false);
  assert.equal(list.takeBack(2, NOW + 2), false);
  assert.equal(list.isIn(1), false);
  assert.deepEqual(list.standing(key), { is: "taken back", nr: 1 });
  const { code } = list.newCode(NOW + 3);
  assert.equal(letIn(list, code, key, NOW + 3), undefined);
  assert.equal(letIn(list, code, makeDevice().key, NOW + 3), 2);
});

test("the list is only opened when nobody else could change it", () => {
  const file = keyFile();
  const list = keyList(file);
  assert.equal(statSync(file).mode % 0o1000, 0o600);
  // The command in a terminal and the worker see the same list.
  const beside = keyList(file);
  const { key } = makeDevice();
  assert.equal(letIn(list, beside.newCode(NOW).code, key, NOW), 1);
  beside.takeBack(1, NOW);
  assert.equal(list.isIn(1), false);

  chmodSync(file, 0o640);
  assert.throws(() => openKeyList(file), /mode 0600/u);
  chmodSync(file, 0o600);
  const folder = path.dirname(file);
  const link = path.join(folder, "link.sqlite");
  symlinkSync(file, link);
  assert.throws(() => openKeyList(link), /own file/u);
  const other = path.join(folder, "other.sqlite");
  writeFileSync(other, "not a list at all, but long enough", { mode: 0o600 });
  assert.throws(() => openKeyList(other));
  chmodSync(folder, 0o755);
  assert.throws(() => openKeyList(file), /mode 0700/u);
  chmodSync(folder, 0o700);
});

test("a name can't steer the terminal it is shown in", () => {
  assert.ok(isName("Pixel 9, Büro ☀"));
  const odds = [
    "",
    " ",
    "x".repeat(61),
    "a\nb",
    "\u001B[2J",
    "a\u202Eb",
    "https://example.com",
    "www.a",
  ];
  for (const odd of odds) {
    assert.equal(isName(odd), false);
  }
});

test("a bearer lasts fifteen minutes and only while its device is on the list", () => {
  const list = keyList();
  const nr = letIn(list, list.newCode(NOW).code, makeDevice().key, NOW);
  assert.equal(nr, 1);
  const sessions = makeSessions(list);
  const { bearer, endsAt } = sessions.begin(1, NOW);
  assert.equal(endsAt, NOW + 15 * MINUTE);
  assert.equal(sessions.whose(bearer, endsAt - 1), 1);
  assert.equal(sessions.whose(bearer, endsAt), undefined);
  assert.equal(sessions.whose(`${bearer}x`, NOW), undefined);
  // Eight at once: the oldest goes.
  const later = Array.from({ length: 8 }, () => sessions.begin(1, NOW).bearer);
  assert.equal(sessions.whose(bearer, NOW), undefined);
  assert.deepEqual(
    later.map((one) => sessions.whose(one, NOW)),
    later.map(() => 1)
  );
  list.takeBack(1, NOW);
  assert.equal(sessions.whose(later[7] ?? "", NOW), undefined);
});

const place = (env: Record<string, string>) =>
  Effect.runSync(Effect.result(keyPlace(env)));

test("keys are off without their environment, and a wrong value stops the start", () => {
  const right = {
    CAPTURE_KEY_ADDRESS: ADDRESS,
    CAPTURE_KEY_FILE: "/var/lib/capture-keys/keys.sqlite",
  };
  const off = place({ CAPTURE_KEY_REQUIRED: "no" });
  assert.ok(off._tag === "Success" && off.success === undefined);
  const on = place({
    ...right,
    CAPTURE_KEY_EXEMPT: "192.0.2.7, 2001:DB8:0::7",
    CAPTURE_KEY_REQUIRED: "yes",
  });
  assert.ok(on._tag === "Success" && on.success?.required === true);
  assert.equal(on.success.exempt.has("192.0.2.7"), true);
  assert.equal(on.success.exempt.has("192.0.2.8"), false);
  assert.equal(on.success.exempt.has("2001:db8::7"), true);
  const wrong = [
    { CAPTURE_KEY_REQUIRED: "yes" },
    { CAPTURE_KEY_EXEMPT: "192.0.2.7" },
    { ...right, CAPTURE_KEY_REQUIRED: "true" },
    { ...right, CAPTURE_KEY_EXEMPT: "192.0.2.0/24" },
    { ...right, CAPTURE_KEY_FILE: "keys.sqlite" },
    { ...right, CAPTURE_KEY_FILE: "/var/lib/../keys.sqlite" },
    { ...right, CAPTURE_KEY_ADDRESS: "http://capture.example.com" },
    { ...right, CAPTURE_KEY_ADDRESS: `${ADDRESS}/` },
    { ...right, CAPTURE_KEY_ADDRESS: "https://Capture.example.com" },
    { CAPTURE_KEY_ADDRESS: ADDRESS },
    { CAPTURE_KEY_FILE: right.CAPTURE_KEY_FILE },
  ];
  assert.deepEqual(
    wrong.map((env) => place(env)._tag),
    wrong.map(() => "Failure")
  );
});

test("the terminal command makes a code, lists devices and takes one off", () => {
  const file = keyFile();
  const run = (args: readonly string[], isTerminal = true, required = "no") => {
    let said = "";
    const code = Effect.runSync(
      keyCommand(
        {
          CAPTURE_KEY_ADDRESS: ADDRESS,
          CAPTURE_KEY_FILE: file,
          CAPTURE_KEY_REQUIRED: required,
        },
        args,
        {
          isTerminal,
          say: (text) => {
            said += text;
          },
        }
      )
    );
    return { code, said };
  };
  assert.deepEqual(run(["list"]), {
    code: 0,
    said: "No device was let in yet.\n",
  });
  const piped = run(["new"], false);
  assert.equal(piped.code, 1);
  assert.doesNotMatch(piped.said, /\w{4}-\w{4}-\w{4}/u);
  const made = run(["new"]);
  assert.equal(made.code, 0);
  const list = keyList(file);
  const { key } = makeDevice();
  // For one device it may go into a pipe: the code and nothing else.
  const single = run(["new", "--for", PHONE], false);
  assert.match(single.said, /^\w{4}-\w{4}-\w{4}\n$/u);
  const code = single.said.trim();
  assert.equal(letIn(list, code, key, Date.now(), "192.0.2.8"), undefined);
  assert.equal(letIn(list, code, key, Date.now(), PHONE), 1);
  const listed = run(["list"]).said;
  assert.ok(
    listed.startsWith(
      `1  ${fingerprint(key)}  Phone  only puts captures in  let in `
    )
  );
  // The same device again, with a code that lets it read.
  const more = run(["new", "--reads", "--for", PHONE], false).said.trim();
  assert.equal(letIn(list, more, key, Date.now(), PHONE), 1);
  assert.match(run(["list"]).said, /Phone {2}reads captures too {2}let in/u);
  assert.match(run(["new", "--reads"]).said, /that reads captures too\.\n$/u);
  assert.deepEqual(run(["remove", "2"], true, "yes"), {
    code: 1,
    said: "No device 2 is in.\n",
  });
  const removed = run(["remove", "1"]);
  assert.equal(removed.code, 0);
  assert.match(removed.said, /^1 is off\.\n.+with the login alone\.\n$/u);
  assert.equal(list.isIn(1), false);
  assert.match(run(["list"]).said, /taken off/u);
  chmodSync(file, 0o644);
  const open = run(["list"]);
  assert.equal(open.code, 1);
  assert.match(open.said, /mode 0600\n$/u);
  chmodSync(file, 0o600);
  for (const wrong of [
    [],
    ["remove"],
    ["remove", "1", "2"],
    ["remove", "x"],
    ["new", "--for"],
    ["new", "--for", "phone"],
    ["new", "--read"],
    ["new", "--reads", "--for"],
    ["new", "--for", PHONE, "--reads"],
  ]) {
    assert.equal(run(wrong).code, 2);
  }
});
