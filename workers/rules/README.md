# rules

Rules a person can read, answering continue, deny or hold for a call that is about to run. They are the policy behind two askers:

- **iii's `approval-gate`, for an agent's call.** The gate is the agent harness's pre-call hook: it holds an agent's call in its turn until a person answers, keeps the list of what waits (`approval::list-pending`), and has inline patterns of its own. A call none of its patterns match it asks `rules::check` (its `policy` setting), and holds it when the answer is `needs_approval`. The `policy` setting is in the fork of `approval-gate` offered upstream ([`docs/upstream.md`](../../docs/upstream.md)).
- **The guard, for every other caller.** A function served with [`iii-effect`](../../packages/iii-effect/README.md#guard)'s `guard()` asks `rules::decide` before its handler runs when the call does not come from an agent: another worker, a queued delivery, a `cron` tick, a web request, a program. It is off unless a worker provides `guard()`. A call from the agent harness is the gate's; the guard lets it through without asking again (`decidedByGate`).

## The rules

Each rule is one file in `src/rules/`: a sentence, the functions it looks at, its own settings, examples that run as its tests, and an answer for one call. A rule answers `continue`, `deny`, `hold`, or `skip` when the call is not its business.

| Rule | Its sentence | Its settings |
| --- | --- | --- |
| `never-run` | Nobody may run the functions on this list, whoever asks. | `functions`: the list. Empty by default. |
| `held-account-writes` | Reading an open account goes ahead; sending, changing or deleting in a held account is stopped for a person, whoever asks. It only sees calls whose function says which account it uses and whether it reads or writes. | `openAccounts`, `heldAccounts`: account names exactly as the app names them, empty by default. `functions`: which functions it checks, `mail::*` by default. |
| `reads-go-ahead` | Anything that only reads goes ahead, whoever asks. | `functions`: which functions it lets through when they only read, every one (`*`) by default. |

Whether a call only reads is the function's own word: its contract's `readOnly`. The guard reads it from the contract; `rules::check` reads it from the engine, where `iii-effect` registers it as `read_only` metadata. A function that does not say it only reads counts as a write. The account is the call's `account` argument, where the function has one; a call that leaves it out (the service's default account) carries no account, and `held-account-writes` cannot see it.

`rules::list` gives each rule's sentence with its examples, so a person can check that the rule means what it says. Each example states what happens to the call with the other settings at their defaults.

How the answers combine:

1. Every rule whose `functions` match the call is asked, unless its `mode` is `off`.
2. The strictest answer of the rules that are `on` wins: any `deny`, otherwise any `hold`, otherwise `continue` if one said so. Order plays no part, and no rule can lift another rule's deny or hold. An exception belongs inside the rule that holds, as one of its settings.
3. When every rule skipped or none looks at the function, the default for that kind of caller decides (`whenNoRuleApplies`). For the gate, the caller is always an agent.
4. A rule in `watch` mode is asked and its answer recorded (`evaluated: ["never-run:deny (watch only)"]`), but it changes nothing. A new rule whose defaults would act on something should start there.
5. A rule that fails to answer counts as a deny, so the call does not run on a guess; the reason says it failed and to try again, and does not quote its sentence.

A rule protects something without asking who calls: every write to a held account stops, whether an agent or a timer makes it. Who is asking matters only to the defaults, and the defaults are not a protection: a program picks its own name when it connects, and a call that passes through another worker counts as that worker.

## Where this sits beside iii's own layers

- **`iii-permissions.yaml`**, in every worker, is the author's posture for agents: which functions an agent may call, may not, or only with approval. It is fixed per worker. These rules are a person's, for one deployment, changed in settings.
- **The agent harness's function lists** decide what an agent session may call at all. They come before the gate.
- **`approval-gate`** decides an agent's call in this order: its human-only floor, its `never` and `always_ask` lists (in the fork: no mode lifts them), the session's mode and grants, its inline patterns, then these rules through `rules::check`. A hold waits in the agent's turn and shows wherever its pending list is shown.
- **The guard** covers what the gate cannot see. It holds nothing: with no turn to wait in, a held call is refused and says a person is needed.

## Functions

