// A copy of a key from the person's vault, for one other worker: what it is called, who may read it,
// that nothing connect did not make is written over or deleted, and when a copy goes. The vault is a
// stand-in answering as onepassword's own contracts say.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { Layer } from "effect";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, serve } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { listKeys, releaseKey } from "onepassword/contracts";
import { onTestFinished, test } from "vitest";

import { functionsList } from "../src/callees.ts";
import { copyVaultKeyFor } from "../src/contracts.ts";
import { patternOf, reserved } from "../src/declared-names.ts";
import { checkAccountsLive } from "../src/functions.ts";
import { keyName } from "../src/token-store.ts";
import { vaultCopies } from "../src/vault-copies.ts";
import {
  copyVaultKeyForLive,
  vaultSettingsChangedLive,
} from "../src/vault-keys.ts";
import { makeWorld, open } from "./harness.ts";
import { recordingTracer } from "./listed-world.ts";

const KEY = "-----BEGIN KEY-----\nk-canary-0123456789\n-----END KEY-----\n";
const DAY_MS = 24 * 60 * 60_000;

interface Item {
  readonly title: string;
  /** What it is called once it is opened, when it was renamed since it was listed. */
  readonly renamed?: string;
  readonly value?: string;
  readonly websites?: readonly string[];
}

/** What the vault's worker and the engine answer; `listed` and `released` count what 1Password is asked. */
interface Vault {
  /** Whether the person turned copying on; `unsaid` by a worker from before that setting. */
  copies: boolean | "unsaid";
  functions: readonly string[];
  listed: number;
  offered: boolean;
  released: number;
  /** 1Password does not answer. */
  silent: boolean;
  /** The nth note connect makes of a copy fails: connect stops there. */
  stopsAtNote?: number;
}
const TAKES_ONE = "github::actions-secret::set";
const isOfCopies = Schema.is(
  Schema.Struct({ scope: Schema.Literal("connect.vault-copies") })
);

const refused = (code: string) =>
  Effect.succeed({ error: { code, message: "vault-words" } });

/** Connect beside a vault with these items; `vault` can change while it runs. */
const world = (items: Item[]) => {
  const events: WideEvent[] = [];
  const logs: string[] = [];
  const vault: Vault = {
    copies: true,
    functions: [TAKES_ONE],
    listed: 0,
    offered: true,
    released: 0,
    silent: false,
  };
  let notes = 0;
  const made = makeWorld(
    {
      caller: { worker: "harness" },
      onEvent: (event) => {
        events.push(event);
      },
      onLog: (_level, message) => {
        logs.push(message);
      },
    },
    ({ functionId, payload }, proceed) => {
      if (functionId === functionsList.id) {
        const isWhole = Schema.is(
          Schema.Struct({ include_internal: Schema.Literal(true) })
        )(payload);
        return Effect.succeed({
          functions: vault.functions
            // The engine leaves an internal function out unless it is asked for those too.
            .filter(() => isWhole)
            .map((id) => ({ function_id: id, worker_name: "github" })),
        });
      }
      if (functionId === stateSet.id && isOfCopies(payload)) {
        notes += 1;
        return notes === vault.stopsAtNote
          ? Effect.fail(
              new CallFailed({ code: "TIMEOUT", functionId, message: "late" })
            )
          : proceed;
      }
      if (functionId !== listKeys.id && functionId !== releaseKey.id) {
        return proceed;
      }
      if (vault.silent) {
        return refused("ONEPASSWORD_UNAVAILABLE");
      }
      if (!vault.offered) {
        return refused("KEYS_NOT_OFFERED");
      }
      if (functionId === listKeys.id) {
        const also = vault.copies === true ? { copies: true } : {};
        // One from before the setting takes no notice of a field it does not know.
        if (
          vault.copies !== "unsaid" &&
          Schema.is(Schema.Struct({ without_keys: Schema.Literal(true) }))(
            payload
          )
        ) {
          return Effect.succeed({ ...also, keys: [] });
        }
        vault.listed += 1;
        return Effect.succeed({
          ...also,
          keys: items.map(({ title, websites = [] }, index) => ({
            id: `i${index}`,
            title,
            websites,
          })),
        });
      }
      const { for: purpose, id } = Schema.decodeUnknownSync(
        Schema.Struct({
          for: Schema.optionalKey(Schema.String),
          id: Schema.String,
        })
      )(payload);
      if (purpose === "copy" && vault.copies === false) {
        return refused("COPIES_NOT_OFFERED");
      }
      vault.released += 1;
      const item = items[Number(id.slice(1))];
      return Effect.succeed(
        item?.value === undefined
          ? { error: { code: "VALUE_MISSING", message: "vault-words" } }
          : {
              title: item.renamed ?? item.title,
              value: item.value,
              websites: item.websites ?? [],
            }
      );
    }
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const { traced, tracer } = recordingTracer();
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof made.layer>>
  ) =>
    await opened.run(
      effect.pipe(
        Effect.provide(serve(copyVaultKeyForLive)),
        Effect.withTracer(tracer)
      )
    );
  return { events, logs, made, run, traced, vault };
};

