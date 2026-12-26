// A copy of a key from the person's vault, for one other worker: what it is called, who may read it,
// that nothing connect did not make is written over or deleted, and when a copy goes. The vault is a
// stand-in answering as onepassword's own contracts say.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { Layer } from "effect";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { listKeys, releaseKey } from "onepassword/contracts";
import { onTestFinished, test } from "vitest";

import { copyVaultKeyFor } from "../src/contracts.ts";
import { patternOf, reserved } from "../src/declared-names.ts";
import { checkAccountsLive } from "../src/functions.ts";
import { keyName } from "../src/token-store.ts";
import { vaultCopies } from "../src/vault-copies.ts";
import { copyVaultKeyForLive } from "../src/vault-keys.ts";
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

/** Connect beside a vault with these items; `vault` can change while it runs. */
const world = (items: Item[]) => {
  const events: WideEvent[] = [];
  const logs: string[] = [];
  const vault = { asked: 0, offered: true };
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
      if (functionId !== listKeys.id && functionId !== releaseKey.id) {
        return proceed;
      }
      vault.asked += 1;
      if (!vault.offered) {
        return Effect.succeed({
          error: { code: "KEYS_NOT_OFFERED", message: "vault-words" },
        });
      }
      if (functionId === listKeys.id) {
        return Effect.succeed({
          keys: items.map(({ title, websites = [] }, index) => ({
            id: `i${index}`,
            title,
            websites,
          })),
        });
      }
      const { id } = Schema.decodeUnknownSync(
        Schema.Struct({ id: Schema.String })
      )(payload);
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
  const refused = [
    ["Schlüssel", "copy-title"],
    ["n".repeat(120), "copy-title"],
    ["Renamed", "not-found"],
    ["Nowhere", "not-found"],
    ["Empty", "empty"],
    ["Big", "copy-too-big"],
  ] as const;
  await Promise.all(
    refused.map(async ([name, phrase]) => {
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
  // With no copy left, the vault is not asked at all.
  vault.asked = 0;
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(vault.asked, 0);
});

test("a copy that is gone after its use is forgotten at the next look, and the vault is not asked for it", async () => {
  const { made, run, vault } = world([
    { title: "used", value: KEY },
    { title: "replaced", value: KEY },
  ]);
  assert.ok(Exit.isSuccess(await run(copy("used"))));
  assert.ok(Exit.isSuccess(await run(copy("replaced"))));
  // The worker it was for deleted each, and somebody keeps another secret under one name since.
  made.secrets.delete("copy.github.used");
  made.secrets.set("copy.github.replaced", "theirs");
  vault.asked = 0;
  assert.ok(Exit.isSuccess(await run(check)));
  const left = await run(vaultCopies.list);
  assert.ok(Exit.isSuccess(left));
  assert.deepEqual(left.value, []);
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(vault.asked, 0);
  assert.equal(made.secrets.get("copy.github.replaced"), "theirs");
});

test("every copy goes once the person turned the offer off, and none is made", async () => {
  const { made, run, vault } = world([{ title: "npm", value: KEY }]);
  assert.ok(Exit.isSuccess(await run(copy("npm"))));
  vault.offered = false;
  assert.ok(Exit.isSuccess(await run(check)));
  assert.equal(made.secrets.has("copy.github.npm"), false);
  assert.match(failureOf(await run(copy("npm"))), /vault-keys\.off/u);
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