| Function | Input | Returns |
| --- | --- | --- |
| `rules::check` | `{ function_id, namespace?, session_id, args }`, as approval-gate sends it, arguments redacted | `{ decision: allow \| deny \| needs_approval, reason?, rule_id? }` |
| `rules::decide` | `{ function, input, caller: { worker?, function?, observer? }, facts: { effect?, account? }, metadata? }` | `{ decision, reason, rule?, sentence?, evaluated }` |
| `rules::list` | `{}` | `{ mode, rules: [{ id, sentence, examples, function, functions, mode }], whenNoRuleApplies, runWhenRulesAway }` |
| `rules::never-run`, `rules::held-account-writes`, `rules::reads-go-ahead` | the call as the rules saw it, with its caller's kind | `{ answer, reason }` |

`rules::decide` is iii-effect's `decide` contract; the guard is its caller. Until this worker has read its stored settings once since it started, `rules::decide` and `rules::check` fail with `RulesNotReady` instead of answering on their defaults, which are looser than what a person set: the guard treats that as the rules being away, and the gate denies the call. Each rule is a function of this worker, asked in-process; each has its own wide event in the same trace.

## Settings

Entry `rules` in iii's configuration worker (under Compose, `default-rules`). Change it with `configuration::set`; the next decision uses it, without a restart. Nothing personal has a default: account names and lists are set on the engine.

| Setting | Default | What it does |
| --- | --- | --- |
| `mode` | `on` | `on`: the rules decide. `watch`: every call continues and the reason says what would have happened. `off`: every call continues, no rule is asked. In every mode, while the rules are not running, the guard runs only `runWhenRulesAway`, and the gate denies what it would have asked. |
| `decidedByGate` | `harness` | The programs whose calls approval-gate decides before they are made. The guard lets their calls through without asking. |
| `callerKinds` | `harness`, `mcp-server`, and any worker calling from `door::mcp` (what the door forwards for an MCP host): agent. `http`: web. `queue`, `cron`, and `iii-engine` calling from `cron::*`: schedule. `iii-workers-call-*`: program. | Which kind each caller name is, first match first. A name no line matches is `unknown`; a call with no caller name is `unidentified`. |
| `whenNoRuleApplies` | agent: `hold`. unidentified: `deny` (try again). unknown, worker, automation, schedule, web, program: `continue`. | The answer when no rule answers, per kind of caller. Workers have plain names that no line can name all of, so an unknown caller is taken for another worker. |
| `runWhenRulesAway` | `[]` | Functions the guard still runs, with no rule asked, while this worker is stopped, starting, or not answering. The guard reads this list itself, from this entry. It overrides `never-run` while the rules are away, so list exact names. |
| `rules` | each rule's own | `rules["<id>"].mode` (`on`, `watch`, `off`) and `functions`, plus the rule's own settings. |

```json
{
  "id": "rules",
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
2. A file in `src/rules/` declares it with `defineRule`: the sentence, the functions it looks at by default, its settings (each with a default and a description), examples a person can check against the sentence, and `decide`. It is added to `src/rules/index.ts`, to `RULES` in `src/evaluate.ts` and to `src/settings.ts`.
3. Its examples run as tests (`tests/rules.test.ts`). The worker is put on the engine as every worker is; a new rule is a restart of this worker, and while it restarts the guard refuses except for `runWhenRulesAway`, and the gate denies what it would have asked.

## Permissions

Agents may call `rules::list`, `rules::check`, `rules::decide` and the rules: none of them runs anything. Agents may not call `rules::on-config-change` or change this worker's settings entry; the gate's `never` list keeps agents out of `configuration::*`.

## Observability

Each decision is one wide event: `action: "rules::decide"` in the trace of the guarded call, or `action: "rules::check"` with the agent's session. They carry `rules.{function, caller or session, facts, mode, decision, rule, reason, evaluated}`, never the call's input, arguments or metadata. The guarded function's own event carries `guard.{decision, rule, reason, evaluated, ms}`.

## What proves it

- Tests: `tests/rules.test.ts` (every rule's examples, the combining, the defaults, watch and off, a failing rule, refusing before the settings are read, `rules::check` with the engine's read-only mark, the harness's calls left to the gate) and `packages/iii-effect/tests/guard.test.ts` (the guard, the redaction, the away and unreadable cases).
- On the engine: `live/guard.ts` starts this worker and a throwaway guarded worker and shows, each with its wide events:
  - `never-run` refuses a program, another worker, a queued delivery, a cron tick and a web request;
  - the guard lets an agent's call through the harness to the gate;
  - `rules::check` denies, holds and allows as the gate would ask it;
  - a changed setting changes the next decision without a restart;
  - with this worker stopped, a guarded function refuses while one in `runWhenRulesAway` runs.

  `live/guard.ts bench` measures the cost per call. The script puts the rules' settings back as they were when it ends.