const copy = (name: string) =>
  call(copyVaultKeyFor, { name, worker: "github" });
const check = checkAccountsLive.handler({});
/** The onepassword worker took a change of its settings. */
const settingsChanged = vaultSettingsChangedLive.handler({});
/** The copies there are, or were cut short. */
const copiesIn = (secrets: ReadonlyMap<string, string>) =>
  [...secrets.keys()].filter((name) => name.startsWith("copy."));

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "it was refused");
  return JSON.stringify(
    Option.getOrUndefined(Cause.findErrorOption(exit.cause))
  );
};

/** The copy was made this long ago. */
const agedBy = (ms: number) =>
  Effect.gen(function* aged() {
    for (const one of yield* vaultCopies.list) {
      yield* vaultCopies.set(one.secret.toLowerCase(), {
        ...one,
        made_at: new Date(Date.parse(one.made_at) - ms).toISOString(),
      });
    }
  });

test("a copy is named after its item, holds it whole, and only the worker it is for can read it", async () => {
  const { events, made, run } = world([{ title: "NPM publish", value: KEY }]);
  const exit = await run(copy("NPM publish"));
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.value_from, "secret://copy.github.NPM-publish");
  assert.ok(Date.parse(exit.value.until) > Date.now());
  assert.equal(made.secrets.get("copy.github.NPM-publish"), KEY);
  assert.equal(made.handedOver.get("copy.github.NPM-publish"), "github");
  const kept = await run(vaultCopies.list);
  assert.ok(Exit.isSuccess(kept));
  const said = JSON.stringify([exit.value, events, kept.value]);
  assert.equal(said.includes("k-canary"), false);
  assert.equal(JSON.stringify(events).includes("NPM"), false);
  assert.deepEqual(made.records("connect.accounts"), []);
});

test("asked again, the copy is made anew from what the item holds now", async () => {
  const items: Item[] = [{ title: "npm", value: "one" }];
  const { made, run } = world(items);
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  items[0] = { title: "npm", value: "two" };
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  assert.equal(made.secrets.get("copy.github.npm"), "two");
  // The person wrote the title another way since: still one copy.
  items[0] = { title: "NPM", value: "three" };
  assert.ok(Exit.isSuccess(await run(copy("NPM"))));
  const copies = [...made.secrets].filter(([name]) => name.startsWith("copy."));
  assert.deepEqual(copies, [["copy.github.NPM", "three"]]);
});

test("a secret connect did not make is neither written over nor deleted", async () => {
  const { made, run } = world([{ title: "npm", value: KEY }]);
  made.secrets.set("copy.github.npm", "theirs");
  assert.match(failureOf(await run(copy("npm"))), /vault-keys\.copy-taken/u);
  assert.equal(made.secrets.get("copy.github.npm"), "theirs");
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.get("copy.github.npm"), "theirs");

  // One for the GitHub worker alone, which connect may not read: still said as what it is.
  made.forbidden.add("copy.github.npm");
  assert.match(failureOf(await run(copy("npm"))), /vault-keys\.copy-taken/u);
  assert.equal(made.secrets.get("copy.github.npm"), "theirs");
  assert.deepEqual(made.records("connect.vault-copies"), []);
  made.forbidden.delete("copy.github.npm");

  // One of connect's was used, and somebody made another under its name since.
  made.secrets.delete("copy.github.npm");
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  made.secrets.set("copy.github.npm", "theirs");
  assert.match(failureOf(await run(copy("npm"))), /vault-keys\.copy-taken/u);
  await run(agedBy(DAY_MS));
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.get("copy.github.npm"), "theirs");
});

