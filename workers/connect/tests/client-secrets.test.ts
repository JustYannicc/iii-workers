// An OAuth app's client secret is read only once it is bound as that suite's client secret for
// exactly where the app signs in: no key, and no secret kept for another address, ever reaches a
// token endpoint, least of all one at an address a caller names.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import { call, CallFailed, serve } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import {
  stateGet,
  stateKeys,
  stateList,
  stateSet,
  stateSwap,
} from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { clientSecretMayGo } from "../src/client-secrets.ts";
import { keepClientSecretFn, MOST_KEY_LENGTH } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { bindKey, bindClientSecret } from "../src/key-bindings-store.ts";
import {
  addClientLive,
  updateClientLive,
  removeClientLive,
  keepClientSecretLive,
  setClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { clientsOf, operatorClients } from "../src/oauth-clients.ts";
import { operatorFor } from "../src/oauth.ts";
import { atSite } from "../src/sites.ts";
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

const addAt = (site: string, name: string, id: string) =>
  addClientLive.handler({ client_id: id, name, site, suite: "forge" });

test("each site has its own default, even with several clients and the same client IDs", async () => {
  const run = world();
  const exit = await run(
    Effect.gen(function* sites() {
      yield* services.set(forge.id, forge);
      const east = "east.example.com";
      const west = "west.example.com";
      const first = yield* addAt(east, "East", "shared-id");
      const second = yield* addAt(west, "West", "shared-id");
      const other = yield* addAt(east, "Other", "other-id");
      const last = yield* addAt(west, "Last", "other-id");
      const changed = yield* updateClientLive.handler({
        client_ref: other.client_ref,
        make_default: true,
        suite: "forge",
      });
      const selected = yield* operatorFor(atSite(forge, east));
      const unchanged = yield* operatorFor(atSite(forge, west));
      const wrongSite = yield* operatorFor(atSite(forge, west), {
        ref: other.client_ref,
      });
      yield* removeClientLive.handler({
        client_ref: other.client_ref,
        suite: "forge",
      });
      const promoted = yield* operatorFor(atSite(forge, east));
      return {
        first,
        second,
        other,
        last,
        changed,
        selected,
        unchanged,
        wrongSite,
        promoted,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const v = exit.value;
  assert.deepEqual(
    [v.first.default, v.second.default, v.other.default, v.last.default],
    [true, true, false, false]
  );
  assert.equal(v.changed.default, true);
  assert.equal(v.changed.site, "east.example.com");
  assert.equal(v.second.site, "west.example.com");
  assert.equal(
    Option.getOrUndefined(v.selected)?.client_ref,
    v.other.client_ref
  );
  assert.equal(
    Option.getOrUndefined(v.unchanged)?.client_ref,
    v.second.client_ref
  );
  assert.ok(Option.isNone(v.wrongSite));
  assert.equal(
    Option.getOrUndefined(v.promoted)?.client_ref,
    v.first.client_ref
  );
});

test("a legacy app shows only its site label while its whole sign-in address still matches", async () => {
  const run = world();
  const issuer = "https://{site}.example.com";
  const service: OAuthService = {
    ...forge,
    api: { base_url: issuer },
    auth: { ...forge.auth, issuer, token_endpoint: `${issuer}/token` },
    site: { example: "east", kind: "label", name: "subdomain" },
  };
  const exit = await run(
    Effect.gen(function* legacySite() {
      yield* services.set(service.id, service);
      yield* operatorClients.set(service.id, {
        client_id: "old-app",
        signs_in_at: "https://east.example.com https://east.example.com/token",
      });
      const before = yield* listClientsLive.handler({});
      yield* services.set(service.id, {
        ...service,
        auth: { ...service.auth, token_endpoint: `${issuer}/other` },
      });
      const after = yield* listClientsLive.handler({});
      return { before, after };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [before] = exit.value.before.clients;
  assert.equal(before?.site, "east");
  assert.ok(!JSON.stringify(before).includes("east.example.com"));
  const after = exit.value.after.clients.find(
    (row) => row.client_id === "old-app"
  );
  assert.ok(after);
  assert.equal(after.default, false);
  assert.ok(!("site" in after));
});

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
  assert.match(exit.value.loose, /under the suite's own name/u);
  assert.equal(exit.value.loose.includes("SOMETHING_ELSE"), false);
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
  apps: made.records("connect.oauth-clients").length,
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
      const [app] = (yield* clientsOf("forge")).clients;
      const reference = app?.client_secret ?? "secret://none";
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
  assert.equal(answer.registered_redirect_uri, answer.redirect_uri);
  assert.ok(!JSON.stringify(answer).includes(PASTED));
  assert.match(reference, /^secret:\/\/FORGE_CLIENT_SECRET_[0-9A-F]{32}$/u);
  assert.equal(made.secrets.get(reference.slice("secret://".length)), PASTED);
  assert.match(elsewhere, /kept for something else/u);
});

test("a client secret the store keeps refusing leaves nothing kept or set, only inert bindings", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  made.storeDown = true;
  const exit = await opened.run(
    Effect.gen(function* refused() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isFailure(exit));
  assert.ok(!String(exit).includes(PASTED));
  // Each try bound its name before the store refused it: three bindings no app names.
  assert.deepEqual(keptFor(made), { apps: 0, bindings: 3, secrets: [] });
});

test("a name someone else already holds in the store is left as it is, its binding inert, and the secret goes under a fresh one", async () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  // The first name the save draws is already taken in the store, by an item it did not make.
  const taken: string[] = [];
  made.beforeWrite = (name) => {
    made.beforeWrite = undefined;
    taken.push(name);
    made.secrets.set(name, "someone else's");
  };
  const exit = await opened.run(
    Effect.gen(function* collided() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [first] = taken;
  assert.ok(first !== undefined);
  assert.equal(made.secrets.get(first), "someone else's");
  const { held, reference } = appSecret(made);
  assert.ok(held && reference !== first, String(reference));
  // The name was bound before the store said it was taken: that binding stays, inert, since no
  // app names it, and the fresh name has its own.
  assert.equal(made.records("connect.key-bindings").length, 2);
});

/** A world whose writes of the apps fail as `howItFails` says: the second half of the step. */
const appsFailing = (
  howItFails: Effect.Effect<never, CallFailed>
): ReturnType<typeof makeWorld> =>
  makeWorld({}, ({ functionId, payload }, proceed) =>
    inScope("connect.oauth-clients")(payload) && functionId !== stateGet.id
      ? howItFails
      : proceed
  );

test("a client secret whose app record was sent but not acknowledged stays, since the record may land late", async () => {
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
  const { apps, bindings, secrets } = keptFor(made);
  assert.deepEqual(
    { apps, bindings, held: secrets.length },
    {
      apps: 0,
      bindings: 1,
      held: 1,
    }
  );
});

test("a client secret whose step is cut short while its record is sent stays too", async () => {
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
  const { apps, bindings, secrets } = keptFor(made);
  assert.deepEqual(
    { apps, bindings, held: secrets.length },
    {
      apps: 0,
      bindings: 1,
      held: 1,
    }
  );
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
      if (inScope("connect.oauth-clients")(payload) && !READS.has(functionId)) {
        written.yes = true;
      }
      return answer;
    })
  );
  return made;
};

/** The secret the forge's app names, and whether connect still holds it and its binding. */
const appSecretOf = (made: ReturnType<typeof makeWorld>, value: string) => {
  const [app] = made.records("connect.oauth-clients");
  const reference =
    /secret:\/\/(?<name>FORGE_CLIENT_SECRET_[0-9A-F]{32})/u.exec(
      JSON.stringify(app ?? {})
    )?.groups?.name;
  return {
    bound:
      reference !== undefined &&
      made.records("connect.key-bindings").length > 0,
    held: reference !== undefined && made.secrets.get(reference) === value,
    reference,
  };
};

const appSecret = (made: ReturnType<typeof makeWorld>) =>
  appSecretOf(made, PASTED);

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
  assert.equal(exit.value.registered_redirect_uri, exit.value.redirect_uri);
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

test("an app given again leaves the secret it displaced in the store; one that fails before it is written leaves the old one working", async () => {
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
  const before = appSecret(made).reference ?? "";
  made.storeDown = true;
  const refused = await opened.run(pasteApp("forge-client-secret-second"));
  made.storeDown = false;
  assert.ok(Exit.isFailure(refused));
  assert.equal(appSecret(made).reference, before);
  // The refused save's three tries left bindings no app names, and no value.
  assert.deepEqual(keptFor(made), {
    apps: 1,
    bindings: 4,
    secrets: [before],
  });
  const replaced = await opened.run(pasteApp("forge-client-secret-third"));
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  const after = appSecret(made).reference ?? "";
  assert.notEqual(after, before);
  // The displaced secret stays, unreferenced, until it is removed in the store.
  assert.deepEqual(keptFor(made), {
    apps: 1,
    bindings: 5,
    secrets: [before, after],
  });
  assert.equal(made.secrets.get(after), "forge-client-secret-third");
  assert.equal(made.secrets.get(before), PASTED);
});

/**
 * A world whose first call of `functionId` on the apps' scope waits, once it is answered, until
 * the test lets it go: so another save can run whole in between.
 */
const heldAfter = (functionId: string) => {
  const reached = Effect.runSync(Deferred.make<true>());
  const released = Effect.runSync(Deferred.make<true>());
  const armed = { on: true };
  const made = makeWorld({}, (asked, proceed) =>
    Effect.gen(function* held() {
      const answer = yield* proceed;
      if (
        armed.on &&
        asked.functionId === functionId &&
        inScope("connect.oauth-clients")(asked.payload)
      ) {
        armed.on = false;
        yield* Deferred.succeed(reached, true);
        yield* Deferred.await(released);
      }
      return answer;
    })
  );
  return { made, reached, released };
};

/** Save A, held where `functionId` first answers; save B whole in between; then A goes on. */
const twoSaves = async (functionId: string) => {
  const { made, reached, released } = heldAfter(functionId);
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* interleaved() {
      yield* services.set(forge.id, forge);
      const first = yield* Effect.forkChild(pasteApp("forge-first"));
      yield* Deferred.await(reached);
      const second = yield* pasteApp("forge-second");
      yield* Deferred.succeed(released, true);
      return { first: yield* Fiber.join(first), second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return made;
};

/** After two saves: one app, the winner's secret in the store, and the other's still there. */
const oneAppBothKept = (
  made: ReturnType<typeof makeWorld>,
  winner: string,
  other: string
) => {
  const { held, reference } = appSecretOf(made, winner);
  assert.ok(reference !== undefined && held, JSON.stringify(keptFor(made)));
  assert.equal(made.records("connect.oauth-clients").length, 1);
  assert.deepEqual(
    [...made.secrets.values()].toSorted(),
    [other, winner].toSorted()
  );
  assert.equal(made.records("connect.key-bindings").length, 2);
};

test("a save that read the app before another save was written wins, and the other's secret stays", async () => {
  // A reads the app, B saves whole, then A writes: A's app wins.
  oneAppBothKept(await twoSaves(stateGet.id), "forge-first", "forge-second");
});

test("a save whose app another save overwrote loses, and its own secret stays", async () => {
  // A writes, B saves whole, then A goes on: B's app wins.
  oneAppBothKept(await twoSaves(stateSwap.id), "forge-second", "forge-first");
});

test("an app record that does not decode, or reads back empty, never lets a secret go", async () => {
  // A record connect cannot read names a secret it kept; and later every read of the apps
  // comes back empty though the records are there.
  const empty = { on: false };
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    empty.on &&
    functionId === stateGet.id &&
    inScope("connect.operator-clients")(payload)
      ? Effect.succeed(null)
      : proceed
  );
  const opened = open(made);
  onTestFinished(opened.close);
  made.secrets.set("FORGE_CLIENT_SECRET_DEADBEEF", "kept before");
  const exit = await opened.run(
    Effect.gen(function* unreadable() {
      yield* services.set(forge.id, forge);
      yield* bindClientSecret(
        "FORGE_CLIENT_SECRET_DEADBEEF",
        "forge",
        "https://git.example.com"
      );
      yield* call(stateSet, {
        key: "forge",
        scope: "connect.operator-clients",
        value: {
          client_id: 42,
          client_secret: "secret://FORGE_CLIENT_SECRET_DEADBEEF",
        },
      });
      yield* pasteApp("forge-over-unreadable");
      empty.on = true;
      yield* pasteApp("forge-over-empty");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // Nothing was proven unused, so every secret is still there.
  assert.deepEqual(
    [...made.secrets.values()].toSorted(),
    ["forge-over-empty", "forge-over-unreadable", "kept before"].toSorted()
  );
  assert.equal(made.records("connect.key-bindings").length, 3);
});

test("a name already bound is left as it is, and nothing is written under it", async () => {
  // The state worker answers the first drawn name's create-only binding as taken.
  const taken: string[] = [];
  const made = makeWorld({}, ({ functionId, payload }, proceed) => {
    const key = Schema.decodeUnknownOption(
      Schema.Struct({ key: Schema.String })
    )(payload);
    if (
      taken.length === 0 &&
      functionId === stateSwap.id &&
      inScope("connect.key-bindings")(payload) &&
      Option.isSome(key)
    ) {
      taken.push(key.value.key);
      return Effect.succeed({ swapped: false });
    }
    return proceed;
  });
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* bound() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [first] = taken;
  assert.ok(first !== undefined);
  assert.equal(
    made.secrets.has(first),
    false,
    "a value went under a bound name"
  );
  const { held, reference } = appSecret(made);
  assert.ok(held && reference !== first, String(reference));
});

test("a binding store that fails is the fixed refusal, never its own words, and nothing is stored", async () => {
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    functionId === stateSwap.id && inScope("connect.key-bindings")(payload)
      ? Effect.fail(
          new CallFailed({
            code: "invocation_failed",
            functionId,
            message: "storage backend unavailable",
          })
        )
      : proceed
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* down() {
      yield* services.set(forge.id, forge);
      return yield* pasteApp();
    })
  );
  assert.ok(Exit.isFailure(exit));
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail", String(exit.cause));
  assert.ok(reason.error._tag === "ServiceRejected");
  assert.equal(
    reason.error.reason,
    "The client secret could not be kept. Try again in a moment."
  );
  assert.equal(JSON.stringify(exit).includes("storage backend"), false);
  assert.equal(String(exit).includes("storage backend"), false);
  assert.deepEqual(keptFor(made), { apps: 0, bindings: 0, secrets: [] });
});
