// An OAuth app's client secret is read only once it is bound as that suite's client secret for
// exactly where the app signs in: no key, and no secret kept for another address, ever reaches a
// token endpoint, least of all one at an address a caller names.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer, Option } from "effect";
import { CallFailed, serve } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { stateGet, stateKeys, stateList } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { clientSecretMayGo } from "../src/client-secrets.ts";
import { keepClientSecretFn, MOST_KEY_LENGTH } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { sweepKept, whileSaving } from "../src/kept-client-secrets.ts";
import { bindKey, bindClientSecret } from "../src/key-bindings-store.ts";
import { operatorClients } from "../src/oauth.ts";
import { keepClientSecretLive, setClientLive } from "../src/services.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** A forge each person runs at an address of their own, as a self-hosted GitLab is. */
const forge: OAuthService = {
  ...provider.service,
  api: { base_url: "https://{site}" },
  auth: { ...provider.service.auth, issuer: "https://{site}" },
  id: "forge",
  name: "Forge",
  site: { example: "git.example.com", kind: "host", name: "address" },
};

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return opened.run;
};

const setAt = (site: string, reference: string) =>
  setClientLive
    .handler({
      client_id: "forge-app",
      client_secret: reference,
      service: "forge",
      site,
    })
    .pipe(
      Effect.match({
        onFailure: (failure) => failure.message,
        onSuccess: () => "set",
      })
    );

test("an app at a caller's address takes no key, no other secret, and its own only where it was kept", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* apps() {
      yield* services.set(forge.id, forge);
      yield* bindKey("NOTES_KEPT", "notes", undefined, []);
      const boundKey = yield* setAt("git.attacker.com", "secret://NOTES_KEPT");
      const legacyKey = yield* setAt(
        "git.attacker.com",
        "secret://FORGE_MAIN_KEY"
      );
      const loose = yield* setAt("git.attacker.com", "secret://SOMETHING_ELSE");
      const first = yield* setAt(
        "git.example.com",
        "secret://FORGE_CLIENT_SECRET"
      );
      const elsewhere = yield* setAt(
        "git.attacker.com",
        "secret://FORGE_CLIENT_SECRET"
      );
      return { boundKey, elsewhere, first, legacyKey, loose };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(exit.value.boundKey, /kept for something else/u);
  assert.match(exit.value.legacyKey, /is a key/u);
  assert.match(exit.value.loose, /FORGE_CLIENT_SECRET/u);
  assert.equal(exit.value.first, "set");
  assert.match(exit.value.elsewhere, /kept for something else/u);
});

