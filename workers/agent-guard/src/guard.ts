// The guard: the harness asks it before every function an agent calls, in every session. In mode
// `list` it denies a function on its list; in mode `default_deny` it also denies every function
// nobody classified for agents (src/decide.ts). It reads the function's id and namespaces, and of
// the call's arguments only `session_id` and `attachment_id` (src/own-session.ts), and whose chat and
// turn it is, as the harness says it (src/person-chats.ts): the hook is registered asking for those fields, so nothing else of a call's arguments reaches this worker.
import { Clock, Duration, Effect, Layer, Option, Ref } from "effect";
import type { Schema } from "effect";
import { EvlogLogger, implement, knownCaller, observe } from "iii-effect";

import type { ClassesRef } from "./classes.ts";
import { preCall, status } from "./contracts.ts";
import { decide, decideRegistered } from "./decide.ts";
import type { Basis, Known, Verdict } from "./decide.ts";
import { gateAnswer, PAGE_SESSION } from "./gate.ts";
import { firstMatch, inventoryMatcher } from "./globs.ts";
import { isNamed } from "./limited-harnesses.ts";
import type { Asked, AskedBy } from "./limited-harnesses.ts";
import { markOfFunction } from "./marks.ts";
import { activeServers } from "./mcp-names.ts";
import { holdsFile, otherSession, scopeOf, unchecked } from "./own-session.ts";
import type { CallArguments } from "./own-session.ts";
import { originOf, UNSAID } from "./person-chats.ts";
import type { Origin } from "./person-chats.ts";
import { admit } from "./rates.ts";
import type { RegistryRef } from "./registry.ts";
import { settings } from "./settings.ts";
import { gateStanding, HARNESS, hooksNow } from "./standing.ts";

/** What the guard knows now: its settings, the engine's functions and the person's choices. */
export const knownNow = (registry: RegistryRef, classes: ClassesRef) =>
  Effect.gen(function* known() {
    const current = yield* settings.get;
    const choices = yield* Ref.get(classes);
    return {
      asks: current.asks,
      classes: choices.functions,
      heldServers: activeServers(choices.servers?.keys() ?? [], current),
      deny: current.deny,
      limitedNever: current.limitedNever,
      limitedToTurns: current.limitedToTurns,
      mode: current.mode,
      personAnyHarness: current.personAnyHarness,
      personChats: current.personChats,
      personHarnesses: current.personHarnesses,
      personTurns: current.personTurns,
      reads: current.reads,
      registry: yield* Ref.get(registry),
      reviewedWorkers: current.reviewedWorkers,
      unlimitedHarnesses: current.unlimitedHarnesses,
    } satisfies Known;
  });

const FOR_THE_PERSON =
  "Ask the person to do it, or use a function made for it.";

export const GATE_AWAY =
  "The approval gate is away. Nothing ran. Try again in a minute.";

/** What an agent is told for each reason a call is refused: the function, and whose it is. */
const REFUSED: Readonly<
  Record<Basis, (id: string, by: string, matched: string) => string>
