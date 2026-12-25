// A service belongs to the first worker that registered it, and is offered only while a worker
// serves it. The console also lists descriptions a person can remove.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { test } from "vitest";

import { confirmationOf, issuerOf, services } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive, signInLive } from "../src/functions.ts";
import { startPageLive } from "../src/routes.ts";
import {
  claim,
  namedFor,
  parsePinnedOwners,
  PinnedOwners,
  pinsProblem,
  removeServiceLive,
} from "../src/service-owners.ts";
import {
  listServicesLive,
  registerServiceLive,
  whyNot,
} from "../src/services.ts";
import { serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { connect, inScope, makeWorld, open, POSTED } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const chat: OAuthService = { ...provider.service, id: "chat", name: "Chat" };
const notes: OAuthService = { ...provider.service, id: "notes", name: "Notes" };

test("a service's name and its suite's are plain words connect can say, at most 48 long, or it is not registered", () => {
  for (const name of [
    "Evil<script>",
    "a".repeat(49),
    "",
    "approval: 739201",
    "Zoë",
    "Line\nbreak",
  ]) {
    assert.match(
      whyNot({ ...chat, name })?.text ?? "",
      /^name is 1 to 48 letters, digits, spaces and \.&'\+\(\)-/u,
      name
    );
    assert.match(
      whyNot({ ...chat, suite: { id: "chat-suite", name } })?.text ?? "",
      /^suite\.name is 1 to 48 letters/u,
      name
    );
  }
  for (const name of ["Chat", "a".repeat(48), "AT&T (Business) + Co. 'x'-y"]) {
    assert.equal(whyNot({ ...chat, name }), undefined, name);
  }
});

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** The engine's workers, as engine::workers::list answers. */
const running = (...names: readonly string[]) =>
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          ...names.map((name) => ({ name, status: "connected" })),
          { name: "gone", status: "disconnected" },
          { name: "configuration", status: "available" },
          { name: null, status: "connected" },
        ],
      })
    )
  );

const ids = (list: { services: readonly { id: string }[] }) =>
  list.services.map((service) => service.id);

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail");
  return found.error;
};

