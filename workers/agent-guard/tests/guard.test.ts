import assert from "node:assert/strict";

import { Effect, Layer, Ref, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { preCall, status } from "../src/contracts.ts";
import { firstMatch, matchesGlob } from "../src/globs.ts";
import { hook, preCallLive, statusLive } from "../src/guard.ts";
import { DEFAULT_DENY, settings } from "../src/settings.ts";
import tailscaleFunctions from "./tailscale-functions.json" with { type: "json" };

interface HookSource {
  readonly function_id: string;
  readonly args: Record<string, unknown>;
}
const isHookSource = (source: unknown): source is HookSource =>
  typeof source === "object" &&
  source !== null &&
  "function_id" in source &&
  "args" in source;

// The engine's observer list, as a stand-in: `targets` are the active observers' targets.
const observersOf = (targets: readonly string[]) =>
  implement(
    defineFunction({
      description: "Stand-in for engine::observers::list.",
      id: "engine::observers::list",
      input: Schema.Struct({ function_id: Schema.String }),
      output: Schema.Struct({
        observers: Schema.Array(
          Schema.Struct({
            state: Schema.String,
            target: Schema.Struct({ function_id: Schema.String }),
          })
        ),
      }),
    }),
    () =>
      Effect.succeed({
        observers: targets.map((functionId) => ({
          state: "active",
          target: { function_id: functionId },
        })),
      })
  );

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  deny: readonly string[] = DEFAULT_DENY,
  targets: readonly string[] = [
    "agent-guard::pre-call",
    "shell::turns::on-pre-call",
  ]
) => {
  const events: WideEvent[] = [];
  const observers: unknown[] = [];
  const hooked = Ref.makeUnsafe(false);
  const worker = hook(hooked).pipe(
    Layer.provideMerge(
      serve(preCallLive, statusLive(hooked), observersOf(targets))
    ),
    Layer.provide(settings.of({ deny })),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
        onObserve: (observer) => {
          observers.push(observer.source);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, observers, result };
};

// What the harness sends: the envelope and the call, here with arguments the guard must not keep.
// Built as a value, not a literal at the call, so its extra fields pass as they would on the wire.
const hookInput = (function_id: string) => {
  const input = {
    agent_id: "default",
    call: {
      arguments: {
        command: "cat ~/.config/iii/secrets/x.key",
        token: "MARKER-not-a-secret-guard",
      },
      function_id,
    },
    point: "pre_call",
    session_id: "s-1",
  };
  return input;
};

test("denies a function on the list, with the glob that matched", async () => {
  const { result } = await run(call(preCall, hookInput("shell::exec")));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.decision, "deny");
  assert.match(
    result.success.reason ?? "",
    /shell::exec .*agent-guard: shell::\*/u
  );
});

test("lets a function off the list continue", async () => {
  const { result } = await run(call(preCall, hookInput("reader::read")));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { decision: "continue" });
});

