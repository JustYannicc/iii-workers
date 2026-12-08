# signalbox-rules

Rules a person can read, answering continue, deny or hold before a guarded function runs. Every function served with [`iii-effect`](../../packages/iii-effect/README.md#guard)'s `guard()` asks `rules::decide` before its handler runs, whoever calls it: a program, another worker, a queued delivery, a cron tick, a web request or an agent.

## The rules

Each rule is one file in `src/rules/`: a sentence, the functions it looks at, its own settings, examples that run as its tests, and an answer for one call. A rule answers `continue`, `deny`, `hold`, or `skip` when the call is not its business.

| Rule | Its sentence | Its settings |
| --- | --- | --- |
| `never-run` | Nobody may run the functions on this list, whoever asks. | `functions`: the list. Empty by default. |
| `held-account-writes` | Reading an open account goes ahead; sending, changing or deleting in a held account is stopped for a person, whoever asks. It only sees calls whose function says which account it uses and whether it reads or writes. | `openAccounts`, `heldAccounts`: account names exactly as the app names them, empty by default. `functions`: which functions it checks, `mail::*` by default. |

`rules::list` gives each rule's sentence with its examples, so a person can check that the rule means what it says. Each example states what happens to the call with the other settings at their defaults.

How the answers combine:

1. Every rule whose `functions` match the call is asked, unless its `mode` is `off`.
2. The strictest answer of the rules that are `on` wins: any `deny`, otherwise any `hold`, otherwise `continue` if one said so. Order plays no part, and no rule can lift another rule's deny or hold. An exception belongs inside the rule that holds, as one of its settings.
3. When every rule skipped or none looks at the function, the default for that kind of caller decides (`whenNoRuleApplies`).
4. A rule in `watch` mode is asked and its answer recorded (`evaluated: ["never-run:deny (watch only)"]`), but it changes nothing. A new rule whose defaults would act on something should start there.
5. A rule that fails to answer counts as a deny, so the call does not run on a guess; the reason says it failed and to try again, and does not quote its sentence.

A rule protects something without asking who calls: every write to a held account stops, whether an agent or a timer makes it. Who is asking matters only to the defaults, and the defaults are not a protection: a program picks its own name when it connects, and a call that passes through another of our apps counts as that app. What keeps an agent away from a function is a rule, or the agent harness's own function lists.

## Where this sits beside iii's own layers

- **`iii-permissions.yaml`**, in every worker, is the author's posture for agents: which functions an agent may call, may not, or only with approval. It is fixed per worker. These rules are a person's, for one deployment, changed in settings.
- **The agent harness's function lists** decide what an agent session may call at all. They come before any rule.
- **iii's `approval-gate`** holds an agent's call in its turn until a person answers, keeps the queue of what waits (`approval::list-pending`), and decides by an inline list of patterns. Its spec has it ask a separate policy function (`policy::check_permissions`), which the shipped worker does not; with that consult back, these rules are meant to be its policy for agents, so an agent's call is decided once and held by the gate (see `docs/upstream.md`).
- **The guard** (`guard()` in `iii-effect`) asks these rules for every caller of a function that opts in, which is what the gate cannot see: another worker, a queued delivery, a `cron` tick, a web request, a program.

Until the gate asks a policy function, a deployment that installs `approval-gate` runs it in mode `full` beside the guard, or the same agent call is decided twice. The guard asks after the gate: a call a person approved in the gate would be refused if a rule here holds it.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `rules::decide` | `{ function, input, caller: { worker?, function?, observer? }, facts: { effect?, account? }, metadata? }` | `{ decision, reason, rule?, sentence?, evaluated }` |
| `rules::list` | `{}` | `{ mode, rules: [{ id, sentence, function, functions, mode }], whenNoRuleApplies, runWhenRulesAway }` |
| `rules::never-run`, `rules::held-account-writes` | the call as `rules::decide` saw it, with its caller's kind | `{ answer, reason }` |

`rules::decide` is iii-effect's `decide` contract; the guard is its caller. Until this worker has read its stored settings once since it started, `rules::decide` fails with `RulesNotReady` instead of answering on its defaults, which are looser than what a person set; the guard treats that as the rules being away. Each rule is a function of this worker, so `rules::decide` asks it in-process; each has its own wide event in the same trace. A rule reads the settings itself, so a change that lands while one call is being decided can reach some of its rules and not others.

## Settings

Entry `signalbox-rules` in iii's configuration worker. Change it with `configuration::set` (or the engine's `config/signalbox-rules.yaml`); the next decision uses it, without a restart. The configuration worker checks every change against the schema. Nothing personal has a default: account names and lists are set on the engine.