test("a refused registration never repeats the name it proposed, only the name registered under the id", async () => {
  const { close, run } = open(makeWorld());
  const PROPOSED = "approval code 739201";
  const exit = await run(
    Effect.gen(function* proposed() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      // Another worker proposing a name of its own for an id that is taken.
      const taken = yield* Effect.exit(
        registerServiceLive
          .handler({ ...chat, name: PROPOSED })
          .pipe(
            asWorker("someone-else"),
            Effect.provide(running("chat-worker"))
          )
      );
      // A name proposed for an id nothing is registered under, refused for its caller.
      const unnamed = yield* Effect.exit(
        registerServiceLive
          .handler({ ...notes, id: "fresh", name: PROPOSED })
          .pipe(asWorker(""))
      );
      return { taken, unnamed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const taken = failure(exit.value.taken);
  assert.match(taken.message, /Chat belongs to another worker/u);
  for (const refused of [taken, failure(exit.value.unnamed)]) {
    assert.equal(refused.message.includes(PROPOSED), false, refused.message);
    assert.equal(
      JSON.stringify(refused).includes(PROPOSED),
      false,
      JSON.stringify(refused)
    );
  }
});

test("a service id belongs to the first worker that registered it, for good", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* owned() {
      const first = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat-worker"));
      const again = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat-worker"));
      // Another worker re-registering it, into another suite, to choose where its token goes:
      // refused while the owner runs, and once it has stopped.
      const taken = yield* Effect.exit(
        registerServiceLive
          .handler({ ...chat, suite: { id: "elsewhere", name: "Elsewhere" } })
          .pipe(
            asWorker("someone-else"),
            Effect.provide(running("chat-worker"))
          )
      );
      const stopped = yield* Effect.exit(
        registerServiceLive
          .handler(chat)
          .pipe(asWorker("someone-else"), Effect.provide(running()))
      );
      // A call from no worker may not change it either.
      const nobody = yield* Effect.exit(registerServiceLive.handler(chat));
      // Removing it forgets the description, not the owner.
      const removed = yield* removeServiceLive.handler({ service: "chat" });
      const afterRemove = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("someone-else"))
      );
      const ownerBack = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat-worker"));
      const unknown = yield* Effect.exit(
        removeServiceLive.handler({ service: "nothing" })
      );
      return {
        afterRemove,
        again,
        first,
        nobody,
        ownerBack,
        removed,
        stopped,
        taken,
        unknown,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { value } = exit;
  assert.equal(value.first.service, "chat");
  assert.equal(value.again.service, "chat");
  for (const refused of [value.taken, value.stopped, value.nobody]) {
    assert.match(
      failure(refused).message,
      /Chat belongs to another worker\. Whoever runs the engine names its owner/u
    );
  }
  // Once removed, nothing is registered under the id, so the refusal names no service.
  assert.match(
    failure(value.afterRemove).message,
    /a service belongs to another worker\. Whoever runs the engine names its owner/u
  );
  assert.equal(value.removed.service, "chat");
  assert.equal(value.ownerBack.service, "chat");
  assert.equal(failure(value.unknown)._tag, "UnknownService");
});

test("only the owner whoever runs the engine names may move an id", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* pinned() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      const pin = { chat: "chat-renamed" };
      const moved = yield* registerServiceLive
        .handler(chat)
        .pipe(
          asWorker("chat-renamed"),
          Effect.provideService(PinnedOwners, pin)
        );
      const old = yield* Effect.exit(
        registerServiceLive
          .handler(chat)
          .pipe(
            asWorker("chat-worker"),
            Effect.provideService(PinnedOwners, pin)
          )
      );
      // Listed while the pinned owner runs, not the first registrant.
      const listed = yield* listServicesLive
        .handler({})
        .pipe(
          Effect.provide(running("chat-renamed")),
          Effect.provideService(PinnedOwners, pin)
        );
      return { listed, moved, old };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.moved.service, "chat");
  assert.match(failure(exit.value.old).message, /belongs to another worker/u);
  assert.deepEqual(ids(exit.value.listed), ["chat"]);
  assert.deepEqual(parsePinnedOwners('{"chat":"x","bad":3,"":""}'), {
    chat: "x",
  });
  assert.deepEqual(parsePinnedOwners("not json"), {});
  assert.deepEqual(parsePinnedOwners(undefined), {});
});

test("a stopped worker leaves only a description on the list", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* listed() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      yield* registerServiceLive.handler(notes).pipe(asWorker("gone"));
      const both = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat-worker", "gone")));
      const one = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat-worker")));
      // The engine cannot say which workers run: nothing is hidden.
      const unsure = yield* listServicesLive.handler({});
      yield* removeServiceLive
        .handler({ service: "notes" })
        .pipe(asWorker("browser:tab-1"));
      const after = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat-worker")));
      return { after, both, one, unsure };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(ids(exit.value.both), ["chat", "notes"]);
  assert.deepEqual(ids(exit.value.one), ["chat"]);
  assert.ok(!("unserved" in exit.value.both));
  assert.ok(!("unserved" in exit.value.unsure));
  assert.ok(!("unserved" in exit.value.after));
  const [served] = exit.value.one.services;
  assert.ok(served && !("unserved" in served));
  assert.deepEqual(exit.value.after.services, [served]);
  assert.deepEqual(exit.value.one.unserved, [
    {
      id: "notes",
      name: "Notes",
      suite: "notes",
      suite_name: "Notes",
    },
  ]);
  assert.deepEqual(ids(exit.value.unsure), ["chat", "notes"]);
  assert.equal(exit.value.one.services[0]?.suite_name, "Chat");
});

