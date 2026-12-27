# Landing a pull request

## Queueing

**A thread merges its own pull request only through the lander: `pnpm land <number>`, then end the turn.** `pnpm land` refuses a pull request that is closed, a draft, or has a check on its exact head that did not pass; otherwise it comments `Queued to land at <head>.`, naming the head it checked, adds the `land` label, starts the lander and returns. It runs nothing heavy here and waits for nothing: run no full gates on this machine before it, since the lander's CI runs them all.

## Trains

The lander (`.github/workflows/land.yml`, `scripts/lander.ts`) runs in GitHub Actions and lands queued pull requests in trains, oldest first, once every check on the head has passed. Each run stacks up to five ready ones onto main's tip in queue order, each rebased onto the one before, and runs all of CI once on all of them together: every package and the lists that only shrink, held against main. When it is green all of them land, in order, each with GitHub's rebase pinned to the head it proved, and only while main is the commit the one before it left; one pushed to or taken out while it was proved keeps the others back too, and the next run proves what is queued then.

When it is red nothing lands and nobody gets a verdict: its pull requests stay suspects until each landed, got a verdict or left the queue, and while one of them can be proved a run takes only suspects, at most three, and runs CI on every prefix of them at once (the first alone, the first two, all three), lands the longest prefix that passed with every shorter one, and gives the one that broke the next prefix its verdict.

A run passed when its `prefix-<n> / all-green`, CI's last job, which needs every other job except by-hand, succeeded, and its by-hand job passed too; so a head whose own CI is older than the by-hand job is queued and proved like any other, and a failed by-hand check on the head turns it away once the other checks have ended.

## Verdicts

Each that lands gets `Landed as <sha>`, naming its prefix (`prefix-<n>`) and the run. One that does not gets the lander's verdict, `Not landed at <head>: <why>.`: a conflict with main (of the rebase, or of the merge GitHub also wants clean, as when a branch still carries a commit that landed), a rebase that gives other files than the merge does (a merge commit held changes of its own, which a rebase leaves out, or the branch undoes part of a commit main already has), a branch GitHub says it cannot rebase, a failed check, CI failing on its prefix (naming the prefix, the pull requests ahead of it and the run), a push or merge GitHub refused (its code only).

A landing note older than six hours is reported as not retried only when a run that old is read for verdicts; with nothing queued, it is never seen.

## The queue

The queue is the comments `pnpm land` and the lander write, only ever added: a pull request is queued while a writer's newest `Queued to land at <head>.`, never edited and written in the last three days, names its current head and no verdict on that head came after it. The `land` label only lists where the lander looks, and nothing takes it off, `pnpm land --cancel` included. So a verdict, a push, or three days without landing takes a pull request out of the queue, and running `pnpm land` again queues it again, with nothing to race; a verdict the lander could not post is left on its run as an annotation, which it reads the same way.

Pull requests behind one that broke its prefix, or that conflict only with one ahead of them, stay queued and go in the next train; a main that moved during the proof only means it is proved again. Watch the pull request: its merge, or the lander's comment, is the answer. `pnpm land <number> --cancel` comments a verdict on its head, which takes it out of the queue.

## Stacks

**Stacked pull requests land bottom first, with nobody dissolving a stack by hand.** `pnpm land` on one opened on another's branch refuses and names the one below that has to land first. The lander takes the bottom one out of GitHub's stack itself, before CI, since GitHub refuses the lander's merge of anything in a stack; a stack it cannot dissolve gets its verdict there, at no proof's cost. Once it landed, the lander gives `main` to each pull request on its branch and comments the rebase that leaves it only its own commits (`git rebase --onto origin/main <the landed head>`, or, when it was built on an earlier push of the lower one, the last commit in it that is not its own): do that, push, and run `pnpm land` once its checks pass.

## A red mark on main

A batch that stops halfway has CI started on main as it is then. A red mark on main's commit from a Land run is a red batch, a queued pull request that failed its prefix's proof, or something the lander could not post, not main; only the annotation `Lander left main unproved` is about main, and asks for `gh workflow run ci.yml --ref main`.