| Setting | Default | What it does |
| --- | --- | --- |
| `mode` | `on` | `on`: the rules decide. `watch`: every call continues and the reason says what would have happened. `off`: every call continues, no rule is asked. In every mode, while the rules are not running, only `runWhenRulesAway` runs. |
| `callerKinds` | `harness`, `mcp-server`, and any worker calling from `door::mcp` (what the door forwards for an MCP host): agent. `http`: web. `queue`, `cron`, and `iii-engine` calling from `cron::*`: schedule. `signalbox-*`: worker. `iii-workers-call-*`: program. | Which kind each caller name is, first match first. A name no line matches is `unknown`; a call with no caller name is `unidentified`. |
| `whenNoRuleApplies` | agent: `hold`. unknown: `hold`. unidentified: `deny` (try again). automation, schedule, web, program, worker: `continue`. | The answer when no rule answers, per kind of caller. |
| `runWhenRulesAway` | `[]` | Functions that still run, with no rule asked, while this worker is stopped, starting, or not answering. The guard reads this list itself, from this entry. It overrides `never-run` while the rules are away, so list exact names. |
| `rules` | each rule's own | `rules["<id>"].mode` (`on`, `watch`, `off`) and `functions`, plus the rule's own settings. |

```json
{
  "id": "signalbox-rules",
  "value": {
    "rules": {
      "never-run": { "functions": ["mail::purge"] },
      "held-account-writes": {
        "openAccounts": ["work"],
        "heldAccounts": ["home"]
      }
    },
    "runWhenRulesAway": ["mail::read"]
  }
}
```

## A new rule

1. A person says it in a sentence.
2. A file in `src/rules/` declares it with `defineRule`: the sentence, the functions it looks at by default, its settings (each with a default and a description), examples a person can check against the sentence, and `decide`. It is added to `src/rules/index.ts`, to `RULES` in `src/decide.ts` and to `src/settings.ts`.
3. Its examples run as tests (`tests/rules.test.ts`). The worker is put on the engine as every worker is; a new rule is a restart of this worker, and while it restarts every guarded function refuses except those in `runWhenRulesAway`.

## Permissions

Agents may call `rules::list`, `rules::decide` and the rules: none of them runs anything. Agents may not call `signalbox-rules::on-config-change` or change this worker's settings entry: what keeps them out of `configuration::*` is the agent harness's function lists, not this worker.

## Observability

Each decision is one wide event (`action: "rules::decide"`) with `rules.{function, caller (with its kind), facts, mode, decision, rule, reason, evaluated}`, in the trace of the guarded call; the guarded function's own event carries `guard.{decision, rule, reason, evaluated, ms}`. Neither carries the call's input or metadata.

## What proves it

- Tests: `tests/rules.test.ts` (every rule's examples, the combining, the defaults, watch and off, a failing rule, refusing before the settings are read) and `packages/iii-effect/tests/guard.test.ts` (the guard, the redaction, the away and unreadable cases).
- On the engine: `live/guard.ts` starts this worker and a throwaway guarded worker and shows, each with its wide events, that `never-run` refuses a program, another worker, a queued delivery, a cron tick, a web request and an agent's call through the harness; that `held-account-writes` lets an agent read the open account and holds a send from the held one; that a changed setting changes the next decision without a restart; and that with this worker stopped a guarded function refuses while one in `runWhenRulesAway` runs. `live/guard.ts bench` measures the cost per call. The script puts the rules' settings back as they were when it ends.