test("items whose copies would have one name are named, and none is picked", async () => {
  const { made, run } = world([
    {
      title: "NPM Publish",
      value: KEY,
      websites: ["https://npm.example.com/tokens?key=hidden"],
    },
    { title: "npm-publish", value: KEY, websites: ["npm.example.net"] },
  ]);
  const said = failureOf(await run(copy("npm-publish")));
  assert.match(said, /VaultKeysAlike/u);
  assert.match(said, /NPM Publish.*npm\.example\.com/u);
  assert.match(said, /npm-publish.*npm\.example\.net/u);
  assert.equal(said.includes("hidden"), false);
  assert.equal(
    [...made.secrets.keys()].some((name) => name.startsWith("copy.")),
    false
  );
});

test("an item is refused for a name no secret can have, a new title, no value or too much of it", async () => {
  const { made, run } = world([
    { title: "Schlüssel", value: KEY },
    { title: "n".repeat(120), value: KEY },
    { renamed: "Other", title: "Renamed", value: KEY },
    { title: "Empty" },
    { title: "Big", value: "x".repeat(48 * 1024 + 1) },
    { title: "Just fits", value: "x".repeat(48 * 1024) },
  ]);
  const cases = [
    ["Schlüssel", "copy-title"],
    ["n".repeat(120), "copy-title"],
    ["Renamed", "copy-not-found"],
    ["Nowhere", "copy-not-found"],
    ["Empty", "empty"],
    ["Big", "copy-too-big"],
  ] as const;
  await Promise.all(
    cases.map(async ([name, phrase]) => {
      const said = failureOf(await run(copy(name)));
      assert.ok(said.includes(`vault-keys.${phrase}`), `${name}: ${said}`);
    })
  );
  assert.ok(Exit.isSuccess(await run(copy("Just fits"))));
  assert.equal(made.records("connect.accounts").length, 0);
});

test("a copy goes after a day and not before, and one that was used is forgotten", async () => {
  const { made, run, vault } = world([
    { title: "npm", value: KEY },
    { title: "used", value: KEY },
  ]);
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  assert.ok(Exit.isSuccess(await run(copy("used"))));
  made.secrets.delete("copy.github.used");
  await run(agedBy(DAY_MS - 60_000));
  assert.ok(Exit.isSuccess(await run(check)));
  assert.ok(made.secrets.has("copy.github.npm"));
  await run(agedBy(60_000));
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.has("copy.github.npm"), false);
  const left = await run(vaultCopies.list);
  assert.ok(Exit.isSuccess(left));
  assert.deepEqual(left.value, []);
  // No look asked 1Password for anything.
  assert.equal(vault.listed, 2);
});

test("the same value put back under a copy's name is another secret, and stays", async () => {
  const { made, run } = world([{ title: "npm", value: KEY }]);
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  made.secrets.delete("copy.github.npm");
  made.secrets.set("copy.github.npm", KEY);
  await run(agedBy(DAY_MS));
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.get("copy.github.npm"), KEY);
  assert.deepEqual(made.records("connect.vault-copies"), []);
});

test("a copy that is gone after its use is forgotten at the next look, whatever the vault says", async () => {
  const { made, run, vault } = world([
    { title: "used", value: KEY },
    { title: "replaced", value: KEY },
  ]);
  assert.ok(Exit.isSuccess(await run(copy("used"))));
  assert.ok(Exit.isSuccess(await run(copy("replaced"))));
  // The worker it was for deleted each, and somebody keeps another secret under one name since.
  made.secrets.delete("copy.github.used");
  made.secrets.set("copy.github.replaced", "theirs");
  vault.silent = true;
  assert.ok(Exit.isSuccess(await run(check)));
  const left = await run(vaultCopies.list);
  assert.ok(Exit.isSuccess(left));
  assert.deepEqual(left.value, []);
  assert.equal(made.secrets.get("copy.github.replaced"), "theirs");
});

test.each([
  ["copying", { copies: false }],
  ["finding their keys", { offered: false }],
  ["neither, and its worker is from before copying", { copies: "unsaid" }],
] as const)(
  "with %s turned off every copy goes at once, and none is made",
  async (_, off) => {
    const { made, run, vault } = world([{ title: "npm", value: KEY }]);
    assert.ok(Exit.isSuccess(await run(copy("npm"))));
    Object.assign(vault, { ...off, released: 0 });
    // Its worker says of no other kind of change that anything goes.
    assert.ok(Exit.isSuccess(await run(settingsChanged)));
    assert.deepEqual(copiesIn(made.secrets), []);
    assert.deepEqual(made.records("connect.vault-copies"), []);
    const said = failureOf(await run(copy("npm")));
    assert.match(said, /not_set_up.*vault-keys\.copies-off/u);
    assert.equal(vault.released, 0);
    assert.deepEqual(copiesIn(made.secrets), []);
  }
);