> = {
  called_by: (id, by) =>
    `${id}${by} is not for agents: its worker says who calls it, and asks no one's approval (agent-guard). ${FOR_THE_PERSON}`,
  harness_never: (id) =>
    `${id} did not run. It is not for agents in this kind of chat (agent-guard). Tell the person at once and don't look for another way: they can do it themselves.`,
  harness_turn: (id) =>
    `${id} did not run. In this kind of chat it runs only in a turn the person started, and something else began or joined this one (agent-guard). Tell the person at once and don't look for another way: their next message here makes it possible again.`,
  definition: (id, by) =>
    `${id}${by} is never for agents on this engine (agent-guard). ${FOR_THE_PERSON}`,
  list: (id, _by, matched) =>
    `${id} is not for agents on this engine (agent-guard: ${matched}). ${FOR_THE_PERSON}`,
  not_registered: (id) =>
    `${id} is not a function agent-guard knows on this engine, so it is refused. Check the id with engine::functions::list.`,
  not_persons_chat: (id, by) =>
    `${id}${by} did not run. It is only for chats the person started, in the harnesses this engine names for it, and this call is not known to come from one (agent-guard). Tell the person at once and don't look for another way: they can do it themselves, or ask for it in a chat they start.`,
  not_persons_turn: (id, by) =>
    `${id}${by} did not run. This chat can't do that now, because something in this turn came from outside (agent-guard). Tell the person at once and don't look for another way: their next message here makes it possible again.`,
  person: (id, by) =>
    `${id}${by} is never for agents on this engine (agent-guard). ${FOR_THE_PERSON}`,
  persons_chat: (id, by) => `${id}${by} is refused (agent-guard).`,
  reviewed_mark: (id, by) => `${id}${by} is refused (agent-guard).`,
  reviewed_unmarked: (id, by) =>
    `${id}${by} is a write without a mark saying who it reaches, so it is not for agents. ${FOR_THE_PERSON}`,
  starting: (id) =>
    `${id} is refused while agent-guard is still reading the engine's functions. Try again shortly.`,
  unclassified: (id, by) =>
    `${id}${by} is not open to agents now (agent-guard). The person decides with agent-guard::classify; nothing ran.`,
};

/**
 * Why a session read `ownSessionReads` names is refused, or undefined when it reads the calling
 * session's own or the setting does not name it. Only a call that would go on is asked about: it
 * never lets on a call the other rules refuse. A file Session Manager cannot be asked about is
 * refused.
 */
const sessionRefusal = (
  functionId: string,
  caller: string | undefined,
  args: CallArguments | undefined,
  verdict: Verdict
) =>
  Effect.gen(function* own() {
    const { ownSessionReads } = yield* settings.get;
    if (
      verdict.decision !== "continue" ||
      !ownSessionReads.some((id) => id === functionId)
    ) {
      return;
    }
    const scope = scopeOf(functionId, caller, args);
    let refused: string | undefined;
    if (scope.kind === "other") {
      refused = otherSession(functionId);
    } else if (scope.kind === "file") {
      refused = yield* holdsFile(scope.session, scope.file).pipe(
        Effect.map((held) => (held ? undefined : otherSession(functionId))),
        Effect.orElseSucceed(() => unchecked(functionId))
      );
    }
    const log = yield* EvlogLogger;
    log.set({
      guard: { own_session: refused === undefined ? "own" : "refused" },
    });
    return refused;
  });

/**
 * Whether a call that would go on needs approval-gate while the gate is away (src/standing.ts): one
 * that asks, and with `changesNeedGate` every change.
 */
const lacksGate = (verdict: Verdict) =>
  Effect.gen(function* lacks() {
    const { changesNeedGate } = yield* settings.get;
    if (
      verdict.decision === "deny" ||
      !(verdict.asks || (changesNeedGate && verdict.changes))
    ) {
      return false;
    }
    const gate = yield* gateStanding;
    const log = yield* EvlogLogger;
    log.set({ guard: { gate } });
    return gate !== "standing";
  });

/** What decides by where the call comes from: the wide event says what the harness said of it. */
const BY_ORIGIN: ReadonlySet<Basis> = new Set([
  "harness_never",
  "harness_turn",
  "persons_chat",
  "not_persons_chat",
  "not_persons_turn",
]);

/**
 * How long the engine may take to say who called, of the eight seconds the harness gives the hook:
 * asked once per connection, before the question whether the gate stands (src/standing.ts).
 */
const CALLER_WITHIN = Duration.seconds(1);

/** Who asks, as the engine has it: the harness itself, another worker, or not known in time. */
const whoAsks = knownCaller.pipe(
  Effect.map(({ name, recognition }): AskedBy => {
    if (recognition === "console") {
      return "other";
    }
    if (recognition !== "recognised" || name === undefined) {
      return "unknown";
    }
    return name === HARNESS ? "harness" : "other";
  }),
  // Inside the hook's own time, so the agent hears a reason and not that the hook was late.
  Effect.timeoutOption(CALLER_WITHIN),
  Effect.map(Option.getOrElse((): AskedBy => "unknown"))
);