## The managed release on ARM64

The managed release on ARM64 is rehearsed in the lander's run too, once per train that changes what it holds (`scripts/release-paths.ts`), and not on every push; the landing comment says when it was skipped.

## Merged by hand

Nothing merges into main but through the lander or, for the changes below, by hand. A pull request merged by hand gets no rehearsal of the managed release on ARM64: when it changes one of its paths (`scripts/release-paths.ts`), run `gh workflow run release-linux.yml --ref <its branch>` first.

A pull request that changes `.github/workflows/` is one exception to landing through the lander, since the lander's token can neither push nor merge it and a workflow decides what runs with a token that can write: `pnpm land` refuses it, and the thread sends its number and head for an independent read, as a change to a server gets, and waits on no one; on a clean read the thread merges it at exactly the head that was read: rebased on main, every check green except by-hand, whose only findings are the by-hand messages, which the independent read covers, merged with `gh pr merge <number> --squash --match-head-commit <the head that was read>`.

### Pins and the lint configuration

The other exception is a pull request that adds or changes a pin in `scripts/pinned-files.json`, changes `oxlint.config.ts` text except to lower numeric values in landmines `allow` entries, changes the resolved version or integrity of `ultracite`, `oxlint`, `oxlint-tsgolint`, `@interfere/landmines`, `tsrs`, any `@oxlint/*` or `oxlint-*` package in `pnpm-lock.yaml`, or changes `pnpm.overrides`, `pnpm.patchedDependencies` or `patches/` for those packages, since these decide what the gates let through: the by-hand gate reports them, `pnpm land` refuses it (as the lander itself does for a pin, however it was queued), and the thread sends its number and head for an independent read; on a clean read the thread merges it at exactly the head that was read: rebased on main, every check green except by-hand, whose only findings are the by-hand messages, which the independent read covers, merged with `gh pr merge <number> --squash --match-head-commit <the head that was read>`. No label or other switch exempts it.

### The checks' own code

The same goes for a pull request that changes the code of `check:public` or `lint:counts`, or the settings that decide what they load and run: `scripts/check-public.ts`, `scripts/lint-counts.ts` and every file of this repository they import, directly or through another, as main has them or as the pull request would (added, changed, renamed or deleted); a `package.json` in a folder above one of those; in the root's `package.json`, the scripts `check:public` and `lint:counts` with what they run, `check` and `check:run`, which start the lint counts, the versions of the packages those files import (in `pnpm-lock.yaml` too), and `name`, `type`, `main`, `exports`, `imports`, `packageManager`, `engines`, `devEngines`, `pnpm`, `resolutions` and `dependenciesMeta`; `pnpm-workspace.yaml`, `.npmrc`, `.node-version` and `.pnpmfile.*` with what it imports; a `.public-deny` in the repository; a symbolic link, or a path in a `node_modules` folder, added or changed anywhere; and, in `scripts/`, `heavy-slot.ts` and `affected.ts`, which `check` runs through, and the code that lands a change: `land.ts`, `land-decision.ts`, `lander.ts`, `lander-decision.ts`, `lander-io.ts`, `lander-query.ts`, `lander-queue.ts`, `lander-rebase.ts`, `lander-runs.ts`, `lander-stack.ts` and `scope.ts`. `scripts/checks-code.ts` finds the files by following the imports, and where they cannot be followed the pull request is merged by hand too. `lint-counts.json` is not among them: its counts only fall, and other checks hold that.

`pnpm land` and the lander refuse such a pull request, and the by-hand job reports it (`pnpm lint:counts --since <ref> --by-hand`); a file marked `newly covered` did not change, but the checks would run it from then on, so it is read as well. Its reader is somebody who did not write the change, reads exactly the commit that is merged, and answers one question: does this let something through that was stopped before? If it does, the pull request's description says so and why.

The by-hand job runs `check:public` and `lint:counts` on the change as they are at the commit of the base branch it starts from, in their ordinary modes too: an ordinary change gets the answer its own checks give, and one that edits these checks and does not pass the base branch's copy of them is merged by hand in the same way, after an independent read that covers what that copy reports.
