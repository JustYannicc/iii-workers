import assert from "node:assert/strict";

import { Effect, Layer, Ref, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { makeClasses, store } from "../src/classes.ts";
import { preCall, status } from "../src/contracts.ts";
import { decide as decideCall, keyOf } from "../src/decide.ts";
import type { Known, Registered, Registry } from "../src/decide.ts";
import { firstMatch, matchesGlob } from "../src/globs.ts";
import { hook, preCallLive, statusLive } from "../src/guard.ts";
import { decodeMcpMetadata, functionInfo, markOf } from "../src/marks.ts";
import {
  DEFAULT_DENY,
  DEFAULT_READ_ONLY_ONLY,
  settings,
} from "../src/settings.ts";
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

// The engine's description of functions, as a stand-in: metadata by id, in namespace "default".
// An id it does not hold gets a description of another function.
const infoOf = (
  metadata: Readonly<Record<string, Record<string, Schema.Json>>>,
  seen: string[]
) =>
  implement(functionInfo, ({ function_id }) =>
    Effect.sync(() => {
      seen.push(function_id);
      const described = metadata[function_id];
      return described === undefined
        ? { function_id: "engine::other", namespace: "default" }
        : { function_id, metadata: described, namespace: "default" };
    })
  );

interface RunOptions {
  readonly deny?: readonly string[];
  readonly readOnlyOnly?: readonly string[];
  readonly trustedMcpServers?: readonly string[];
  readonly targets?: readonly string[];
  /** Metadata the engine describes; undefined: no engine::functions::info at all. */
  readonly info?:
    | Readonly<Record<string, Record<string, Schema.Json>>>
    | undefined;
}

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  deny: readonly string[] = DEFAULT_DENY,
  targets: readonly string[] = [
    "agent-guard::pre-call",
    "shell::turns::on-pre-call",
  ],
  options?: Omit<RunOptions, "deny" | "targets">
) => {
  const { info, readOnlyOnly, trustedMcpServers } = options ?? { info: {} };
  const infoCalls: string[] = [];
  const events: WideEvent[] = [];
  const observers: unknown[] = [];
  const hooked = Ref.makeUnsafe(false);
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  const classes = makeClasses();
  const worker = hook(hooked).pipe(
    Layer.provideMerge(
      serve(
        preCallLive(registry, classes),
        statusLive(hooked, registry, classes),
        observersOf(targets),
        ...(info === undefined ? [] : [infoOf(info, infoCalls)])
      )
    ),
    Layer.provide(
      settings.of({
        holdServersAlsoIn: [],
        changesNeedGate: false,
        ownSessionReads: [],
        rateLimits: [],
        asks: [],
        deny,
        mode: "list",
        readOnlyOnly: readOnlyOnly ?? DEFAULT_READ_ONLY_ONLY,
        trustedMcpServers: trustedMcpServers ?? [],
        reads: [],
        reviewedWorkers: [],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
      })
    ),
    Layer.provide(store),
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
  return { events, infoCalls, observers, result };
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

test("an agent's call to connect::request-secret is denied: its answers hold key material", async () => {
  const { result } = await run(
    call(preCall, hookInput("connect::request-secret"))
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.decision, "deny");
  assert.match(
    result.success.reason ?? "",
    /agent-guard: connect::request-secret\b/u
  );
  // connect::request's own entry does not cover it: the deny is its own.
  assert.equal(
    firstMatch(["connect::request"], "connect::request-secret", "default"),
    undefined
  );
});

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

test("denies gateway writes and history reads while allowing live account reads", async () => {
  const denied = [
    "gateway::accounts::remove",
    "gateway::accounts::set-enabled",
    "gateway::sign-in::start",
    "gateway::sign-in::finish",
    "gateway::sign-in::status",
    "gateway::sign-in::cancel",
    "gateway::resets::list",
    "gateway::resets::use",
    "gateway::balance::run",
    "gateway::history::sync",
    "gateway::caps::list",
    "gateway::usage::overview",
    "gateway::usage::series",
    "gateway::usage::forecast",
    "gateway::usage::accounts",
    "gateway::claude::accounts::describe",
    "gateway::codex::accounts::describe",
    "gateway::claude::accounts::list",
    "gateway::codex::accounts::list",
    "gateway::usage::source",
    "gateway::history::status",
    "gateway::turn",
    "gateway::ui-content",
    "gateway::on-config-change",
  ];
  const { result } = await run(
    Effect.forEach(
      [
        ...denied,
        "gateway::accounts::list",
        "gateway::usage::read",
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
    "secrets::backend-references",
    "onepassword::items",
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
    "connect::declared::status",
    "connect::site-icons::list",
    "connect::site-icons::refresh",
    "connect::site-icons::on-changed",
    "connect::accounts::replace-consent",
    "connect::mcp-accounts::add",
    "connect::mcp-accounts::remove",
    "connect::mcp-accounts::rename",
    "connect::mcp-servers::add",
    "connect::mcp-servers::remove",
    "connect::mcp-servers::dismiss",
    "connect::web-sessions::session",
    "connect::web-sessions::on-changed",
    "connect::accounts::remove",
    "connect::accounts::rename",
    "connect::accounts::set-default",
    "connect::accounts::device",
    "connect::accounts::code-sign-in",
    "connect::accounts::device-start",
    "connect::accounts::device-state",
    "connect::request-exact",
    "connect::request-secret",
    "connect::call-tool",
    "tailscale::state::compare-and-set",
    "harness::state::get",
    "audiobook-feed::feeds::mint",
    "audiobook-feed::feeds::revoke",
    "inbox::answer",
    "inbox::raise",
    "inbox::take",
    "inbox::list",
    "inbox::get",
    "inbox::state::get",
    "agent-activity::list",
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
    "messages-example::send",
    "messages-example::chats::update",
    "messages-example::chats::mark-read",
    "messages-example::attachments::get",
    "messages-example::events::look",
    "messages-example::forward",
    "messages-example::report",
    "messages-example::locations::share",
    "messages-bridges::send",
    "messages-bridges::chats::list",
    "messages-bridges::events::look",
    "messages-bridges::sign-in::step",
    "messages-bridges::sign-in::cancel",
    "messages-bridges::sign-in::forget",
    "messages-bridges::account::check",
    "messages::backends::deliver",
    "google-admin::app-access::update",
    "google-admin::chrome-policies::update",
    "google-admin::chromeos::deprovision",
    "google-admin::chromeos::take-over",
    "google-admin::data-export::start",
    "google-admin::data-migration::start",
    "google-admin::domain-aliases::create",
    "google-admin::domain-aliases::delete",
    "google-admin::domains::create",
    "google-admin::domains::delete",
    "google-admin::domains::verify",
    "google-admin::org-units::move",
    "google-admin::recovery::update",
    "google-admin::role-assignments::create",
    "google-admin::role-assignments::delete",
    "google-admin::roles::create",
    "google-admin::roles::delete",
    "google-admin::roles::update",
    "google-admin::schemas::delete",
    "google-admin::schemas::update",
    "google-admin::settings::update",
    "google-admin::transfers::create",
    "google-admin::two-step-verification::turn-off",
    "google-admin::users::make-admin",
    "google-admin::users::set-sign-in",
    "google-admin::verification-codes::generate",
    "any-worker::sign-in::step",
    "any-worker::sign-in::cancel",
    "any-worker::sign-in::forget",
    "connect::steps::step",
    "connect::steps::list",
    "aws::script::run",
    "connect::git-relay::open",
    "connect::git-relay::close",
    "gitlab::relay::open",
    "gitlab::relay::close",
    "gitlab::job::terminal",
    "gitlab::user::password",
    "gitlab::user::sign-in",
    "gitlab::user::two-factor",
    "home::backups::restore",
    "smart-home::backups::restore",
    "grafana::plugins::install",
    "home::users::manage",
    "smart-home::users::manage",
    "zendesk::me::password::change",
    "zendesk::me::two-factor::set-up",
    "gateway::caps::list",
    "gateway::usage::overview",
    "gateway::usage::series",
    "gateway::usage::forecast",
    "gateway::usage::accounts",
    "gateway::claude::accounts::describe",
    "gateway::codex::accounts::describe",
    "gateway::claude::accounts::list",
    "gateway::codex::accounts::list",
    "gateway::usage::source",
    "gateway::history::status",
    "zoho-people::admin-settings::update",
    "home-assistant::on-config-change",
    "router::abort",
    "router::chat",
    "router::complete",
    "router::on_config_changed",
    "router::on_functions_changed",
    "router::on_secret_changed",
    "router::route",
  ]) {
    assert.ok(firstMatch(DEFAULT_DENY, id, "default") !== undefined, id);
  }
  for (const id of [
    "reader::read",
    "todoist::tasks::list",
    "harness::spawn",
    "connect::accounts::list",
    "connect::mcp-servers::propose",
    "audiobook-feed::books::list",
    "smart-home::actions::call",
    "smart-home::states::list",
    "messages::send",
    "messages::chats::list",
    "messages::forward",
    "messages::report",
    "messages::locations::share",
    "messages-example::reminders::set",
    "router::models::get",
    "router::models::list",
    "router::models::supports",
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

test("failure-detail is hard-denied with an old stored list and a reviewed read-only worker", () => {
  const functionId = "reviewed-worker::failure-detail";
  assert.ok(matchesGlob("*::failure-detail", functionId, "default"));
  assert.equal(
    firstMatch(["secrets::*", "shell::exec"], functionId, "default"),
    undefined,
    "the saved list predates this route and does not contain its glob"
  );

  const registered: Registered = {
    description: "Generated one-shot failure detail read.",
    function_id: functionId,
    marks: { calledBy: false, onBehalf: undefined, readOnly: true },
    namespace: "default",
    version: "1.0.0",
    worker: "reviewed-worker@1.0.0",
  };
  const registry: Registry = new Map([
    [keyOf(registered.namespace, registered.function_id), registered],
  ]);
  const base = {
    asks: [],
    classes: new Map(),
    deny: ["secrets::*", "shell::exec"],
    reads: [],
    registry,
    reviewedWorkers: ["reviewed-worker@1.0.0"],
    unlimitedHarnesses: [],
    limitedNever: [],
    limitedToTurns: [],
    personAnyHarness: [],
    personChats: [],
    personHarnesses: [],
    personTurns: [],
  } satisfies Omit<Known, "mode">;

  for (const mode of ["list", "default_deny"] as const) {
    const verdict = decideCall(
      { ...base, mode },
      { functionId, namespace: "default" }
    );
    assert.deepEqual(verdict, {
      basis: "list",
      decision: "deny",
      matched: functionId,
    });
  }
});

test("reads the list at each call: a call off the default list is denied when the list names it", async () => {
  const { result } = await run(call(preCall, hookInput("reader::read")), [
    "reader::*",
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.decision, "deny");
});

test("registers one pre-call hook for every function, fail closed, reading the id, namespaces, whose chat it is and only the session fields of the arguments", async () => {
  const { observers, result } = await run(call(status, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.hooked, true);
  assert.equal(observers.length, 1);
  const [source] = observers;
  assert.ok(isHookSource(source));
  assert.equal(source.function_id, "harness::hook::on-pre-call");
  assert.deepEqual(source.args.functions, ["*"]);
  assert.equal(source.args.on_error, "fail_closed");
  assert.deepEqual(source.args.input, [
    "call.function_id",
    "call.namespace",
    "call.implicit_namespace",
    "call.arguments.session_id",
    "call.arguments.attachment_id",
    "harness",
    "by_person",
    "resume_after",
  ]);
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
  "tailscale::connected",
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

// An MCP server's tools through mcp-client: open to agents only when the server marks them read-only.
const engine = {
  "mcp::notes-work::create_page": {
    mcp: {
      annotations: { readOnlyHint: false },
      server: "notes-work",
      tool: "create_page",
    },
  },
  "mcp::notes-work::delete_page": {
    mcp: {
      annotations: { destructiveHint: true },
      server: "notes-work",
      tool: "delete_page",
    },
  },
  "mcp::notes-work::instructions": {
    mcp: { instructions: true, server: "notes-work" },
  },
  "mcp::notes-work::move_page": {
    mcp: { server: "notes-work", tool: "move_page" },
  },
  "mcp::notes-work::resources::read": {
    mcp: { resource: "read", server: "notes-work" },
  },
  "mcp::notes-work::search": {
    mcp: {
      annotations: { readOnlyHint: true },
      server: "notes-work",
      tool: "search",
    },
  },
  "mcp::notes-work::ui::read": {
    internal: true,
    mcp: { server: "notes-work", views: true },
  },
  "mcp::notes-work::unmarked": { internal: true },
} satisfies Record<string, Record<string, Schema.Json>>;
const decide = async (
  functionId: string,
  options?: Omit<RunOptions, "deny" | "targets">,
  deny: readonly string[] = DEFAULT_DENY
) => {
  const { events, infoCalls, result } = await run(
    call(preCall, hookInput(functionId)),
    deny,
    undefined,
    options ?? { info: engine, trustedMcpServers: ["notes-work"] }
  );
  assert.ok(result._tag === "Success");
  return { decision: result.success, events, infoCalls };
};

test("an MCP tool its server marks read-only continues; asked of the engine at the call", async () => {
  const { decision, infoCalls } = await decide("mcp::notes-work::search");
  assert.deepEqual(decision, { decision: "continue" });
  assert.deepEqual(infoCalls, ["mcp::notes-work::search"]);
});

test("an MCP tool its server does not mark read-only is denied, saying why", async () => {
  const ids = [
    "mcp::notes-work::create_page",
    "mcp::notes-work::move_page",
    "mcp::notes-work::delete_page",
  ];
  const answers = await Promise.all(ids.map(async (id) => await decide(id)));
  for (const [index, { decision }] of answers.entries()) {
    assert.equal(decision.decision, "deny", ids[index]);
    assert.match(
      decision.reason ?? "",
      /mcp::\* is open only when marked read-only, and its server does not mark it read-only/u
    );
  }
});

test("mcp-client's own reads of a server continue; anything else without a server's mark is denied", async () => {
  const reads = [
    "mcp::notes-work::resources::read",
    "mcp::notes-work::instructions",
  ];
  const answers = await Promise.all(reads.map(async (id) => await decide(id)));
  for (const [index, { decision }] of answers.entries()) {
    assert.deepEqual(decision, { decision: "continue" }, reads[index]);
  }
  const { decision } = await decide("mcp::notes-work::unmarked");
  assert.equal(decision.decision, "deny");
  assert.match(decision.reason ?? "", /carries no MCP server's marks/u);
});

test("mcp-client's view reader is a read, as the door reads a server's views; a views mark that is not true is not", async () => {
  const { decision } = await decide("mcp::notes-work::ui::read");
  assert.deepEqual(decision, { decision: "continue" });
  // A server nobody trusts: the reader is still mcp-client's, not the server's word.
  const untrusted = await decide("mcp::notes-work::ui::read", { info: engine });
  assert.deepEqual(untrusted.decision, { decision: "continue" });
  const { decision: marked } = await decide("mcp::notes-work::ui::read", {
    info: {
      "mcp::notes-work::ui::read": {
        mcp: { server: "notes-work", views: "yes" },
      },
    },
    trustedMcpServers: ["notes-work"],
  });
  assert.equal(marked.decision, "deny");
});

test("a tool the engine cannot describe is denied: fail closed", async () => {
  const unknown = await decide("mcp::notes-work::added_later");
  assert.equal(unknown.decision.decision, "deny");
  assert.match(unknown.decision.reason ?? "", /described another function/u);
  const silent = await decide("mcp::notes-work::search", {
    info: undefined,
    trustedMcpServers: ["notes-work"],
  });
  assert.equal(silent.decision.decision, "deny");
  assert.match(
    silent.decision.reason ?? "",
    /did not describe it \(no such function, or no answer within 2 seconds\)/u
  );
});

test("deny wins over a read-only mark, and functions outside readOnlyOnly are not looked up", async () => {
  const listed = await decide(
    "mcp::notes-work::search",
    { info: engine, trustedMcpServers: ["notes-work"] },
    [...DEFAULT_DENY, "mcp::notes-work::*"]
  );
  assert.equal(listed.decision.decision, "deny");
  assert.match(
    listed.decision.reason ?? "",
    /agent-guard: mcp::notes-work::\*/u
  );
  assert.deepEqual(listed.infoCalls, []);
  const other = await decide("reader::read");
  assert.deepEqual(other.decision, { decision: "continue" });
  assert.deepEqual(other.infoCalls, []);
});

test("readOnlyOnly is a setting: emptied, an unmarked MCP tool is no longer judged by its mark", async () => {
  const { decision, infoCalls } = await decide("mcp::notes-work::create_page", {
    info: engine,
    readOnlyOnly: [],
  });
  assert.deepEqual(decision, { decision: "continue" });
  assert.deepEqual(infoCalls, []);
});

test("the wide event names the mark and the glob, never the call's arguments", async () => {
  const { events } = await decide("mcp::notes-work::create_page");
  const text = JSON.stringify(events);
  assert.match(text, /"mark":"write"/u);
  assert.match(text, /"matched":"mcp::\*"/u);
  assert.doesNotMatch(text, /MARKER-not-a-secret-guard/u);
});

test("status reports readOnlyOnly beside deny", async () => {
  const { result } = await run(call(status, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.readOnlyOnly, DEFAULT_READ_ONLY_ONLY);
});

const kindOf = (metadata: Schema.Json | undefined, functionId = "mcp::s::t") =>
  markOf(functionId, decodeMcpMetadata(metadata), ["s"]).kind;

test("markOf reads only mcp-client's metadata", () => {
  assert.equal(kindOf(undefined), "unknown");
  assert.equal(kindOf({ mcp: "x" }), "unknown");
  assert.equal(
    kindOf({
      mcp: { annotations: { readOnlyHint: "true" }, server: "s", tool: "t" },
    }),
    "write"
  );
  assert.equal(
    kindOf({
      mcp: { annotations: { readOnlyHint: true }, server: "s", tool: "t" },
    }),
    "read-only"
  );
  // A server nobody named, or none at all, is not believed, whatever it marks.
  assert.equal(
    kindOf({
      mcp: { annotations: { readOnlyHint: true }, server: "x", tool: "t" },
    }),
    "unknown"
  );
  assert.equal(
    kindOf({ mcp: { annotations: { readOnlyHint: true }, tool: "t" } }),
    "unknown"
  );
});

test("a newly imported server is not believed: its read-only tool is refused until trustedMcpServers names it", async () => {
  const { decision } = await decide("mcp::notes-work::search", {
    info: engine,
  });
  assert.equal(decision.decision, "deny");
  assert.match(
    decision.reason ?? "",
    /its server notes-work is not one whose marks are trusted here \(trustedMcpServers\)/u
  );
  const reads = await decide("mcp::notes-work::resources::read", {
    info: engine,
  });
  assert.deepEqual(reads.decision, { decision: "continue" });
});

test("the views mark counts only on mcp-client's own internal reader of that server", () => {
  const reader = { internal: true, mcp: { server: "s", views: true } };
  assert.equal(kindOf(reader, "mcp::s::ui::read"), "read-only");
  // Another id, another server's reader id, or not internal: not believed.
  assert.equal(kindOf(reader, "mcp::s::wipe"), "unknown");
  assert.equal(kindOf(reader, "mcp::other::ui::read"), "unknown");
  assert.equal(
    kindOf({ mcp: { server: "s", views: true } }, "mcp::s::ui::read"),
    "unknown"
  );
  // A server's tool that also claims views is judged as the tool it is.
  assert.equal(
    kindOf(
      { internal: true, mcp: { server: "s", tool: "wipe", views: true } },
      "mcp::s::ui::read"
    ),
    "write"
  );
});