test("a service registered before owners were kept shows while its worker runs or it has accounts", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* older() {
      yield* services.set(notes.id, notes);
      yield* services.set(chat.id, chat);
      const before = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("other")));
      // A worker named for the service runs: it is offered, accounts or not.
      const named = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat")));
      yield* connect(provider, "main", notes);
      const after = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("other")));
      return { after, before, named };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(ids(exit.value.before), []);
  assert.deepEqual(ids(exit.value.named), ["chat"]);
  assert.deepEqual(ids(exit.value.after), ["notes"]);
});

/** What the page's form carries back when the person confirms these new addresses. */
const confirming = (...to: readonly string[]) =>
  confirmationOf(to.map((address) => ({ from: "", name: "", to: address })));

/** A description that now sends its API to another host. */
const away = (service: OAuthService, host: string): OAuthService => ({
  ...service,
  api: { ...service.api, base_url: `https://${host}/api` },
});

test("a service that moved since an account connected says where, and asks before signing in there", async () => {
  const { close, run } = open(makeWorld());
  const moved: OAuthService = {
    ...notes,
    api: { ...notes.api, base_url: "https://elsewhere.example.com/api" },
  };
  const exit = await run(
    Effect.gen(function* movedAway() {
      yield* connect(provider, "main", notes);
      yield* services.set(notes.id, moved);
      const call = yield* Effect.exit(
        requestLive.handler({
          method: "GET",
          path: "/api/me",
          service: "notes",
        })
      );
      const query = { account: "main", service: "notes" };
      const asked = yield* startPageLive.handler({
        headers: {},
        query_params: query,
      });
      // A link that carries the answer itself is asked all the same.
      const linked = yield* startPageLive.handler({
        headers: { "sec-fetch-site": "cross-site" },
        query_params: {
          ...query,
          confirm: confirming("https://elsewhere.example.com"),
        },
      });
      const wrong = yield* startPageLive.handler({
        ...POSTED,
        query_params: {
          ...query,
          confirm: confirming("https://other.example.com"),
        },
      });
      const confirmed = yield* startPageLive.handler({
        ...POSTED,
        query_params: {
          ...query,
          confirm: confirming("https://elsewhere.example.com"),
        },
      });
      return { asked, call, confirmed, linked, wrong };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failure(exit.value.call);
  assert.equal(refused._tag, "SignInRequired");
  assert.match(
    refused.message,
    /moved to another address since this account signed in/u
  );
  assert.equal(refused.message.includes("elsewhere.example.com"), false);
  for (const page of [exit.value.asked, exit.value.linked, exit.value.wrong]) {
    assert.equal(page.status_code, 200);
    assert.match(
      page.body,
      /Notes moved to https:\/\/elsewhere\.example\.com/u
    );
  }
  assert.match(
    exit.value.asked.body,
    new RegExp(
      `name="confirm" value="${confirming("https://elsewhere.example.com")}"`,
      "u"
    )
  );
  // Confirmed on the page: on to the service's own sign-in.
  assert.equal(exit.value.confirmed.status_code, 302);
  assert.ok(
    exit.value.confirmed.headers.location?.startsWith(
      `${provider.service.auth.issuer}/authorize`
    ) === true
  );
});

test("every service a sign-in asks for again is checked, not only the one the link names", async () => {
  const { close, run } = open(makeWorld());
  const suite = { id: "desk", name: "Desk" };
  const deskA: OAuthService = {
    ...provider.service,
    id: "desk-a",
    name: "Desk A",
    suite,
  };
  const deskB: OAuthService = {
    ...provider.service,
    id: "desk-b",
    name: "Desk B",
    suite,
  };
  const exit = await run(
    Effect.gen(function* twoServices() {
      yield* services.set(deskB.id, deskB);
      yield* connect(provider, "main", deskA, ["desk-b"]);
      yield* services.set(deskB.id, {
        ...deskB,
        api: { ...deskB.api, base_url: "https://elsewhere.example.com/api" },
      });
      // The link names desk-a, which did not move; desk-b, also on for the account, did.
      return yield* startPageLive.handler({
        headers: {},
        query_params: { account: "main", service: "desk-a" },
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status_code, 200);
  assert.match(
    exit.value.body,
    /Desk B moved to https:\/\/elsewhere\.example\.com/u
  );
});

test("every move is shown at once, and confirming one of them is not enough", async () => {
  const { close, run } = open(makeWorld());
  const suite = { id: "desk", name: "Desk" };
  const deskA: OAuthService = {
    ...provider.service,
    id: "desk-a",
    name: "Desk A",
    suite,
  };
  const deskB: OAuthService = {
    ...provider.service,
    id: "desk-b",
    name: "Desk B",
    suite,
  };
  const exit = await run(
    Effect.gen(function* bothMoved() {
      yield* services.set(deskB.id, deskB);
      yield* connect(provider, "main", deskA, ["desk-b"]);
      yield* services.set(deskA.id, away(deskA, "one.example.com"));
      yield* services.set(deskB.id, away(deskB, "two.example.com"));
      const query = { account: "main", service: "desk-a" };
      // A link's services to turn on are not carried into the page's own form.
      const asked = yield* startPageLive.handler({
        headers: {},
        query_params: { ...query, "on.desk-c": "1" },
      });
      const one = yield* startPageLive.handler({
        ...POSTED,
        query_params: {
          ...query,
          confirm: confirming("https://one.example.com"),
        },
      });
      const both = yield* startPageLive.handler({
        ...POSTED,
        query_params: {
          ...query,
          confirm: confirming(
            "https://two.example.com",
            "https://one.example.com"
          ),
        },
      });
      return { asked, both, one };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { asked, both, one } = exit.value;
  assert.match(
    asked.body,
    /Desk A: from .* to <code>https:\/\/one\.example\.com/u
  );
  assert.match(
    asked.body,
    /Desk B: from .* to <code>https:\/\/two\.example\.com/u
  );
  assert.doesNotMatch(asked.body, /on\.desk-c/u);
  assert.equal(one.status_code, 200);
  assert.equal(both.status_code, 302);
});

test("where a service asks who signed in counts as a move, and the page's own ticks are carried", async () => {
  const { close, run } = open(makeWorld());
  const suite = { id: "desk", name: "Desk" };
  const deskA: OAuthService = {
    ...provider.service,
    id: "desk-a",
    name: "Desk A",
    suite,
  };
  const deskC: OAuthService = {
    ...provider.service,
    id: "desk-c",
    name: "Desk C",
    suite,
  };
  const exit = await run(
    Effect.gen(function* askedElsewhere() {
      yield* services.set(deskC.id, deskC);
      yield* connect(provider, "main", deskA);
      yield* services.set(deskA.id, {
        ...deskA,
        identity: {
          id: "id",
          name: "email",
          url: "https://who.example.com/me",
        },
      });
      return yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "main", "on.desk-c": "1", service: "desk-a" },
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status_code, 200);
  assert.match(
    exit.value.body,
    /who is signed in\): from .* to <code>https:\/\/who\.example\.com/u
  );
  assert.match(exit.value.body, /name="on\.desk-c" value="1"/u);
});

test("a sign-in that moved within one host names the whole issuer", () => {
  assert.equal(
    issuerOf("https://id.example.com/realms/acme https://id.example.com/token"),
    "https://id.example.com/realms/acme (tokens at https://id.example.com/token)"
  );
  assert.equal(issuerOf(undefined), "nowhere");
});

test("an id connect already describes but nobody owns goes only to the worker named like it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* legacy() {
      // Registered before connect kept owners: a description, no owner.
      yield* services.set(chat.id, chat);
      const other = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("chat-worker"))
      );
      const nobody = yield* Effect.exit(registerServiceLive.handler(chat));
      const named = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat"));
      // Now it is that worker's, as any other.
      const after = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("chat-worker"))
      );
      return { after, named, nobody, other };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { after, named, nobody, other } = exit.value;
  assert.match(
    failure(other).message,
    /has no owner yet: only a worker named like its id,/u
  );
  assert.match(failure(nobody).message, /only a worker named like its id,/u);
  assert.equal(named.service, "chat");
  assert.match(failure(after).message, /belongs to another worker\./u);
});

test("a pin over a stored owner, once taken away, leaves the id to the worker named like it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* overStored() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      yield* registerServiceLive
        .handler(chat)
        .pipe(
          asWorker("chat-renamed"),
          Effect.provideService(PinnedOwners, { chat: "chat-renamed" })
        );
      const old = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("chat-worker"))
      );
      const named = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat"));
      return { named, old };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(
    failure(exit.value.old).message,
    /only a worker named like its id/u
  );
  assert.equal(exit.value.named.service, "chat");
});

test("of two workers taking a new id at once, one owns it and the other is refused", async () => {
  // Registrations run one at a time, so two meet only in claim itself, which keeps its own
  // compare-and-set. A busy engine: every call lets the other claim run first, and no owner is
  // written until both claims have reached the owners (read, or tried to write), or one has
  // finished, so whatever claim does, neither waits forever.
  const OWNERS = "connect.service-owners";
  const seen: string[] = [];
  const bothThere = Effect.runSync(Deferred.make<true>());
  const oneDone = Effect.runSync(Deferred.make<true>());
  let ownerCalls = 0;
  const intercept: Intercept = ({ functionId, payload }, proceed) =>
    Effect.gen(function* busy() {
      yield* Effect.yieldNow;
      if (!inScope(OWNERS)(payload)) {
        return yield* proceed;
      }
      ownerCalls += 1;
      if (ownerCalls === 2) {
        yield* Deferred.succeed(bothThere, true);
      }
      if (functionId !== "state::get") {
        yield* Effect.race(Deferred.await(bothThere), Deferred.await(oneDone));
      }
      seen.push(functionId);
      return yield* proceed;
    });
  const { close, run } = open(makeWorld({}, intercept));
  const exit = await run(
    Effect.all(
      ["chat-a", "chat-b"].map((worker) =>
        Effect.exit(claim(chat.id).pipe(asWorker(worker))).pipe(
          Effect.ensuring(Deferred.succeed(oneDone, true))
        )
      ),
      { concurrency: "unbounded" }
    )
  );
  await close();
  assert.deepEqual(
    seen.slice(0, 2),
    ["state::get", "state::get"],
    "both read that nobody owns it before either writes"
  );
  assert.ok(Exit.isSuccess(exit));
  const won = exit.value.filter(Exit.isSuccess);
  const lost = exit.value.filter(Exit.isFailure);
  assert.equal(won.length, 1, "exactly one takes it");
  assert.equal(lost.length, 1);
  const [refused] = lost;
  assert.ok(refused !== undefined);
  assert.match(failure(refused).message, /belongs to another worker\./u);
});

test("a registration the engine names no worker for is refused, even for a new id", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.exit(registerServiceLive.handler(chat).pipe(asWorker("")))
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(failure(exit.value).message, /no worker name/u);
});

test("an id with accounts and no owner goes only to the worker named exactly like it", async () => {
  const feed: OAuthService = { ...chat, id: "chat-feed", name: "Chat feed" };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* exact() {
      // Described before owners were kept, with an account.
      yield* connect(provider, "main", feed);
      const prefix = yield* Effect.exit(
        registerServiceLive.handler(feed).pipe(asWorker("chat"))
      );
      // Its description stays while nobody owns it; and the accounts that turned it on would keep
      // it from looking new even without.
      const removal = yield* Effect.exit(
        removeServiceLive.handler({ service: "chat-feed" })
      );
      yield* services.remove("chat-feed");
      const prefixAfter = yield* Effect.exit(
        registerServiceLive.handler(feed).pipe(asWorker("chat"))
      );
      const strangerAfter = yield* Effect.exit(
        registerServiceLive.handler(feed).pipe(asWorker("stranger"))
      );
      const named = yield* registerServiceLive
        .handler(feed)
        .pipe(asWorker("chat-feed"));
      return { named, prefix, prefixAfter, removal, strangerAfter };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(
    failure(exit.value.prefix).message,
    /only a worker named exactly like its id/u
  );
  assert.match(
    failure(exit.value.prefixAfter).message,
    /only a worker named exactly like its id/u
  );
  assert.match(failure(exit.value.removal).message, /was not removed/u);
  assert.match(
    failure(exit.value.strangerAfter).message,
    /only a worker named exactly like its id/u
  );
  assert.equal(exit.value.named.service, "chat-feed");
});

test("a call that names no worker may register a new id but owns nothing", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* nameless() {
      const first = yield* registerServiceLive.handler(chat);
      const other = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("chat-worker"))
      );
      const named = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat"));
      return { first, named, other };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.first.service, "chat");
  assert.match(
    failure(exit.value.other).message,
    /only a worker named like its id/u
  );
  assert.equal(exit.value.named.service, "chat");
});