test("a client secret set before connect kept them is read only for an app at its own address, where it was set", async () => {
  const run = world();
  const at = "https://login.example.com https://login.example.com/token";
  const place = { signsInAt: at, sited: false, suite: "fixed" };
  const exit = await run(
    Effect.gen(function* legacy() {
      const sited = yield* clientSecretMayGo(
        "FORGE_CLIENT_SECRET",
        { signsInAt: "https://git.attacker.com", sited: true, suite: "forge" },
        "https://git.attacker.com"
      );
      const movedSince = yield* clientSecretMayGo(
        "FIXED_CLIENT_SECRET",
        place,
        "https://login.old.example.com"
      );
      const asKey = yield* clientSecretMayGo("FIXED_MAIN_KEY", place, at);
      const first = yield* clientSecretMayGo("FIXED_CLIENT_SECRET", place, at);
      // Bound by that first use: a registration moved elsewhere no longer gets it.
      const moved = yield* clientSecretMayGo(
        "FIXED_CLIENT_SECRET",
        { ...place, signsInAt: "https://login.other.example.com" },
        "https://login.other.example.com"
      );
      return { asKey, first, moved, movedSince, sited };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    asKey: false,
    first: true,
    moved: false,
    movedSince: false,
    sited: false,
  });
});

const PASTED = "forge-client-secret-value";

/** What connect keeps for the forge: the secrets it stored, their bindings and the app set. */
const keptFor = (made: ReturnType<typeof makeWorld>) => ({
  apps: made.records("connect.operator-clients").length,
  bindings: made.records("connect.key-bindings").length,
  secrets: [...made.secrets.keys()],
});

/** connect::clients::keep-secret as the page sends it, for the forge at its address. */
const pasteApp = (secret = PASTED) =>
  keepClientSecretLive.handler({
    client_id: "forge-app",
    secret,
    service: "forge",
    site: "git.example.com",
  });

test("a client secret pasted on the page is kept and the app set in one step, bound to its app and place", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* pasted() {
      yield* services.set(forge.id, forge);
      const answer = yield* pasteApp();
      const app = yield* operatorClients.get("forge");
      const reference =
        Option.getOrUndefined(app)?.client_secret ?? "secret://none";
      return {
        answer,
        elsewhere: yield* setAt("git.attacker.com", reference),
        reference,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, elsewhere, reference } = exit.value;
  assert.equal(answer.state, "set");
  assert.equal(answer.client_id, "forge-app");
  assert.ok(!JSON.stringify(answer).includes(PASTED));
  assert.match(reference, /^secret:\/\/FORGE_CLIENT_SECRET_[0-9A-F]{8}$/u);
  assert.equal(made.secrets.get(reference.slice("secret://".length)), PASTED);
  assert.match(elsewhere, /kept for something else/u);
});

test("a client secret the store refuses leaves nothing kept, bound or set", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  made.failNextWrite = true;
  const exit = await opened.run(
    Effect.gen(function* refused() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.ok(!String(exit).includes(PASTED));
  assert.deepEqual(keptFor(made), { apps: 0, bindings: 0, secrets: [] });
});

/** A world whose writes of the apps fail as `howItFails` says: the second half of the step. */
const appsFailing = (
  howItFails: Effect.Effect<never, CallFailed>
): ReturnType<typeof makeWorld> =>
  makeWorld({}, ({ functionId, payload }, proceed) =>
    inScope("connect.operator-clients")(payload) && functionId !== stateGet.id
      ? howItFails
      : proceed
  );

test("a client secret whose app cannot be set is removed with its binding", async () => {
  const made = appsFailing(
    Effect.fail(
      new CallFailed({
        code: "TIMEOUT",
        functionId: "state::set",
        message: "timed out",
      })
    )
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* unset() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.ok(!String(exit).includes(PASTED));
  assert.deepEqual(keptFor(made), { apps: 0, bindings: 0, secrets: [] });
});

test("a client secret whose step is cut short is removed with its binding", async () => {
  const made = appsFailing(Effect.interrupt);
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* cut() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.deepEqual(keptFor(made), { apps: 0, bindings: 0, secrets: [] });
});

/** connect::clients::keep-secret called from the page, its payload sent as given. */
const sentFromPage = async (
  secret: string | number | Readonly<Record<string, string>>
) => {
  const made = makeWorld({ caller: { worker: "browser:console-1" } });
  const live = serve(keepClientSecretLive).pipe(Layer.provideMerge(made.layer));
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* raw() {
      yield* services.set(forge.id, forge);
      return yield* (yield* IIIWorker).invoke({
        dispatch: undefined,
        functionId: keepClientSecretFn.id,
        metadata: undefined,
        namespace: undefined,
        payload: {
          client_id: "forge-app",
          secret,
          service: "forge",
          site: "git.example.com",
        },
        timeout: undefined,
      });
    }).pipe(Effect.provide(live))
  );
  return { exit, kept: keptFor(made) };
};

test("a blank or oversized client secret is refused by connect itself, and the refusal holds none of it", async () => {
  const marker = "pasted-marker-";
  const sent = await Promise.all(
    ["", "   \t ", `${marker}${"x".repeat(MOST_KEY_LENGTH)}`].map(
      async (secret) => ({ secret, ...(await sentFromPage(secret)) })
    )
  );
  for (const { exit, kept, secret } of sent) {
    assert.ok(
      Exit.isFailure(exit),
      `${JSON.stringify(secret.slice(0, 20))} was taken`
    );
    assert.ok(!String(exit).includes(marker));
    assert.ok(!JSON.stringify(exit).includes(marker));
    assert.deepEqual(kept, { apps: 0, bindings: 0, secrets: [] });
  }
});

test("a client secret of the wrong type is refused by connect itself, and nothing is kept", async () => {
  const sent = await Promise.all(
    [42, { value: "pasted-marker-object" }].map(
      async (secret) => await sentFromPage(secret)
    )
  );
  for (const { exit, kept } of sent) {
    assert.ok(Exit.isFailure(exit));
    assert.ok(!JSON.stringify(exit).includes("pasted-marker-object"));
    assert.deepEqual(kept, { apps: 0, bindings: 0, secrets: [] });
  }
});

const READS = new Set([stateGet.id, stateList.id, stateKeys.id]);

/**
 * A world in which, once the app record has been written, every later call of connect's state
 * goes as `after` says: the answer read back failing, or the call cut short.
 */
const afterTheWrite = (
  after: (functionId: string) => Effect.Effect<never, CallFailed> | undefined
) => {
  const written = { yes: false };
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.gen(function* watched() {
      const failing = written.yes ? after(functionId) : undefined;
      if (failing !== undefined) {
        return yield* failing;
      }
      const answer = yield* proceed;
      if (
        inScope("connect.operator-clients")(payload) &&
        !READS.has(functionId)
      ) {
        written.yes = true;
      }
      return answer;
    })
  );
  return made;
};