/** Whether the harness itself asks. Not known in time is no. */
const asksAsHarness = whoAsks.pipe(Effect.map((by) => by === "harness"));

/**
 * Who asks and what they say of where the call comes from, asked only for a function whose verdict
 * hangs on it: the guard takes this from the harness's own call.
 */
const askedFrom = (
  known: Known,
  functionId: string,
  namespace: string | undefined,
  said: () => Origin
): Effect.Effect<Asked> => {
  const isForPersons = [...known.personChats, ...known.personTurns].some(
    (entry) => entry === functionId || entry.endsWith(`/${functionId}`)
  );
  // A call that names no namespace may reach each one the function is registered in.
  const namespaces = [
    namespace,
    ...[...(known.registry?.values() ?? [])].flatMap((fn) =>
      fn.function_id === functionId ? [fn.namespace] : []
    ),
  ];
  // Where no list names it, nothing hangs on who asks.
  return isForPersons || isNamed(known, functionId, namespaces)
    ? whoAsks.pipe(
        Effect.map((by) => ({ by, from: by === "harness" ? said() : UNSAID }))
      )
    : Effect.succeed({ by: "unknown", from: UNSAID });
};

const noteOrigin = ({ basis }: Verdict, from: Origin) =>
  Effect.gen(function* note() {
    if (BY_ORIGIN.has(basis)) {
      const log = yield* EvlogLogger;
      log.set({ guard: { from } });
    }
  });

/**
 * Whether the harness asks about a held call once more, as it runs. A limit counted it when it was
 * held: a yes given since must not meet the limit the call already took.
 */
const isSecondLook = (resumeAfter: Schema.Json | undefined) =>
  Effect.gen(function* second() {
    const again = resumeAfter !== undefined && (yield* asksAsHarness);
    if (again) {
      const log = yield* EvlogLogger;
      log.set({ guard: { again } });
    }
    return again;
  });

const reasonOf = (functionId: string, verdict: Verdict): string =>
  verdict.decision === "continue"
    ? ""
    : REFUSED[verdict.basis](
        functionId,
        verdict.worker === undefined ? "" : ` of ${verdict.worker}`,
        verdict.matched ?? "list"
      );

/**
 * What makes a call that would go on need a read-only mark, if anything: the `reads` entry for every
 * account of a service that opened it, or the `readOnlyOnly` glob that names it. What the person or
 * the definition said `asks` of needs none: it gets this far only while the gate holds the call for
 * the person, or by their "Approve always" for it in this chat.
 */
export const markRule = (
  verdict: Extract<Verdict, { readonly decision: "continue" }>,
  readOnlyOnly: readonly string[],
  functionId: string,
  namespace: string | undefined
): string | undefined => {
  if (verdict.onlyMarked !== undefined) {
    return verdict.onlyMarked;
  }
  return verdict.asksByName === true
    ? undefined
    : firstMatch(readOnlyOnly, functionId, namespace);
};

const gateRefusal = (functionId: string, answer: false | "earlier") =>
  answer === "earlier"
    ? "This server asks each time, so an earlier yes for the chat doesn't count."
    : `${functionId} may be used by agents only with the person's approval of each call, and approval-gate would not hold it now, so it is refused.`;

