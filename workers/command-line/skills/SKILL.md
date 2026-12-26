---
name: command-line
description: >-
  Runs vendors' own command-line tools (glab, npm, pscale, vercel) as the accounts a person already connected, without a token. Use it when a task is quickest with the tool's own command, or when no other function covers what the tool can do.
---

# command-line

This worker runs one command of a vendor's command-line tool at a time, as an account connected on the Connections page. The tool is signed in already: it never needs a token, a login or a config file, and it cannot show one.

Each command starts fresh, without files, without a network of its own and without anything a command before it left behind.

## When to Use

- A person names the tool ("run `vercel project ls`"), or its command gives in one step what would take several calls.
- No function of the service's own worker (`gitlab`, `npm`, `planetscale`, `vercel`) does it. Prefer those where they do: their answers are typed.
- For GitHub use iii's `github` functions, which run `gh`.

## Boundaries

- Pass the words after the tool's name in `args`, one per entry, without shell quoting. Pipes, redirects and several commands in one do not work. Begin with a command, not with an option.
- `command-line::read` stops a request that would change something and lists it in `stopped` as `would_change`. Ask for the same command with `command-line::run`; it needs `account` (a name from `command-line::tools::list`), and the person approves exactly that command, once they were shown the whole call. `NeedsPersonApproval` with `not_shown_in_full` means they approved it where only a part is shown: ask them to open the whole call.
- `not_open` in `stopped` means tools may not reach that address: it may hold a key, cost money or run something, or nobody opened it yet. Do not look for another way to it; try the function of the service's own worker.
- `redirected` in `stopped` means a change was sent and may have been made: read what is there before asking for it again. `led_away` means a change was not made, often because the project has a new name, or that a read led to another host, which iii does not go to.
- `altered: true` on a result means iii blanked something in an answer: it reads `[withheld]` there, which you never write back as the value. `altered` in `stopped` means a file or a text was held back, since iii could not hand it on just as it was; a change with it was made, so do not repeat it.
- Commands that need a folder (deploy, publish, build) have none here.
- `ToolNotRun` with `not_offered`: choose another command. With `not_set_up` or `not_listed`: whoever runs the machine has to finish the setup. With `too_long` or `broke_off` after a `run`, read what is there before trying again: some changes may have been made.
- For `AccountNotFound` or `SignInRequired`, give the person its `sign_in_url`. Never ask for a token.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `command-line::tools::list` — which tools work with which accounts, and whether this machine can run them.
- `command-line::read` — one command that only reads, with what it printed.
- `command-line::run` — one command that may change something, after the person's approval.
