# github-runner

Runs the GitHub Actions jobs of your private repositories on your own machine. Each job gets a fresh virtual machine that is deleted afterwards, GitHub's own runner does the work, and GitHub charges nothing for it. The worker listens to GitHub with requests out only: no webhook, no open port, no tunnel.

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker github-runner)"
dir="$(mktemp -d)"
mkdir "$dir/github-runner"
tar -xzf "$bundle" -C "$dir/github-runner"
pnpm engine --with "$dir/github-runner"
```

It needs two things beside it on the same machine:

- [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), signed in to GitHub with an account that administers the repositories, and its socket for runner registrations (`CONNECT_GITHUB_RUNNER_SOCKET`, `CONNECT_GITHUB_RUNNER_REPOSITORIES`).
- A program that runs one job in a virtual machine: see [The virtual machine](#the-virtual-machine). This worker brings none.

## Quickstart

Name the worker's label in a workflow of one of the repositories, and push:

```yaml
jobs:
  test:
    runs-on: iii
```

```sh
pnpm call github-runner::status '{}'
# { "label": "iii", "problem": null, "repositories": [{ "repository": "octocat/hello-world", "state": "running", "why": null, "last_job": null }] }
```

## Configuration

What the worker may start, and for whom, comes from its environment. Any caller of `configuration::set` can change a setting, so none of these is one. Without them the worker starts, runs no job, and says on its page and in `github-runner::status` which one is missing.

| Variable | Default | What it says |
| --- | --- | --- |
| `GITHUB_RUNNER_REPOSITORIES` | none; required | The private repositories whose jobs run here, JSON by full name with GitHub's number of each, such as `{"octocat/hello-world": 1296269}`: the same value connect has. Connect's list decides |
| `GITHUB_RUNNER_SOCKET` | none; required | The absolute path of connect's socket for registrations |
| `GITHUB_RUNNER_VM` | none; required | The program that runs one job in a virtual machine: a JSON list, the command and its arguments |
| `GITHUB_RUNNER_LABEL` | `iii` | What a workflow names in `runs-on` |

One setting can be changed in iii while the worker runs. In Compose, the default configuration id is `default-github-runner` in the `default` namespace.

| Setting | Default | What it does |
| --- | --- | --- |
| `take_jobs` | `true` | Off: no new job is taken. One that is running ends as usual, and new ones wait at GitHub for up to a day |

## The virtual machine

`GITHUB_RUNNER_VM` is run once per job, and is all this worker knows about virtual machines, so any kind will do.

- **Its input** is one JSON document: `{"jit": "…", "repository": "owner/name"}`. `jit` is GitHub's registration for exactly one job; inside the machine, GitHub's runner takes it as `./run.sh --jitconfig`. It comes through the pipe alone, never as an argument or in the environment, and belongs in no log.
- **Its exit code** says how it went: `0`, a job ran and the machine is gone; `75`, nothing was started and nothing used up, so the worker tries again in half a minute, then after twice as long each time, up to five minutes, and until then no other repository gets a machine either; anything else, it failed, and the repository waits longer each time, up to ten minutes. After a `75` the first line of its output is shown as the reason; nothing else it says is kept.
- **It outlives the worker.** It runs in a process group of its own, and the worker never stops it, so a restart of the worker ends no job. After one, GitHub's numbers say that a job is still at work, and nobody else gets a turn until it is over. It must bound itself: a time limit, and no second machine beside the first. Whoever asks while one is at work gets a `75`. A supervisor that ends every process it started for the worker ends this one too: Docker with its container, and systemd with its unit, unless `KillMode` is `process`. There, let the program start the machine as a unit of its own (`systemd-run`, for instance).

What the machine must do for itself, because the worker can't see into it: keep a job away from the host and its network, and refuse a job from a fork or an app before its first step. A job has the run of its machine.

## Functions

| Function | Does |
| --- | --- |
| `github-runner::status` | The label, what is missing before anything can run here (`problem`), and for each repository its state (`starting`, `waiting`, `running`, `held`, `paused`, `failing`), why it is held or failing, and its last job since the worker started |

## Events

| Event | Reports |
| --- | --- |
| `github-runner::on-job-finished` | A job that ran here is over: `repository` (without its owner), `run_id`, `result` and `event_id` |
| `github-runner::on-status-changed` | A repository's state or last job has changed: `repository` (without its owner) and `state`. The worker's page follows it |

`on-job-finished` is raised only while something observes it, before the news is taken off GitHub's queue, so a crash in between tells it again: drop repeats by `event_id`. A job is missed only when raising it fails four times in a row, which the log says.

## How it listens

For each repository the worker keeps one of GitHub's runner scale sets, named like the label, and holds a request open that GitHub answers within seconds of a push ([`actions/scaleset`](https://github.com/actions/scaleset), a public preview). With each request it says how many jobs it has room for: one while the machine is free, none while another repository has it or `take_jobs` is off. GitHub keeps the rest in its own queue. When several repositories have jobs, the one that has waited longest since its last job goes next.

The GitHub login never reaches this worker. Connect asks GitHub for a registration and hands over that alone; it lasts an hour, and connect checks each time that the repository is still private. Connect answers a few times an hour for each repository; asked more often, it says when there is room again, and the worker waits until then. Before each job the worker asks GitHub, without any login, whether anybody can see the repository. If so, the job gets no machine; if GitHub won't say, connect is asked again, and if connect can't say either, the job waits.

A request that meets GitHub's own trouble is made again, up to four times. A listener that fails all the same takes no running job with it, and begins again after 30 seconds, then after twice as long each time, up to ten minutes. The page and `github-runner::status` say why. After a crash GitHub keeps the old listener's place for about a minute.

## Console page

A **GitHub jobs** page in iii's console: each repository with its state and its last job, and the line a workflow needs.

## Permissions

Agents may call `github-runner::status`, which names repositories and their last job. Nothing here starts a job, so there is nothing to approve: a job starts when somebody pushes.

## Observability

The worker's log says when a listener starts failing and when it works again, by GitHub's status or connect's word alone. No registration, no key of GitHub's queue and no answer of GitHub's is in a log, a trace or a function's answer.