export const preCallLive = (registry: RegistryRef, classes: ClassesRef) =>
  implement(
    preCall,
    ({ by_person, call: request, harness, resume_after, session_id }) =>
      Effect.gen(function* guard() {
        const log = yield* EvlogLogger;
        const loaded = yield* settings.loaded;
        const known = yield* knownNow(registry, classes);
        const namespace =
          request.namespace ?? request.implicit_namespace ?? undefined;
        const asked = yield* askedFrom(
          known,
          request.function_id,
          namespace,
          () => originOf(harness, by_person)
        );
        const { from } = asked;
        const verdict: Verdict = loaded
          ? decide(known, {
              asked,
              from,
              functionId: request.function_id,
              namespace,
            })
          : { basis: "starting", decision: "deny" };
        yield* noteOrigin(verdict, from);
        // A session read kept to its own session: another session's is refused (src/own-session.ts).
        const elsewhere = yield* sessionRefusal(
          request.function_id,
          session_id,
          request.arguments,
          verdict
        );
        if (elsewhere !== undefined) {
          log.set({
            guard: {
              decision: "deny",
              function: request.function_id,
              mode: known.mode,
            },
          });
          return { decision: "deny" as const, reason: elsewhere };
        }
        if (yield* lacksGate(verdict)) {
          log.set({
            guard: {
              basis: verdict.basis,
              decision: "deny",
              function: request.function_id,
              mode: known.mode,
            },
          });
          return { decision: "deny" as const, reason: GATE_AWAY };
        }
        // A function classified `asks` goes on only while the gate holds it for the person, or while
        // they approved it for this chat.
        const answer =
          verdict.decision === "continue" && verdict.asks
            ? yield* gateAnswer(
                request.function_id,
                {
                  eachTime: verdict.eachTime === true,
                  implicit: request.implicit_namespace ?? undefined,
                  namespace: request.namespace ?? undefined,
                },
                session_id ?? PAGE_SESSION
              )
            : true;
        const held = answer === true;
        log.set({
          guard: {
            basis: verdict.basis,
            decision: held ? verdict.decision : "deny",
            function: request.function_id,
            mode: known.mode,
          },
        });
        if (verdict.decision === "deny" && verdict.matched !== undefined) {
          log.set({ guard: { matched: verdict.matched } });
        }
        if (!held) {
          log.set({ guard: { gate_holds: false } });
        }
        if (session_id !== undefined) {
          log.set({ guard: { session: session_id } });
        }
        if (!held) {
          return {
            decision: "deny" as const,
            reason: gateRefusal(request.function_id, answer),
          };
        }
        if (verdict.decision === "deny") {
          return {
            decision: "deny" as const,
            reason: reasonOf(request.function_id, verdict),
          };
        }
        // A function judged by its mark (an MCP server's tools): open only when it says it reads,
        // as the engine has it now. In mode default_deny this only ever refuses.
        const { rateLimits, readOnlyOnly, trustedMcpServers } =
          yield* settings.get;
        // A call that would go on counts against its limit, if one names it (src/rates.ts). A count
        // that cannot be read refuses the call.
        const admitted = Effect.gen(function* count() {
          if (yield* isSecondLook(resume_after)) {
            return { decision: "continue" as const };
          }
          const now = new Date(yield* Clock.currentTimeMillis);
          const why = yield* admit(
            rateLimits,
            request.function_id,
            namespace,
            now
          ).pipe(
            Effect.catch(() =>
              Effect.succeed(
                `${request.function_id} is refused: agent-guard could not read how often agents called it (rateLimits), and refuses until it can.`
              )
            )
          );
          if (why === undefined) {
            return { decision: "continue" as const };
          }
          log.set({ guard: { decision: "deny", rate_limited: true } });
          return { decision: "deny" as const, reason: why };
        });
        const byMark = markRule(
          verdict,
          readOnlyOnly,
          request.function_id,
          namespace
        );
        if (byMark === undefined) {
          return yield* admitted;
        }
        const mark = yield* markOfFunction(
          request.function_id,
          namespace,
          trustedMcpServers,
          verdict.onlyMarked !== undefined
        );
        log.set({ guard: { mark: mark.kind, matched: byMark } });
        if (mark.kind === "read-only") {
          return yield* admitted;
        }
        log.set({ guard: { decision: "deny" } });
        return {
          decision: "deny" as const,
          reason: `${request.function_id} is not for agents on this engine (agent-guard: ${byMark} is open only when marked read-only, and ${mark.why}). ${FOR_THE_PERSON}`,
        };
      })
  );

