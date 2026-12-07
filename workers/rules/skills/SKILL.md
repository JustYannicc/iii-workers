---
name: signalbox-rules
description: >-
  Rules a person reads in one sentence each, which every guarded function asks before it runs; read it to find out why a call was denied or held, or what the rules would say about a call.
---

# signalbox-rules

Every function served with iii-effect's guard asks `rules::decide` before it runs, whoever calls it: an agent, another worker, a cron tick, a queued delivery, a web request or a program. Each rule is a function with a sentence a person wrote, the functions it looks at, and its parameters as settings; it answers continue, deny, hold, or skip when the call is not its business. The strictest answer wins (one deny stops the call, otherwise one hold), and when no rule answers, a default for the kind of caller decides: agents and unknown callers are held, a caller with no name yet is told to try again, the rest continue.

A refused call fails with code `denied`, `held` or `rules_unavailable`. Its message names the rule and its sentence when a rule decided, or the default that did. A held call is refused for now: nothing waits for a person's answer yet. `rules_unavailable` means this worker is not running, is starting, or answered something unreadable.

## When to Use

- A call failed with `denied` or `held` and you need to know which rule stopped it and what it says.
- You want to know which rules exist and what each one looks at, before acting.
- A guarded function failed with `rules_unavailable`: this worker is not running.

## Boundaries

- Do not try another route to the same effect after a deny or a hold: the rules do not ask who is calling for what they protect. Tell the person what was refused and why. Try again only when the reason says to (a caller not named yet, a rule that failed to answer).
- Do not change the rules' settings (`configuration::set` on the `signalbox-rules` entry): that is a person's decision. Never call `signalbox-rules::on-config-change`.
- Asking a rule or `rules::decide` yourself runs nothing and approves nothing; the guard asks on every call anyway.
- The rules see each call's input with credential-like values replaced by `[REDACTED]`, never a secret.

## Functions

- `rules::decide` — the question every guarded function asks: continue, deny or hold for one call about to run, with the deciding rule and every rule's answer.
- `rules::list` — the rules as a person reads them: each sentence with its examples, what it looks at, whether it is on, the defaults, and what runs while the rules are away.
- `rules::never-run` — the rule "Nobody may run the functions on this list, whoever asks."
- `rules::held-account-writes` — the rule "Reading an open account goes ahead; sending, changing or deleting in a held account is stopped for a person, whoever asks."
