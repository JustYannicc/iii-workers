// An app's second client, marked for agents at the provider: it belongs to the app, signs in nobody
// but for agents, shares its id and secret with no other client, and is not there at all until
// whoever runs the engine switches it on.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer } from "effect";
import { call } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { keyOf, services, signsInAt } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  addClientLive,
  removeClientLive,
  setClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { clientSecrets, clientsOf } from "../src/oauth-clients.ts";
import { operatorFromEnv } from "../src/operator.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const mail: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "mail",
  name: "Mail",
  suite: { id: "google", name: "Google" },
};
type World = ReturnType<typeof makeWorld>;

const FOR_AGENTS = "google-agents";
const SECRET = "agents-secret-value";

/** Runs with the switch on unless told otherwise. */
const inWorld = async <A, E>(
  body: Effect.Effect<A, E, Layer.Success<World["layer"]>>,
  on = true
) => {
  const world = makeWorld({ agent_sign_in: on });
  const opened = open(world);
  onTestFinished(opened.close);
  const exit = await opened.run(
    services.set(mail.id, mail).pipe(Effect.andThen(body))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const add = (name: string, clientId: string) =>
  addClientLive.handler({
    client_id: clientId,
    name,
    secret: { pasted: `${clientId}-secret` },
    suite: "google",
  });
const giveAgents = (ref: string, clientId: string, secret?: string) =>
  updateClientLive.handler({
    agents:
      secret === undefined
        ? { client_id: clientId }
        : { client_id: clientId, secret: { pasted: secret } },
    client_ref: ref,
    suite: "google",
  });
const takeAgents = (ref: string) =>
  updateClientLive.handler({
    agents: "remove",
    client_ref: ref,
    suite: "google",
  });
/** Why a change was refused, in connect's words. */
const whyNot = <A, E extends { readonly message: string }, R>(
  change: Effect.Effect<A, E, R>
) =>
  change.pipe(
    Effect.flip,
    Effect.map(({ message }) => message)
  );

test("an app's client for agents is what a sign-in for agents uses, and nothing else does", async () => {
  const value = await inWorld(
    Effect.gen(function* given() {
      const work = yield* add("Work", "work-app");
      yield* add("Other", "other-app");
      const changed = yield* giveAgents(work.client_ref, "work-agents", SECRET);
      const listed = yield* listClientsLive.handler({});
      return {
        changed,
        forAgents: yield* clientsOf(FOR_AGENTS),
        listed,
        own: yield* clientsOf("google"),
        secrets: yield* clientSecrets,
      };
    })
  );
  const { how = "" } = value.changed.agents ?? {};
  assert.match(how, /Use this client for an AI-powered agent/u);
  assert.deepEqual(value.changed.agents, {
    client_id: "work-agents",
    how,
    secret_set: true,
  });
  // One row for each app: the client for agents has none, and an app without one says so.
  assert.deepEqual(
    value.listed.clients.map((row) => [row.name, row.client_id, row.agents]),
    [
      ["Work", "work-app", { client_id: "work-agents", how, secret_set: true }],
      ["Other", "other-app", { how, secret_set: false }],
    ]
  );
  const [forAgents, ...more] = value.forAgents.clients;
  assert.deepEqual(more, []);
  assert.equal(forAgents?.client_id, "work-agents");
  assert.equal(forAgents?.client_ref, value.changed.client_ref);
  assert.deepEqual(
    value.own.clients.map((client) => client.client_id),
    ["work-app", "other-app"]
  );
  // Its secret is one of the app's, kept like the others and answered to nobody.
  const secret = forAgents?.client_secret ?? "";
  assert.match(secret, /^secret:\/\/GOOGLE_CLIENT_SECRET_/u);
  assert.notEqual(secret, value.own.clients[0]?.client_secret);
  assert.ok(value.secrets.includes(secret));
  const said = JSON.stringify([value.changed, value.listed]);
  assert.ok(!said.includes(SECRET) && !said.includes(secret), said);
  assert.ok(!JSON.stringify(value.own).includes(SECRET));
});

test("an app without a secret of its own for agents never lends them its own", async () => {
  const value = await inWorld(
    Effect.gen(function* bare() {
      const { client_ref: ref } = yield* add("Work", "work-app");
      yield* giveAgents(ref, "work-agents");
      return yield* clientsOf(FOR_AGENTS);
    })
  );
  assert.equal(value.clients[0]?.client_id, "work-agents");
  assert.equal(value.clients[0]?.client_secret, undefined);
});

test("no client id serves both a person's sign-in and one for agents, whichever comes first", async () => {
  const value = await inWorld(
    Effect.gen(function* twice() {
      const { client_ref: work } = yield* add("Work", "work-app");
      const { client_ref: other } = yield* add("Other", "other-app");
      yield* giveAgents(work, "work-agents", SECRET);
      const before = yield* clientsOf("google");
      const refused = [
        yield* whyNot(giveAgents(work, "work-app")),
        yield* whyNot(giveAgents(other, "work-app")),
        yield* whyNot(giveAgents(other, "work-agents")),
        yield* whyNot(add("Third", "work-agents")),
        yield* whyNot(
          setClientLive.handler({ client_id: "work-agents", service: "google" })
        ),
        yield* whyNot(
          updateClientLive.handler({
            client_id: "work-agents",
            client_ref: other,
            suite: "google",
          })
        ),
        // Both given in one change, and the same.
        yield* whyNot(
          updateClientLive.handler({
            agents: { client_id: "new-app" },
            client_id: "new-app",
            client_ref: other,
            suite: "google",
          })
        ),
      ];
      return { after: yield* clientsOf("google"), before, refused };
    })
  );
  for (const why of value.refused) {
    assert.match(why, /already has an OAuth client with that client id/u);
  }
  assert.deepEqual(value.after, value.before);
});

test("renaming an app, making it the default or changing its secret keeps its client for agents", async () => {
  const value = await inWorld(
    Effect.gen(function* kept() {
      yield* add("First", "first-app");
      const { client_ref: ref } = yield* add("Work", "work-app");
      yield* giveAgents(ref, "work-agents", SECRET);
      const given = yield* clientsOf(FOR_AGENTS);
      const change = { client_ref: ref, suite: "google" };
      yield* updateClientLive.handler({ ...change, name: "Office" });
      yield* updateClientLive.handler({ ...change, make_default: true });
      yield* updateClientLive.handler({
        ...change,
        secret: { pasted: "another-secret" },
      });
      yield* setClientLive.handler({
        client_id: "work-app",
        service: "google",
      });
      // The same id once more without a secret keeps the one it has.
      yield* giveAgents(ref, "work-agents");
      return { after: yield* clientsOf(FOR_AGENTS), given };
    })
  );
  const pair = ({ clients }: typeof value.given) =>
    clients.map((client) => [client.client_id, client.client_secret]);
  assert.deepEqual(pair(value.after), pair(value.given));
  assert.equal(value.after.clients[0]?.name, "Office");
});

test("a client for agents can be taken off its app again, and nothing else goes with it", async () => {
  const value = await inWorld(
    Effect.gen(function* taken() {
      const { client_ref: work } = yield* add("Work", "work-app");
      const { client_ref: other } = yield* add("Other", "other-app");
      const before = yield* clientsOf("google");
      yield* giveAgents(work, "work-agents", SECRET);
      const [given] = (yield* clientsOf(FOR_AGENTS)).clients;
      // Whatever else the same change gives goes in with it.
      const removed = yield* updateClientLive.handler({
        agents: "remove",
        client_ref: work,
        name: "Office",
        secret: { pasted: "newer-secret" },
        suite: "google",
      });
      const after = yield* clientsOf("google");
      const forAgents = yield* clientsOf(FOR_AGENTS);
      const secrets = yield* clientSecrets;
      // Nothing is left of it: its id is free for another app, and none given later has its secret.
      const again = yield* takeAgents(work);
      const elsewhere = yield* giveAgents(other, "work-agents");
      const anew = yield* giveAgents(work, "newer-agents");
      return {
        after,
        again,
        anew,
        before,
        elsewhere,
        forAgents,
        given,
        removed,
        secrets,
      };
    })
  );
  const { how = "" } = value.removed.agents ?? {};
  assert.deepEqual(value.removed.agents, { how, secret_set: false });
  assert.deepEqual(value.again.agents, { how, secret_set: false });
  assert.deepEqual(value.forAgents.clients, []);
  const secret = value.given?.client_secret ?? "";
  assert.match(secret, /^secret:/u);
  assert.ok(!value.secrets.includes(secret));
  assert.ok(!JSON.stringify(value.after).includes("agents"));
  const kept = ({ clients }: typeof value.after) =>
    clients.map(
      ({ client_secret: _secret, updated_at: _at, ...client }) => client
    );
  const [was, ...others] = kept(value.before);
  assert.deepEqual(kept(value.after), [{ ...was, name: "Office" }, ...others]);
  const own = value.after.clients[0]?.client_secret ?? "";
  assert.match(own, /^secret:/u);
  assert.ok(own !== secret && own !== value.before.clients[0]?.client_secret);
  assert.equal(value.elsewhere.agents?.client_id, "work-agents");
  assert.deepEqual(value.anew.agents, {
    client_id: "newer-agents",
    how,
    secret_set: false,
  });
});

test("a client for agents keeps its id while an account uses it, and the app stays", async () => {
  const value = await inWorld(
    Effect.gen(function* used() {
      const { client_ref: ref } = yield* add("Work", "work-app");
      yield* giveAgents(ref, "work-agents", SECRET);
      yield* call(stateSet, {
        key: keyOf(FOR_AGENTS, "main"),
        scope: "connect.accounts",
        value: {
          account: "main",
          account_id: "00000000-0000-4000-8000-000000000001",
          client_id: "work-agents",
          client_ref: ref,
          connected_at: "2026-12-01T00:00:00.000Z",
          identity: { id: "1", name: "ada@example.com" },
          scopes: [],
          service: FOR_AGENTS,
          signed_in_at: signsInAt(mail.auth),
          status: "connected",
        },
      });
      const refused = [
        yield* whyNot(giveAgents(ref, "newer-agents")),
        yield* whyNot(takeAgents(ref)),
        yield* whyNot(
          removeClientLive.handler({ client_ref: ref, suite: "google" })
        ),
      ];
      // A new secret for the same id is a rotation, as for any client.
      const rotated = yield* giveAgents(ref, "work-agents", "rotated-secret");
      return { refused, rotated };
    })
  );
  assert.match(value.refused[0] ?? "", /its client id cannot change/u);
  assert.match(value.refused[1] ?? "", /agents use an account .* removed/u);
  assert.match(value.refused[2] ?? "", /cannot be removed/u);
  assert.equal(value.rotated.agents?.client_id, "work-agents");
  assert.deepEqual(value.rotated.accounts_bound, ["main"]);
});

test("without the switch no app has a client for agents, and none can be given", async () => {
  assert.equal(operatorFromEnv({}).agentSignIn, false);
  assert.equal(
    operatorFromEnv({ CONNECT_AGENT_SIGN_IN: "1" }).agentSignIn,
    true
  );
  const value = await inWorld(
    Effect.gen(function* off() {
      const added = yield* add("Work", "work-app");
      const why = [
        yield* whyNot(giveAgents(added.client_ref, "work-agents")),
        yield* whyNot(takeAgents(added.client_ref)),
      ];
      const listed = yield* listClientsLive.handler({});
      return { added, forAgents: yield* clientsOf(FOR_AGENTS), listed, why };
    }),
    false
  );
  for (const why of value.why) {
    assert.match(why, /takes no client for agents here/u);
  }
  assert.ok(!("agents" in value.added));
  assert.ok(value.listed.clients.every((row) => !("agents" in row)));
  assert.deepEqual(value.forAgents.clients, []);
});

test("only a suite whose tools want one takes a client for agents", async () => {
  const value = await inWorld(
    Effect.gen(function* others() {
      yield* services.set("desk", {
        ...mail,
        id: "desk",
        name: "Desk",
        suite: { id: "office", name: "Office" },
      });
      const added = yield* addClientLive.handler({
        client_id: "desk-app",
        name: "Desk",
        suite: "office",
      });
      const why = yield* whyNot(
        updateClientLive.handler({
          agents: { client_id: "desk-agents" },
          client_ref: added.client_ref,
          suite: "office",
        })
      );
      return { added, why };
    })
  );
  assert.ok(!("agents" in value.added));
  assert.match(value.why, /takes no client for agents here/u);
});
