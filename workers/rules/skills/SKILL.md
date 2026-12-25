---
name: rules
description: >-
  Rules a person reads in one sentence each, which decide whether a call may run: approval-gate asks them for an agent's calls and the guard for everyone else's. Read it to find out why a call was denied or held, or what the rules would say about a call.
---

# rules

A person's rules for one engine, each a function with a sentence the person wrote, the functions it looks at, and its parameters as settings; a rule answers continue, deny, hold, or skip when the call is not its business. The strictest answer wins (one deny stops the call, otherwise one hold), and when no rule answers, a default for the kind of caller decides.

Two things ask them. For an agent's call, iii's `approval-gate` asks `rules::check` when none of its own patterns match, and holds the call in the agent's turn until the person answers when the rules say hold. For a call from anything else (another worker, a schedule, a queued delivery, a web request, an agent reaching in through MCP), a function served with iii-effect's guard asks `rules::decide`; it cannot wait for a person, so a held call is refused and says a person is needed. For an agent's call through the harness the guard only refuses what a rule refuses: the gate already asked. So it does for a call approval-gate runs itself after a person's yes.

A call the guard refuses fails with code `denied`, `held` or `rules_unavailable`, its message naming the rule and its sentence, or the default that decided. `rules_unavailable` means this worker is not running, is starting, or answered something unreadable.

## When to Use

- A call was denied or held and you need to know which rule stopped it and what it says.
- You want to know which rules exist, what each one looks at, and its examples, before acting.
- A guarded function failed with `rules_unavailable`: this worker is not running, is starting, or answered something unreadable.

## Boundaries

- Do not try another route to the same effect after a deny or a hold: the rules do not ask who is calling for what they protect. Tell the person what was refused and why. Try again only when the reason says to (a caller not named yet, a rule that failed to answer).
- Do not change the rules' settings (`configuration::set` on the `rules` entry): that is a person's decision. Never call `rules::on-config-change`.
- Asking `rules::check`, `rules::decide` or a rule yourself runs nothing and approves nothing.
- The rules see a call's input with credentials replaced by `[REDACTED]`, never a secret.

## Functions

- `rules::check` — approval-gate's question for an agent's call: allow, deny or needs_approval, with the deciding rule.
- `rules::decide` — the guard's question for any other caller: continue, deny or hold, with the deciding rule and every rule's answer.
- `rules::list` — the rules as a person reads them: each sentence with its examples, what it looks at, whether it is on, the defaults, and what runs while the rules are away.
- `rules::never-run` — the rule "Nobody may run the functions on this list, whoever asks."
- `rules::held-account-writes` — the rule "Sending, changing or deleting in a held account is stopped for a person, whoever asks, and so is a write that leaves the account out while any account is held. Reads of an open account go ahead."
- `rules::reads-go-ahead` — the rule "Anything that only reads goes ahead, whoever asks, unless another rule refuses or holds it."
- `rules::made-up-addresses` — the rule that stops an agent's call for a person when it would open a web address with the agent's own text packed into it. Use an address from the conversation or from a search result instead.
- `rules::outside-documents` — the rule that stops an agent's call for a person when it would write into a Google document strangers can read, or into one that is not the account's own and it never edited.
- `rules::plays-from-own-storage` — the rule "A file from one of these storage buckets may be played on these media players without a person, whoever asks; any other bucket or player is refused."