/**
 * How many registered functions the deny list does not name and nobody classified: those an agent
 * cannot call in mode default_deny until the person decides, counted in either mode.
 */
export const unclassifiedCount = (known: Known): number => {
  if (known.registry === undefined) {
    return 0;
  }
  const match = inventoryMatcher(known.deny);
  let count = 0;
  for (const fn of known.registry.values()) {
    if (
      match(fn.function_id, fn.namespace) === undefined &&
      decideRegistered(known, fn).basis === "unclassified"
    ) {
      count += 1;
    }
  }
  return count;
};

/**
 * Whether the hook is in place, as the engine has it now: a flag set at start would still say
 * yes after the observer was disposed or refused. Reported falsy when the engine cannot say.
 */
export const statusLive = (
  registered: Ref.Ref<boolean>,
  registry: RegistryRef,
  classes: ClassesRef
) =>
  implement(status, () =>
    Effect.gen(function* report() {
      const known = yield* knownNow(registry, classes);
      const {
        changesNeedGate,
        limitedNever,
        limitedToTurns,
        ownSessionReads,
        personAnyHarness,
        personChats,
        personHarnesses,
        personTurns,
        readOnlyOnly,
        trustedMcpServers,
        unlimitedHarnesses,
      } = yield* settings.get;
      const observers = yield* hooksNow.pipe(
        Effect.map(
          (all) =>
            all.filter(
              (o) => o.state === "active" && o.target.function_id === preCall.id
            ).length
        ),
        Effect.orElseSucceed(() => 0)
      );
      return {
        changesNeedGate,
        deny: [...known.deny],
        gate: yield* gateStanding,
        held_servers: [...known.heldServers].toSorted(),
        hooked: observers === 1 && (yield* Ref.get(registered)),
        limitedNever: [...limitedNever],
        limitedToTurns: [...limitedToTurns],
        mode: known.mode,
        observers,
        readOnlyOnly: [...readOnlyOnly],
        trustedMcpServers: [...trustedMcpServers],
        ownSessionReads: [...ownSessionReads],
        personAnyHarness: [...personAnyHarness],
        personChats: [...personChats],
        personHarnesses: [...personHarnesses],
        personTurns: [...personTurns],
        registry_loaded: known.registry !== undefined,
        unclassified: unclassifiedCount(known),
        unlimitedHarnesses: [...unlimitedHarnesses],
      };
    })
  );

/**
 * The hook, for every session and every function: the list is read at each call, so a change to
 * it applies to the next call. If the guard does not answer in time the harness refuses the call
 * (`fail_closed`). If the guard is not running, the harness has no hook to ask and lets calls
 * through: run it under a supervisor that restarts it, and check `agent-guard::status`.
 */
export const hook = (hooked: Ref.Ref<boolean>) =>
  Layer.effectDiscard(
    Effect.gen(function* register() {
      yield* observe(
        {
          args: {
            functions: ["*"],
            input: [
              "call.function_id",
              "call.namespace",
              "call.implicit_namespace",
              // For keeping a session's reads to that session, and nothing else of the arguments.
              "call.arguments.session_id",
              "call.arguments.attachment_id",
              // Whose chat and whose turn it is (src/person-chats.ts). An older harness has neither.
              "harness",
              "by_person",
              // There when a held call is looked at again as it runs.
              "resume_after",
            ],
            on_error: "fail_closed",
            // Before any other pre-call hook, so a deny here is not preceded by a rewrite.
            priority: -1000,
            // All it may wait for one after the other: who calls, whether the gate stands, whether it holds.
            timeout_ms: 8000,
          },
          function_id: "harness::hook::on-pre-call",
        },
        preCall,
        { id: "agent-guard-pre-call" }
      );
      yield* Ref.set(hooked, true);
    })
  );