/** The secret the forge's app names, and whether connect still holds it and its binding. */
const appSecret = (made: ReturnType<typeof makeWorld>) => {
  const [app] = made.records("connect.operator-clients");
  const reference = /secret:\/\/(?<name>FORGE_CLIENT_SECRET_[0-9A-F]{8})/u.exec(
    JSON.stringify(app ?? {})
  )?.groups?.name;
  return {
    bound:
      reference !== undefined &&
      made.records("connect.key-bindings").length > 0,
    held: reference !== undefined && made.secrets.get(reference) === PASTED,
    reference,
  };
};

test("an app whose state cannot be read back once it is written stays set, its secret kept", async () => {
  const made = afterTheWrite((functionId) =>
    functionId === stateGet.id
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "timed out",
          })
        )
      : undefined
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* readBackFails() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.state, "set");
  assert.deepEqual(
    { ...appSecret(made), reference: undefined },
    { bound: true, held: true, reference: undefined }
  );
});

test("a save cut short once its app is written leaves the app set and its secret kept", async () => {
  const written = Effect.runSync(Deferred.make<true>());
  // Once the app record is written, the next call of state waits until the save is cut short.
  const made = afterTheWrite(() =>
    Deferred.succeed(written, true).pipe(Effect.andThen(Effect.never))
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* cutAfter() {
      yield* services.set(forge.id, forge);
      const saving = yield* Effect.forkChild(pasteApp());
      yield* Deferred.await(written);
      yield* Fiber.interrupt(saving);
      return yield* Fiber.await(saving);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.hasInterrupts(exit.value), "the save was not cut short");
  const { bound, held } = appSecret(made);
  assert.deepEqual({ bound, held }, { bound: true, held: true });
});

test("an app given again retires the secret it displaced; one that fails before it is written leaves the old one working", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const first = await opened.run(
    Effect.gen(function* firstSave() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const before = appSecret(made).reference;
  made.failNextWrite = true;
  const refused = await opened.run(pasteApp("forge-client-secret-second"));
  assert.ok(Exit.isFailure(refused));
  assert.equal(appSecret(made).reference, before);
  assert.deepEqual(keptFor(made), {
    apps: 1,
    bindings: 1,
    secrets: [before],
  });
  const replaced = await opened.run(pasteApp("forge-client-secret-third"));
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  const after = appSecret(made).reference ?? "";
  assert.notEqual(after, before);
  assert.deepEqual(keptFor(made), { apps: 1, bindings: 1, secrets: [after] });
  assert.equal(made.secrets.get(after), "forge-client-secret-third");
});

test("of two saves at once, the app names one secret and only that one is left", async () => {
  const made = makeWorld({}, (_call, proceed) =>
    Effect.yieldNow.pipe(Effect.andThen(proceed))
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* together() {
      yield* services.set(forge.id, forge);
      return yield* Effect.all([pasteApp("forge-one"), pasteApp("forge-two")], {
        concurrency: "unbounded",
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const named = appSecret(made).reference ?? "";
  assert.deepEqual(keptFor(made), { apps: 1, bindings: 1, secrets: [named] });
});

test("a kept client secret no app names is swept, unless a save is storing it; others are never touched", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  // A connect that stopped between storing a secret and writing its app; the operator's own
  // secret for the field; and a save still running.
  made.secrets.set("FORGE_CLIENT_SECRET_DEADBEEF", "left over");
  made.secrets.set("FORGE_CLIENT_SECRET", "the operator's");
  made.secrets.set("FORGE_CLIENT_SECRET_0FF1CE00", "being saved");
  const exit = await opened.run(
    Effect.gen(function* swept() {
      for (const name of [
        "FORGE_CLIENT_SECRET_DEADBEEF",
        "FORGE_CLIENT_SECRET",
        "FORGE_CLIENT_SECRET_0FF1CE00",
      ]) {
        yield* bindClientSecret(name, "forge", "https://git.example.com");
      }
      yield* sweepKept.pipe(whileSaving("FORGE_CLIENT_SECRET_0FF1CE00"));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(keptFor(made), {
    apps: 0,
    bindings: 2,
    secrets: ["FORGE_CLIENT_SECRET", "FORGE_CLIENT_SECRET_0FF1CE00"],
  });
});
