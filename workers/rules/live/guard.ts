// Proof on the engine in III_URL that one rule stops a guarded function for every caller that is
// not an agent, that an agent's call through the harness is left to approval-gate while
// rules::check answers as the gate would ask it, that a changed setting changes the next decision
// without a restart, and that with the rules worker stopped a guarded function refuses while one
// listed in runWhenRulesAway runs.
//   node --env-file=.env workers/rules/live/guard.ts          the proof
//   node --env-file=.env workers/rules/live/guard.ts bench    the cost of the guard per call
// It starts rules and a throwaway guarded worker (signalbox-probe-rules), plays the
// callers from a third connection, prints each call's wide events as the engine stored them, and
// removes what it added: observers, dead-lettered deliveries, the agent's session, and the rules'
// settings (back to the defaults). It creates no configuration entry but the rules worker's own.
// The web request is sent from the engine's own host over SSH (PROBE_SSH names it), because the
// http worker listens there only; without PROBE_SSH that caller is skipped.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Duration, Effect, Layer, Option, Schedule, Schema } from "effect";
import { call, implement, layer, observe, serve } from "iii-effect";

import { check as gatePolicy, list } from "../src/contracts.ts";
import { DEFAULT_CALLER_KINDS } from "../src/settings.ts";
import {
  configurationGet,
  configurationSet,
  deadLetters,
  deleteSessionTree,
  discardDeadLetter,
  harnessCall,
  harnessSend,
  logsList,
  probePing,
  probePurge,
  probeRead,
  probeSend,
  publish,
  relay,
} from "./contracts.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const RULES_ENTRY = "rules";
const TOPIC = "probe_rules";
const mode = process.argv[2] ?? "proof";
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") =>
  Effect.sync(() => {
    console.log(
      `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
    );
    if (!ok) {
      failures.push(label);
    }
  });

const say = (line: string) =>
  Effect.sync(() => {
    console.log(line);
  });

// The settings the proof runs under: one deny, one hold, one function loosened while the rules
// are away. The account names are made up.
const PROOF = {
  // The callers' connection is one of this deployment's workers: named, as a deployment names its
  // own, so its calls go ahead where no rule answers.
  callerKinds: [
    ...DEFAULT_CALLER_KINDS,
    { kind: "worker", worker: "signalbox-probe-rules-caller" },
  ],
  rules: {
    "held-account-writes": {
      functions: ["probe-rules::*"],
      heldAccounts: ["probe-home"],
      openAccounts: ["probe-work"],
    },
    "never-run": { functions: ["probe-rules::purge"] },
  },
  runWhenRulesAway: ["probe-rules::read"],
};
const setRules = (value: unknown) =>
  call(configurationSet, { id: RULES_ENTRY, value });

/** The rules' settings as they are before the proof, to put back at the end. */
const storedRules = call(configurationGet, { id: RULES_ENTRY, raw: true }).pipe(
  Effect.map(({ value }) => value ?? {}),
  // No entry yet: the rules worker creates it with its defaults, so the defaults go back.
  Effect.orElseSucceed(() => ({}))
);

/** A process that runs `file` from the repository root, stopped when the scope closes. */
const exited = (child: ChildProcess) =>
  Effect.promise(async () => {
    await once(child, "exit");
  });
const stop = (child: ChildProcess) =>
  Effect.suspend(() => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Effect.void;
    }
    const gone = exited(child);
    child.kill("SIGTERM");
    // A worker that does not leave within its shutdown grace and some is killed.
    return gone.pipe(
      Effect.timeoutOption("15 seconds"),
      Effect.flatMap((left) =>
        Option.isSome(left)
          ? Effect.void
          : Effect.sync(() => child.kill("SIGKILL")).pipe(
              Effect.andThen(exited(child))
            )
      )
    );
  });
const workerProcess = (name: string, file: string, quiet: boolean) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const log = openSync(`/tmp/rules-live-${name}.log`, "a");
      const child = spawn(process.execPath, [file], {
        cwd: ROOT,
        env: quiet ? { ...process.env, OTEL_ENABLED: "false" } : process.env,
        stdio: ["ignore", log, log],
      });
      // The child holds its own copy of the log file.
      closeSync(log);
      return child;
    }),
    stop
  );

/** Run a command to its end; its exit code and what it printed. Killed if the proof stops. */
const command = (program: string, args: readonly string[]) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      spawn(program, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] })
    ),
    (child) =>
      Effect.tryPromise(async () => {
        const [stdout, stderr] = await Promise.all([
          text(child.stdout),
          text(child.stderr),
          once(child, "exit"),
        ]);
        return { code: child.exitCode, stderr, stdout };
      }),
    stop
  );

/** `attempt` until it gives a value, checking every quarter second, at most `within`. */
const answers = <A, E, R>(attempt: Effect.Effect<A, E, R>) =>
  attempt.pipe(Effect.map(Option.some), Effect.orElseSucceed(Option.none<A>));

const waitFor = <A, E, R>(
  label: string,
  attempt: Effect.Effect<Option.Option<A>, E, R>,
  within: Duration.Input = "30 seconds"
) =>
  attempt.pipe(
    Effect.flatMap((seen) =>
      Option.isSome(seen) ? Effect.succeed(seen.value) : Effect.fail("not yet")
    ),
    // Only "not yet" is tried again: any other failure is the proof's, and ends it.
    Effect.retry({
      schedule: Schedule.spaced("250 millis"),
      while: (failure) => failure === "not yet",
    }),
    Effect.timeoutOption(within),
    Effect.tap((seen) =>
      Option.isNone(seen)
        ? check(
            label,
            false,
            `not seen within ${Duration.format(Duration.fromInputUnsafe(within))}`
          )
        : Effect.void
    )
  );

/** A call's outcome: its value, or the code and message of its failure. */
const outcome = <
  A,
  E extends { readonly code?: string; readonly message?: string },
  R,
>(
  effect: Effect.Effect<A, E, R>
) =>
  effect.pipe(
    Effect.match({
      onFailure: (failed) => ({
        code: failed.code ?? "error",
        message: failed.message ?? "",
        ok: false,
      }),
      onSuccess: (value) => ({
        code: "ok",
        message: JSON.stringify(value),
        ok: true,
      }),
    })
  );

// Wide events as the engine stored them: the log records whose body is an event of ours.
const Fields = Schema.Record(Schema.String, Schema.Unknown);
const StoredEvent = Schema.Struct({
  action: Schema.String,
  failure: Schema.optional(Schema.String),
  guard: Schema.optional(Fields),
  iii: Schema.optional(Schema.Struct({ caller: Schema.optional(Fields) })),
  outcome: Schema.optional(Schema.String),
  rules: Schema.optional(Fields),
  traceId: Schema.optional(Schema.String),
});
type Stored = typeof StoredEvent.Type;
const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredEvent)
);

const eventsSince = (since: number) =>
  call(logsList, { limit: 1000, start_time: since }).pipe(
    Effect.map(({ logs }) =>
      logs.flatMap(({ body }) =>
        typeof body === "string" ? Option.toArray(decodeEvent(body)) : []
      )
    )
  );

const callerOf = (event: Stored, field: string) => {
  const value = event.iii?.caller?.[field];
  return typeof value === "string" ? value : "";
};

/** The newest event of `action` that `matches`, printed with the rules' event of the same call. */
const showEvent = (
  since: number,
  action: string,
  matches: (event: Stored) => boolean
) =>
  Effect.gen(function* findAndShow() {
    const seen = yield* waitFor(
      `the wide event of ${action}`,
      eventsSince(since).pipe(
        Effect.map((events) => {
          const found = events.findLast(
            (event) => event.action === action && matches(event)
          );
          return found === undefined
            ? Option.none()
            : Option.some({ events, found });
        })
      )
    );
    if (Option.isNone(seen)) {
      return Option.none<Stored>();
    }
    const { events, found } = seen.value;
    const { failure, guard, iii, outcome: result, traceId } = found;
    yield* say(
      `     event ${action}, trace ${traceId ?? "?"}: ${JSON.stringify({ caller: iii?.caller, failure, guard, outcome: result })}`
    );
    const decided = events.find(
      (event) => event.action === "rules::decide" && event.traceId === traceId
    );
    if (decided !== undefined) {
      yield* say(
        `     event rules::decide, same trace: ${JSON.stringify(decided.rules)}`
      );
    }
    return Option.some(found);
  });

const startWorkers = (quiet: boolean) =>
  Effect.gen(function* start() {
    const rules = yield* workerProcess(
      "rules",
      "workers/rules/src/index.ts",
      quiet
    );
    yield* waitFor("rules answers", answers(call(list, {})));
    yield* setRules(PROOF);
    yield* waitFor(
      "the proof's settings are read",
      call(list, {}).pipe(
        Effect.orElseSucceed(() => ({ rules: [] })),
        Effect.map(({ rules: listed }) =>
          listed
            .find(({ id }) => id === "never-run")
            ?.functions.includes("probe-rules::purge") === true
            ? Option.some(true)
            : Option.none()
        )
      )
    );
    yield* workerProcess("probe", "workers/rules/live/probe.ts", quiet);
    yield* waitFor(
      "signalbox-probe-rules answers",
      answers(call(probePing, { account: "probe-work" }))
    );
    return rules;
  });

const byProgram = (since: number) =>
  Effect.gen(function* outsideProgram() {
    // The repository's own `pnpm call`: a separate process with a name of its own.
    const program = yield* command("pnpm", ["-s", "call", probePurge.id, "{}"]);
    const said =
      program.stderr.split("\n").find((line) => line.includes("denied")) ?? "";
    yield* check(
      "an outside program (pnpm call) is denied",
      program.code !== 0 && said !== "",
      said
    );
    const printed = /trace (?<id>[0-9a-f]{32})/u.exec(program.stderr)?.groups
      ?.id;
    // Found by the trace pnpm call printed, not by its name: a call made in the first moment
    // after a program connects can reach the engine before it is named (caller `{}`, which
    // the rules count as unidentified). The deny holds either way.
    const event = yield* showEvent(
      since,
      probePurge.id,
      (each) => printed !== undefined && each.traceId === printed
    );
    yield* check(
      "its event is in the trace pnpm call printed",
      Option.isSome(event) && event.value.failure === "Denied"
    );
  });

const byWorker = (since: number) =>
  Effect.gen(function* anotherWorker() {
    const relayed = yield* outcome(call(relay, {}));
    yield* check(
      "another worker's function is denied",
      relayed.code === "denied",
      relayed.message
    );
    yield* showEvent(
      since,
      probePurge.id,
      (each) => callerOf(each, "function") === relay.id
    );
  });

const byQueue = (since: number) =>
  Effect.gen(function* queuedDelivery() {
    yield* observe(
      {
        args: { max_retries: 0, topic: TOPIC },
        function_id: "queue::on-message",
      },
      probePurge,
      { id: "probe-rules-queue" }
    );
    yield* call(publish, { data: { account: "probe-work" }, topic: TOPIC });
    const event = yield* showEvent(
      since,
      probePurge.id,
      (each) => callerOf(each, "worker") === "queue"
    );
    yield* check(
      "a queued delivery is denied",
      Option.isSome(event) && event.value.failure === "Denied"
    );
  }).pipe(Effect.scoped);

const byCron = (since: number) =>
  Effect.gen(function* cronTick() {
    yield* observe(
      { args: { expression: "*/2 * * * * *" }, function_id: "cron::on-tick" },
      probePurge,
      { id: "probe-rules-cron", max_fires: 1 }
    );
    const event = yield* showEvent(
      since,
      probePurge.id,
      (each) => callerOf(each, "function") === "cron::on-tick"
    );
    yield* check(
      "a cron tick is denied",
      Option.isSome(event) && event.value.failure === "Denied"
    );
  }).pipe(Effect.scoped);

const byWeb = (since: number, host: string) =>
  Effect.gen(function* webRequest() {
    yield* observe(
      {
        args: { method: "POST", path: "/probe-rules/purge" },
        function_id: "http::on-request",
      },
      probePurge,
      { id: "probe-rules-http" }
    );
    const web = yield* command("ssh", [
      "-o",
      "BatchMode=yes",
      host,
      "curl -s -w '\\n%{http_code}' -X POST -H 'content-type: application/json' -d '{}' http://127.0.0.1:3111/probe-rules/purge",
    ]);
    const lines = web.stdout.trim().split("\n");
    yield* check(
      "a web request is refused, with the reason",
      lines.at(-1) !== "200" && web.stdout.includes("denied"),
      `HTTP ${lines.at(-1) ?? "?"}: ${(lines[0] ?? "").slice(0, 240)}`
    );
    const event = yield* showEvent(
      since,
      probePurge.id,
      (each) => callerOf(each, "worker") === "http"
    );
    yield* check(
      "the web request's event says Denied",
      Option.isSome(event) && event.value.failure === "Denied"
    );
  }).pipe(Effect.scoped);

const agentCall = (session: string, fn: string, account: string) =>
  call(harnessCall, {
    call: {
      arguments: { account },
      function_id: fn,
      id: `probe-${fn}-${account}`,
    },
    session_id: session,
  }).pipe(
    Effect.map(({ content, is_error }) => ({
      failed: is_error,
      text: content.map((block) => block.text ?? "").join(" "),
    }))
  );

/** An agent session that may call probe-rules::*, deleted when the scope closes. */
const agentSession = Effect.acquireRelease(
  Effect.gen(function* openSession() {
    const session = `probe-rules-${Date.now()}`;
    yield* call(harnessSend, {
      message:
        "probe: no model answers this; the calls are made through the harness",
      model: "probe-no-model",
      options: { functions: { allow: ["probe-rules::*"] }, max_turns: 1 },
      provider: "probe-no-provider",
      session_id: session,
    });
    // The session's turn is recorded once the harness has taken the message; until then a call
    // made for it has no policy and is refused.
    yield* waitFor(
      "the agent session takes calls",
      agentCall(session, probeRead.id, "probe-work").pipe(
        Effect.map(({ failed }) => (failed ? Option.none() : Option.some(true)))
      )
    );
    return session;
  }),
  (session) =>
    call(deleteSessionTree, { session_id: session }).pipe(Effect.ignore)
);

const byAgent = (since: number) =>
  Effect.gen(function* agent() {
    // An agent's call through the harness was decided by approval-gate before it was made: the
    // guard still refuses what a rule refuses, and lets through what a rule would only hold.
    const session = yield* agentSession;
    const purge = yield* agentCall(session, probePurge.id, "probe-work");
    yield* check(
      "an agent's call on the never-run list is still denied through the harness",
      purge.failed && purge.text.includes("denied"),
      purge.text.slice(0, 240)
    );
    yield* showEvent(
      since,
      probePurge.id,
      (each) => callerOf(each, "worker") === "harness"
    );
    const send = yield* agentCall(session, probeSend.id, "probe-home");
    yield* check(
      "an agent's send from the held account goes ahead: the gate asked the person before the call",
      !send.failed,
      send.text.slice(0, 240)
    );
    const event = yield* showEvent(
      since,
      probeSend.id,
      (each) => callerOf(each, "worker") === "harness"
    );
    yield* check(
      "its event says the gate decided it",
      Option.isSome(event) &&
        JSON.stringify(event.value.guard?.reason ?? "").includes(
          "approval-gate decided"
        )
    );

    yield* say(
      "\n2. rules::check, as approval-gate asks it for an agent's call"
    );
    const asked = (fn: string, args: Record<string, string>) =>
      call(gatePolicy, { args, function_id: fn, session_id: session });
    const denied = yield* asked(probePurge.id, { account: "probe-work" });
    yield* check(
      "a function on the never-run list is denied, naming the rule",
      denied.decision === "deny" && denied.rule_id === "never-run",
      JSON.stringify(denied)
    );
    const held = yield* asked(probeSend.id, { account: "probe-home" });
    yield* check(
      "a send from the held account needs his approval",
      held.decision === "needs_approval" &&
        held.rule_id === "held-account-writes",
      JSON.stringify(held)
    );
    const read = yield* asked(probeRead.id, { account: "probe-home" });
    yield* check(
      "a function the engine lists as read-only is allowed",
      read.decision === "allow" && read.rule_id === "reads-go-ahead",
      JSON.stringify(read)
    );
  }).pipe(Effect.scoped);

const settingChange = (rulesPid: number | undefined) =>
  Effect.gen(function* changeASetting() {
    const before = yield* outcome(call(probeSend, { account: "probe-home" }));
    yield* check(
      "a worker sending from probe-home is held",
      before.code === "held",
      before.message
    );
    const changedAt = Date.now();
    yield* setRules({
      ...PROOF,
      rules: {
        ...PROOF.rules,
        "held-account-writes": {
          ...PROOF.rules["held-account-writes"],
          heldAccounts: [],
        },
      },
    });
    const after = yield* waitFor(
      "the send goes ahead after the change",
      outcome(call(probeSend, { account: "probe-home" })).pipe(
        Effect.map((sent) => (sent.ok ? Option.some(sent) : Option.none()))
      )
    );
    yield* check(
      "with probe-home no longer held, the same send goes ahead",
      Option.isSome(after),
      `${Date.now() - changedAt} ms after configuration::set, the same rules process (pid ${String(rulesPid)})`
    );
    yield* setRules(PROOF);
    yield* waitFor(
      "probe-home is held again",
      outcome(call(probeSend, { account: "probe-home" })).pipe(
        Effect.map((sent) =>
          sent.code === "held" ? Option.some(sent) : Option.none()
        )
      )
    );
  });

const rulesAway = (since: number, rules: ChildProcess) =>
  Effect.gen(function* stopTheRules() {
    yield* stop(rules);
    const refused = yield* waitFor(
      "a guarded function refuses",
      outcome(call(probeSend, { account: "probe-work" })).pipe(
        Effect.map((sent) =>
          sent.code === "rules_unavailable" ? Option.some(sent) : Option.none()
        )
      )
    );
    yield* check(
      "a guarded function refuses with rules_unavailable",
      Option.isSome(refused),
      Option.isSome(refused) ? refused.value.message : ""
    );
    const loosened = yield* outcome(call(probeRead, { account: "probe-work" }));
    yield* check(
      "probe-rules::read, listed in runWhenRulesAway, runs",
      loosened.ok,
      loosened.message
    );
    yield* showEvent(
      since,
      probeRead.id,
      (each) => each.guard?.away !== undefined
    );
  });

const proof = Effect.gen(function* runTheProof() {
  const since = Date.now();
  const rules = yield* startWorkers(false);
  yield* say(
    "\n1. never-run lists probe-rules::purge: every kind of caller is refused"
  );
  yield* byProgram(since);
  yield* byWorker(since);
  yield* byQueue(since);
  yield* byCron(since);
  const host = process.env.PROBE_SSH ?? "";
  yield* host === ""
    ? say("skip  a web request: PROBE_SSH names no host to send it from")
    : byWeb(since, host);
  yield* byAgent(since);
  yield* say(
    "\n3. a changed setting changes the next decision, without a restart"
  );
  yield* settingChange(rules.pid);
  yield* say("\n4. the rules worker stopped");
  yield* rulesAway(since, rules);
}).pipe(Effect.scoped);

const median = (values: readonly number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

/** How long each of `count` calls one after another takes, in milliseconds. */
const timed = (contract: typeof probeRead, count: number) =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    () =>
      Effect.gen(function* oneCall() {
        const begun = performance.now();
        yield* call(contract, { account: "probe-work" });
        return performance.now() - begun;
      })
  );

// The same probe with and without the guard, called one after another. Both workers run without
// telemetry here, so the measurement floods nobody's logs.
const bench = Effect.gen(function* runTheBench() {
  yield* startWorkers(true);
  yield* timed(probeRead, 20);
  yield* timed(probePing, 20);
  const guarded = yield* timed(probeRead, 300);
  const unguarded = yield* timed(probePing, 300);
  yield* say(
    `300 calls each from this machine: unguarded median ${median(unguarded).toFixed(2)} ms, guarded median ${median(guarded).toFixed(2)} ms, the guard adds ${(median(guarded) - median(unguarded)).toFixed(2)} ms`
  );
}).pipe(Effect.scoped);

// What the proof leaves on the engine, removed: dead-lettered deliveries, and the rules' settings
// put back as they were.
const cleanUp = (stored: unknown) =>
  Effect.gen(function* removeLeftovers() {
    const dead = yield* call(deadLetters, { topic: TOPIC }).pipe(
      Effect.orElseSucceed(() => [])
    );
    yield* Effect.all(
      dead.map(({ id }) =>
        call(discardDeadLetter, { message_id: id, queue: TOPIC }).pipe(
          Effect.ignore
        )
      )
    );
    yield* setRules(stored).pipe(Effect.ignore);
  });

const callers = serve(
  implement(relay, () => call(probePurge, { account: "probe-work" }))
).pipe(
  Layer.provideMerge(
    layer({
      description: "Throwaway callers for the rules' live proof.",
      name: "signalbox-probe-rules-caller",
      telemetry: false,
      version: "0.0.0",
    })
  )
);

await Effect.runPromise(
  Effect.gen(function* runAndPutBack() {
    const stored = yield* storedRules;
    yield* (mode === "bench" ? bench : proof).pipe(
      Effect.catchCause((cause) =>
        check("the run finished", false, String(cause))
      ),
      Effect.ensuring(cleanUp(stored))
    );
  }).pipe(Effect.provide(callers))
);
console.log(
  failures.length === 0
    ? "\nall checks passed"
    : `\n${failures.length} failed: ${failures.join("; ")}`
);
process.exitCode = failures.length === 0 ? 0 : 1;