/** Another service of the same kind, under this id. */
const extra = (id: string): OAuthService => ({ ...chat, id, name: id });

test("an owned service is offered only while its owner runs, whoever else is named like it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* ownedListing() {
      yield* registerServiceLive.handler(chat).pipe(asWorker("chat-worker"));
      // A worker named like the id runs; the owner does not.
      return yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("chat")));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(ids(exit.value), []);
});

test("a worker that serves more than one service takes the ids named for it", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* several() {
      // Described before owners were kept, nobody owning them.
      for (const id of [
        "google-contacts-directory",
        "google-photos-library",
        "luma-feed",
      ]) {
        yield* services.set(id, extra(id));
      }
      const listed = yield* listServicesLive
        .handler({})
        .pipe(Effect.provide(running("luma")));
      const contacts = yield* registerServiceLive
        .handler(extra("google-contacts-directory"))
        .pipe(asWorker("google-contacts"));
      const photos = yield* registerServiceLive
        .handler(extra("google-photos-library"))
        .pipe(asWorker("google-photos"));
      const feed = yield* registerServiceLive
        .handler(extra("luma-feed"))
        .pipe(asWorker("luma"));
      // A name that only shares the start, without the dash, is not named for it.
      yield* services.set("lumafeed", extra("lumafeed"));
      const near = yield* Effect.exit(
        registerServiceLive.handler(extra("lumafeed")).pipe(asWorker("luma"))
      );
      // Once taken, the id is that worker's like any other.
      const other = yield* Effect.exit(
        registerServiceLive.handler(extra("luma-feed")).pipe(asWorker("luma-2"))
      );
      return { contacts, feed, listed, near, other, photos };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { contacts, feed, listed, near, other, photos } = exit.value;
  assert.deepEqual(ids(listed), ["luma-feed"]);
  assert.equal(contacts.service, "google-contacts-directory");
  assert.equal(photos.service, "google-photos-library");
  assert.equal(feed.service, "luma-feed");
  assert.match(failure(near).message, /has no owner yet/u);
  assert.match(failure(other).message, /belongs to another worker\./u);
  assert.equal(namedFor("luma", "luma-feed"), true);
  assert.equal(namedFor("luma", "lumafeed"), false);
  assert.equal(namedFor(undefined, "luma"), false);
});

