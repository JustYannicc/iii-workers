import assert from "node:assert/strict";
import { chmodSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { test } from "vitest";

import { keyCommand } from "../src/key-command.ts";
import { isName, openKeyList } from "../src/key-list.ts";
import { keyPlace } from "../src/key-place.ts";
import { makeSessions } from "../src/key-sessions.ts";
import { ADDRESS, keyFile, keyList, makeDevice } from "./key-device.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

test("a code lets one key in, once, within ten minutes", () => {
  const list = keyList();
  const { key } = makeDevice();
  assert.equal(list.letIn("0000-0000-0000", key, "Phone", NOW), undefined);
  const { code, endsAt } = list.newCode(NOW);
  assert.match(code, /^(?:[0-9A-HJKMNP-TV-Z]{4}-){2}[0-9A-HJKMNP-TV-Z]{4}$/u);
  assert.equal(endsAt, NOW + 10 * MINUTE);
  assert.equal(list.letIn(code, key, "Phone", endsAt), undefined);
  // As a person may type it.
  const typed = code.toLowerCase().replaceAll("-", " ").replaceAll("0", "o");
  assert.equal(list.letIn(typed, key, "Phone", NOW + 1), 1);
  assert.equal(list.letIn(code, makeDevice().key, "Other", NOW + 2), undefined);
  assert.deepEqual(list.devices(), [
    { let_in_at: NOW + 1, nr: 1, says: "Phone", taken_back_at: null },
  ]);
  assert.deepEqual(list.standing(key), { is: "in", nr: 1 });
});

test("a newer code voids the earlier one, and ten wrong ones void the newer", () => {
  const list = keyList();
  const { key } = makeDevice();
  const first = list.newCode(NOW);
  const second = list.newCode(NOW);
  assert.equal(list.letIn(first.code, key, "Phone", NOW), undefined);
  for (let wrong = 0; wrong < 9; wrong += 1) {
    list.letIn("0000-0000-0000", key, "Phone", NOW);
  }
  assert.equal(list.letIn(second.code, key, "Phone", NOW), undefined);
  assert.deepEqual(list.standing(key), { is: "unknown" });
});

test("a key that was taken back stays out, and its code stays for a new one", () => {
  const list = keyList();
  const { key } = makeDevice();
  assert.equal(list.letIn(list.newCode(NOW).code, key, "Phone", NOW), 1);
  assert.equal(list.takeBack(1, NOW + 1), true);
  assert.equal(list.takeBack(1, NOW + 2), false);
  assert.equal(list.takeBack(2, NOW + 2), false);
  assert.equal(list.isIn(1), false);
  assert.deepEqual(list.standing(key), { is: "taken back", nr: 1 });
  const { code } = list.newCode(NOW + 3);
  assert.equal(list.letIn(code, key, "Phone", NOW + 3), undefined);
  assert.equal(list.letIn(code, makeDevice().key, "Phone", NOW + 3), 2);
});

test("the list is only opened when nobody else could change it", () => {
  const file = keyFile();
  const list = keyList(file);
  assert.equal(statSync(file).mode % 0o1000, 0o600);
  // The command in a terminal and the worker see the same list.
  const beside = keyList(file);
  const { key } = makeDevice();
  assert.equal(list.letIn(beside.newCode(NOW).code, key, "Phone", NOW), 1);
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
  for (const odd of ["", "x".repeat(61), "a\nb", "\u001B[2J", "a\u202Eb"]) {
    assert.equal(isName(odd), false);
  }
});

test("a bearer lasts fifteen minutes and only while its device is on the list", () => {
  const list = keyList();
  const nr = list.letIn(list.newCode(NOW).code, makeDevice().key, "A", NOW);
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
    CAPTURE_KEY_EXEMPT: "192.0.2.7, 2001:db8::7",
    CAPTURE_KEY_REQUIRED: "yes",
  });
  assert.ok(on._tag === "Success" && on.success?.required === true);
  assert.equal(on.success.exempt.check("192.0.2.7"), true);
  assert.equal(on.success.exempt.check("192.0.2.8"), false);
  assert.equal(on.success.exempt.check("2001:db8:0::7", "ipv6"), true);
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
  const run = (args: readonly string[], isTerminal = true) => {
    let said = "";
    const code = Effect.runSync(
      keyCommand(
        { CAPTURE_KEY_ADDRESS: ADDRESS, CAPTURE_KEY_FILE: file },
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
  const [code = ""] = made.said.split("\n");
  assert.equal(list.letIn(code, makeDevice().key, "Phone", Date.now()), 1);
  assert.match(run(["list"]).said, /^1 {2}Phone {2}let in .+ UTC\n$/u);
  assert.deepEqual(run(["remove", "2"]), {
    code: 1,
    said: "No device 2 is in.\n",
  });
  assert.deepEqual(run(["remove", "1"]), { code: 0, said: "1 is off.\n" });
  assert.equal(list.isIn(1), false);
  assert.match(run(["list"]).said, /taken off/u);
  chmodSync(file, 0o644);
  const open = run(["list"]);
  assert.equal(open.code, 1);
  assert.match(open.said, /mode 0600\n$/u);
  chmodSync(file, 0o600);
  for (const wrong of [[], ["remove"], ["remove", "1", "2"], ["remove", "x"]]) {
    assert.equal(run(wrong).code, 2);
  }
});