test("the regular look finds it too, and a vault that does not answer or a change of another kind takes no copy", async () => {
  const { made, run, vault } = world([{ title: "npm", value: KEY }]);
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  assert.ok(Exit.isSuccess(await run(settingsChanged)));
  vault.copies = false;
  vault.silent = true;
  assert.ok(Exit.isSuccess(await run(settingsChanged)));
  assert.ok(Exit.isSuccess(await run(check)));
  assert.deepEqual(copiesIn(made.secrets), ["copy.github.npm"]);
  vault.silent = false;
  assert.ok(Exit.isSuccess(await run(check)));
  assert.deepEqual(copiesIn(made.secrets), []);
});

test("turned off between the look and the key being read, no copy is made", async () => {
  const { made, run, vault } = world([{ title: "npm", value: KEY }]);
  // The vault's worker lists the key while copying is on, and is asked for it a moment later.
  Object.defineProperty(vault, "copies", {
    get: () => vault.listed === 0,
  });
  const said = failureOf(await run(copy("npm")));
  assert.match(said, /vault-keys\.copies-off/u);
  assert.equal(vault.listed, 1);
  assert.equal(vault.released, 0);
  assert.deepEqual(copiesIn(made.secrets), []);
  assert.deepEqual(made.records("connect.vault-copies"), []);
});

test.each([
  ["copying", { copies: false }],
  ["finding their keys", { offered: false }],
] as const)(
  "with %s off, that is why a copy is refused, whatever else is missing, and no name is read from the vault",
  async (_, off) => {
    const { made, run, vault } = world([{ title: "npm", value: KEY }]);
    Object.assign(vault, off);
    for (const functions of [[], [TAKES_ONE]]) {
      vault.functions = functions;
      for (const name of ["npm", "no such key", "schlüssel"]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other.
        const said = failureOf(await run(copy(name)));
        assert.match(said, /not_set_up.*vault-keys\.copies-off/u, name);
      }
    }
    assert.deepEqual([vault.listed, vault.released], [0, 0]);
    assert.deepEqual(copiesIn(made.secrets), []);
    assert.deepEqual(made.records("connect.vault-copies"), []);
  }
);

test("without the function a copy is for, nothing is read from the vault", async () => {
  const { made, run, vault } = world([{ title: "npm", value: KEY }]);
  vault.functions = ["github::repo::list"];
  const said = failureOf(await run(copy("npm")));
  assert.match(said, /not_set_up.*vault-keys\.copy-no-use/u);
  assert.deepEqual([vault.listed, vault.released], [0, 0]);
  assert.deepEqual(copiesIn(made.secrets), []);
});

test("a copy that cannot be deleted stops neither the others nor the check, and is said once", async () => {
  const { logs, made, run } = world([
    { title: "first", value: KEY },
    { title: "second", value: KEY },
  ]);
  assert.ok(Exit.isSuccess(await run(copy("first"))));
  assert.ok(Exit.isSuccess(await run(copy("second"))));
  await run(agedBy(DAY_MS));
  made.refuseRemoves.add("copy.github.first");
  assert.ok(Exit.isSuccess(await run(check)));
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.has("copy.github.second"), false);
  const said = logs.filter((line) => line.includes("copies of vault keys"));
  assert.equal(said.length, 1, said.join("\n"));
  made.refuseRemoves.clear();
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.has("copy.github.first"), false);
});

test("a copy cut short on its way is found again, whichever step it stopped at", async () => {
  // Written, and its answer lost: connect can still read it.
  const lost = world([{ title: "npm", value: KEY }]);
  lost.made.beforeWrite = (name) => {
    lost.made.loseNextAnswer = name.startsWith("copy.");
  };
  assert.ok(Exit.isFailure(await lost.run(copy("npm"))));
  assert.ok(lost.made.secrets.has("copy.github.npm"));
  assert.ok(Exit.isSuccess(await lost.run(check)));
  assert.equal(lost.made.secrets.has("copy.github.npm"), false);

  // Not handed over: asked again, it is made anew and handed over.
  const kept = world([{ title: "npm", value: KEY }]);
  kept.made.refuseReaders.add("copy.github.npm");
  assert.ok(Exit.isFailure(await kept.run(copy("npm"))));
  kept.made.refuseReaders.clear();
  assert.ok(Exit.isSuccess(await kept.run(copy("npm"))));
  assert.equal(kept.made.handedOver.get("copy.github.npm"), "github");
});