test("when a pin goes, an id falls back to the worker named like it, not to the first comer", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* pinGone() {
      yield* registerServiceLive
        .handler(chat)
        .pipe(
          asWorker("chat-proof"),
          Effect.provideService(PinnedOwners, { chat: "chat-proof" })
        );
      // No pin any more: the proof owns nothing, and only a worker named chat may take it.
      const proof = yield* Effect.exit(
        registerServiceLive.handler(chat).pipe(asWorker("chat-proof"))
      );
      const named = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat"));
      return { named, proof };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(
    failure(exit.value.proof).message,
    /only a worker named like its id/u
  );
  assert.equal(exit.value.named.service, "chat");
  assert.equal(pinsProblem(undefined), undefined);
  assert.equal(pinsProblem('{"chat":"x"}'), undefined);
  assert.match(pinsProblem("{chat") ?? "", /not JSON/u);
  assert.match(pinsProblem("[1]") ?? "", /not a JSON object/u);
});

test("a description nobody owns in a suite with accounts is kept, so its id never looks new", async () => {
  const feed: OAuthService = {
    ...chat,
    id: "chat-feed",
    name: "Chat feed",
    suite: { id: chat.id, name: chat.name },
  };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* kept() {
      // The suite has an account; this service of it was never turned on.
      yield* connect(provider, "main", chat);
      yield* registerServiceLive.handler(feed);
      const removal = yield* Effect.exit(
        removeServiceLive.handler({ service: "chat-feed" })
      );
      // A pin lets its worker register the id, but stores no owner: the description stays.
      const pin = { "chat-feed": "chat-feed-2" };
      yield* registerServiceLive
        .handler(feed)
        .pipe(
          asWorker("chat-feed-2"),
          Effect.provideService(PinnedOwners, pin)
        );
      const pinnedRemoval = yield* Effect.exit(
        removeServiceLive
          .handler({ service: "chat-feed" })
          .pipe(Effect.provideService(PinnedOwners, pin))
      );
      // The pin taken away.
      const stranger = yield* Effect.exit(
        registerServiceLive.handler(feed).pipe(asWorker("stranger"))
      );
      return { pinnedRemoval, removal, stranger };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(
    failure(exit.value.removal).message,
    /Chat feed has no owner and its suite has accounts/u
  );
  assert.match(
    failure(exit.value.pinnedRemoval).message,
    /Chat feed has no owner and its suite has accounts/u
  );
  assert.match(
    failure(exit.value.stranger).message,
    /only a worker named exactly like its id/u
  );
});

test("a malformed public address leaves services registered and listed without a usable link", async () => {
  const { close, run } = open(makeWorld({ public_address: "missing scheme" }));
  const exit = await run(
    Effect.gen(function* registered() {
      const result = yield* registerServiceLive
        .handler(chat)
        .pipe(asWorker("chat"));
      const listed = yield* listServicesLive.handler({});
      const link = yield* signInLive.handler({ service: chat.id });
      return { link, listed, result };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.result.sign_in_url, "");
  assert.equal(exit.value.listed.services[0]?.id, chat.id);
  assert.equal(exit.value.listed.services[0]?.sign_in_url, "");
  assert.equal(exit.value.link.url, "");
});

test("the list and its link give the reason sign-in must wait, even before app setup", async () => {
  const { close, run } = open(makeWorld());
  const reason =
    "We need to confirm which fields identify the account before you can sign in.";
  const waiting: OAuthService = {
    ...chat,
    auth: { ...chat.auth, client: { type: "operator" } },
    connecting: { not_yet: reason },
  };
  const exit = await run(
    Effect.gen(function* pages() {
      yield* registerServiceLive.handler(waiting).pipe(asWorker("chat"));
      const listed = yield* listServicesLive.handler({});
      const [entry] = listed.services;
      assert.ok(entry);
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(
          new URL(entry.sign_in_url).searchParams
        ),
      });
      return { listed, page };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [suite] = suitesOf(exit.value.listed.services, []);
  assert.ok(suite);
  assert.deepEqual(serviceFrom(suite).cannotStart, { said: reason });
  assert.ok(exit.value.page.body.includes(reason));
  assert.doesNotMatch(exit.value.page.body, /<form/u);
  assert.equal(exit.value.page.headers.location, undefined);
});