test("denies gateway writes and page functions while allowing account reads", async () => {
  const denied = [
    "gateway::accounts::remove",
    "gateway::accounts::set-enabled",
    "gateway::sign-in::start",
    "gateway::sign-in::finish",
    "gateway::sign-in::status",
    "gateway::sign-in::cancel",
    "gateway::balance::run",
    "gateway::history::sync",
    "gateway::turn",
    "gateway::ui-content",
    "gateway::on-config-change",
  ];
  const { result } = await run(
    Effect.forEach(
      [
        ...denied,
        "gateway::accounts::list",
        "gateway::usage::accounts",
        "gateway::balance::explain",
      ],
      (id) => call(preCall, hookInput(id))
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map(({ decision }) => decision),
    [...denied.map(() => "deny"), "continue", "continue", "continue"]
  );
});

test("the default list covers every known way around step A", () => {
  for (const id of [
    "secrets::access",
    "secrets::resolve",
    "shell::exec",
    "coder::read-file",
    "browser::evaluate",
    "fp::pipe",
    "document::to-markdown",
    "pdf::text",
    "harness::send",
    "harness::observe",
    "engine::queue::enqueue",
    "iii::durable::publish",
    "sandbox::exec",
    "storage::saveBucket",
    "router::provider::register",
    "router::provider::resolve",
    "provider::openai::stream",
    "ade::compose::edit",
    "directory::kits::apply",
    "directory::download-kit",
    "directory::agents::create",
    "session::append",
    "engine::traces::list",
    "engine::log::info",
    "engine::log::error",
    "configuration::set",
    "compose::add",
    "connect::request",
    "web-sessions::json",
    "web-sessions::run",
    "web-sessions::accounts::sign-in",
    "web-sessions::accounts::list",
    "connect::pages::deliver",
    "connect::pages::deliver-allow",
    "connect::pages::start",
    "connect::services::remove",
    "connect::web-sessions::session",
    "connect::web-sessions::on-changed",
    "connect::accounts::remove",
    "connect::accounts::rename",
    "connect::accounts::set-default",
    "connect::accounts::device",
    "tailscale::state::compare-and-set",
    "harness::state::get",
    "audiobook-feed::feeds::mint",
    "audiobook-feed::feeds::revoke",
    "approval::resolve",
    "approval::approve-always",
    "approval::set-mode",
    "approval::receipt::consume",
    "home-assistant::home::act",
    "home-assistant::home::reach",
    "example::home::states::list",
    "reader::web::fetch",
    "todoist::on-task-changed",
    "todoist::on-task-changed::poll",
    "google-calendar::on-event-changed::poll",
    "todoist::on-task-changed::poll::reset",
    "luma::on-change",
    "messages-beeper::send",
    "messages-beeper::chats::update",
    "messages-beeper::chats::mark-read",
    "messages-beeper::attachments::get",
    "messages-beeper::events::look",
    "messages::backends::deliver",
    "aws::script::run",
    "home::backups::restore",
    "home::users::manage",
    "home-assistant::on-config-change",
  ]) {
    assert.ok(firstMatch(DEFAULT_DENY, id, "default") !== undefined, id);
  }
  for (const id of [
    "reader::read",
    "todoist::tasks::list",
    "harness::spawn",
    "connect::accounts::list",
    "audiobook-feed::books::list",
    "home::actions::call",
    "home::states::list",
    "messages::send",
    "messages::chats::list",
    "messages-beeper::reminders::set",
  ]) {
    assert.equal(firstMatch(DEFAULT_DENY, id, "default"), undefined, id);
  }
});

test("globs: a bare pattern holds in every namespace, a qualified one in its own", () => {
  assert.ok(matchesGlob("shell::*", "shell::exec", "laptop"));
  assert.ok(matchesGlob("laptop/shell::*", "shell::exec", "laptop"));
  assert.equal(matchesGlob("laptop/shell::*", "shell::exec", "default"), false);
  assert.equal(matchesGlob("shell::exec", "shell::exec-x", "default"), false);
  assert.ok(
    matchesGlob("session::append*", "session::append-message", undefined)
  );
  assert.equal(matchesGlob("a.b::*", "aXb::c", undefined), false);
});

test("reads the list at each call: a call off the default list is denied when the list names it", async () => {
  const { result } = await run(call(preCall, hookInput("reader::read")), [
    "reader::*",
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.decision, "deny");
});

test("registers one pre-call hook for every function, fail closed, reading only the id and namespace", async () => {
  const { observers, result } = await run(call(status, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.hooked, true);
  assert.equal(observers.length, 1);
  const [source] = observers;
  assert.ok(isHookSource(source));
  assert.equal(source.function_id, "harness::hook::on-pre-call");
  assert.deepEqual(source.args.functions, ["*"]);
  assert.equal(source.args.on_error, "fail_closed");
  assert.deepEqual(source.args.input, ["call.function_id", "call.namespace"]);
  assert.equal(source.args.sessions, undefined);
});

test("status says not hooked when the engine has no active observer for the guard, or two", async () => {
  const cases = [[], ["agent-guard::pre-call", "agent-guard::pre-call"]];
  const runs = await Promise.all(
    cases.map(
      async (targets) => await run(call(status, {}), DEFAULT_DENY, targets)
    )
  );
  for (const [index, { result }] of runs.entries()) {
    assert.ok(result._tag === "Success");
    assert.equal(result.success.hooked, false);
    assert.equal(result.success.observers, cases[index]?.length);
  }
});

test("the wide event names the function and decision, never the call's arguments", async () => {
  const { events } = await run(call(preCall, hookInput("shell::exec")));
  const text = JSON.stringify(events);
  assert.ok(text.includes('"function":"shell::exec"'));
  assert.ok(text.includes('"decision":"deny"'));
  assert.equal(text.includes("MARKER-not-a-secret-guard"), false);
  assert.equal(text.includes("cat ~/.config"), false);
});

/**
 * What an agent may call on iii's tailscale worker: the reads, so it sees what the person sees.
 * Everything else it registers changes something and is on the default list.
 */
const TAILSCALE_READS = new Set([
  "tailscale::status",
  "tailscale::configuration",
  "tailscale::version",
  "tailscale::ip",
  "tailscale::netcheck",
  "tailscale::ping",
  "tailscale::whois",
  "tailscale::dns::status",
  "tailscale::dns::query",
  "tailscale::peers::list",
  "tailscale::exit-node::list",
  "tailscale::exit-node::suggest",
  "tailscale::prefs::get",
  "tailscale::serve::list",
  "tailscale::file::targets",
  "tailscale::drive::list",
  "tailscale::lock::status",
  "tailscale::accounts::list",
  "tailscale::metrics",
  "tailscale::devices::list",
  "tailscale::devices::get",
  "tailscale::devices::routes::list",
  "tailscale::keys::list",
  "tailscale::keys::get",
  "tailscale::policy::get",
  "tailscale::policy::validate",
  "tailscale::policy::preview",
  "tailscale::dns::config::get",
  "tailscale::users::list",
  "tailscale::users::get",
  "tailscale::tailnet::settings::get",
  "tailscale::egress::status",
  "tailscale::egress::routes::list",
  "tailscale::egress::verify",
]);

test("every tailscale function is either a read agents keep or denied, none both", () => {
  const all = [
    ...tailscaleFunctions.stock,
    ...tailscaleFunctions.fork,
    ...tailscaleFunctions.private,
  ];
  assert.ok(all.length > 70, "the function list was read");
  for (const id of all) {
    const denied = firstMatch(DEFAULT_DENY, id, "default") !== undefined;
    if (TAILSCALE_READS.has(id)) {
      assert.equal(denied, false, `${id} is a read and must stay open`);
    } else {
      assert.ok(
        denied,
        `${id} changes something and is not denied: deny it, or list it as a read`
      );
    }
  }
  for (const id of TAILSCALE_READS) {
    assert.ok(
      all.includes(id),
      `${id} is listed as a read but the worker does not register it`
    );
  }
});