test.each([
  ["before it was written", 1, false],
  ["before its mark was noted", 2, true],
  ["after it was handed over, before that was noted", 3, true],
] as const)(
  "connect stopping %s leaves nothing the next look does not delete",
  async (_, note, isThere) => {
    const { made, run, vault } = world([{ title: "npm", value: KEY }]);
    vault.stopsAtNote = note;
    assert.ok(Exit.isFailure(await run(copy("npm"))));
    assert.equal(made.secrets.has("copy.github.npm"), isThere);
    assert.equal(made.handedOver.has("copy.github.npm"), note === 3);
    assert.ok(Exit.isSuccess(await run(check)));
    assert.deepEqual(copiesIn(made.secrets), []);
    assert.deepEqual(made.records("connect.vault-copies"), []);
  }
);

test("a store that does not say what it wrote leaves a copy the next look deletes", async () => {
  const { made, run } = world([{ title: "npm", value: KEY }]);
  made.afterWrite = (name) => {
    made.refuseMarks.add(name);
  };
  assert.ok(Exit.isFailure(await run(copy("npm"))));
  assert.deepEqual(copiesIn(made.secrets), ["copy.github.npm"]);
  made.refuseMarks.clear();
  assert.ok(Exit.isSuccess(await run(check)));
  assert.deepEqual(copiesIn(made.secrets), []);
});

test("a copy that was cut short goes at the next look, and nothing connect says holds its value", async () => {
  const { events, logs, made, run, traced } = world([
    { title: "npm", value: KEY },
  ]);
  made.refuseReaders.add("copy.github.npm");
  // Made, and still readable by connect: it could not hand it over.
  const exit = await run(copy("npm"));
  assert.match(failureOf(exit), /"kind":"store"/u);
  assert.equal(made.secrets.get("copy.github.npm"), KEY);
  assert.equal(made.handedOver.has("copy.github.npm"), false);
  // Nobody asks for it again.
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.has("copy.github.npm"), false);
  const left = await run(vaultCopies.list);
  assert.ok(Exit.isSuccess(left));
  assert.deepEqual(left.value, []);
  assert.ok(traced.some((line) => line.includes("connect.makeVaultCopy")));
  const said = [failureOf(exit), JSON.stringify(events), ...logs, ...traced];
  assert.equal(said.join("\n").includes("k-canary"), false);
});

test("the record of a copy whose secret is not there yet waits for it", async () => {
  const { made, run } = world([{ title: "npm", value: KEY }]);
  // The write is under way when connect stops hearing of it, and arrives later.
  made.beforeWrite = (name) => {
    made.loseNextAnswer = name.startsWith("copy.");
  };
  made.afterWrite = (name) => {
    if (name.startsWith("copy.")) {
      made.secrets.delete(name);
    }
  };
  assert.ok(Exit.isFailure(await run(copy("npm"))));
  assert.ok(Exit.isSuccess(await run(check)));
  made.secrets.set("copy.github.npm", KEY);
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.has("copy.github.npm"), false);
});

test("what connect remembers of a copy is no plain hash of its value", async () => {
  const { run } = world([{ title: "door", value: "1234" }]);
  assert.ok(Exit.isSuccess(await run(copy("door"))));
  const kept = await run(vaultCopies.list);
  assert.ok(Exit.isSuccess(kept));
  const plain = createHash("sha256").update("1234").digest("hex");
  assert.equal(kept.value.length, 1);
  assert.match(kept.value[0]?.written ?? "", /^[0-9a-f]{64}$/u);
  assert.notEqual(kept.value[0]?.written, plain);
});

test("nothing else of connect's can have a copy's name", () => {
  for (const name of ["copy.github.npm", "COPY.x", "{ACCOUNT}.npm"]) {
    assert.equal(reserved(patternOf(name)), true, name);
  }
  assert.equal(reserved(patternOf("COPYRIGHT_TOKEN")), false);
  assert.equal(keyName("secret://copy.github.npm"), undefined);
  assert.equal(keyName("secret://Copy.github.npm"), undefined);
  assert.equal(keyName("secret://COPYRIGHT_TOKEN"), "COPYRIGHT_TOKEN");
});
