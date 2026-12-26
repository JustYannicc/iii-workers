# command-line

Vendors' own command-line tools on the engine, each run as an account that is already connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): `glab` for GitLab, `npm`, `pscale` for PlanetScale and `vercel`. There is no second sign-in, and a tool never holds the real one. The Connections page names a tool on the line of each account it uses, once the tool itself answered as that account.

## Install

The tools run in rootless [Podman](https://podman.io), one container per command, without a network. The machine needs Podman and the image, built from the recipe that ships with the worker. From the repository root:

```sh
podman build -t localhost/command-line:1 workers/command-line/container
connect_bundle="$(pnpm pack-worker connect)"
tools_bundle="$(pnpm pack-worker command-line)"
dir="$(mktemp -d)"
mkdir "$dir/connect" "$dir/command-line"
tar -xzf "$connect_bundle" -C "$dir/connect"
tar -xzf "$tools_bundle" -C "$dir/command-line"
CONNECT_SENDERS='{"gitlab":["command-line"],"npm":["command-line"],"planetscale":["command-line"],"vercel":["command-line"]}' \
  pnpm engine --with cron --with "$dir/connect" --with "$dir/command-line"
```

`CONNECT_SENDERS` is connect's own setting on the machine: it lists the workers that may send as a service's accounts beside the service's own worker. A tool whose service is not listed there answers `ToolNotRun` with `not_listed`. Each service is described to connect by its own worker (`gitlab`, `npm`, `planetscale`, `vercel`), so run those too.

## Quickstart

```sh
pnpm call command-line::tools::list
pnpm call command-line::read '{"tool":"vercel","args":["project","ls"]}'
```

`args` are the words after the tool's name, one per entry. The answer has the tool's exit code, what it printed, the account it ran as, and under `stopped` each request that did not go through and why.

## Configuration

On the worker's page in iii's settings: **Try the tools every (hours)**, **Longest run (seconds)** and **Most output (kilobytes)**.

What decides what runs on the machine is in the worker's environment, never a setting:

| Variable | Default | What it is |
| --- | --- | --- |
| `COMMAND_LINE_CONTAINER_COMMAND` | `podman` | The container program, or its path |
| `COMMAND_LINE_IMAGE` | `localhost/command-line:1` | The image built from `container/` |
| `COMMAND_LINE_CONCURRENCY` | `2` | How many commands run at once |

## How a tool is kept from the sign-in

1. The tool starts in a container with no network, no folder of the machine and no privilege. Where it wants a token it gets a placeholder that opens nothing.
2. It is pointed at an address inside its own container. A small program there (`container/inside.ts`) hands each request to the worker over the container's own input and output, without the placeholder.
3. The worker judges the request and sends it with `connect::request` as the account of this run. Connect adds the sign-in and never returns it.

So a tool that prints its own token prints the placeholder, and nothing in a process list, a log or the tool's output holds a sign-in.

**What a request may do** is judged on the request, not on the command's name:

- Only addresses on the list in `src/open.ts` are reached, each with the methods written there. Any other is stopped as `not_open`. Left out on purpose are keys, tokens and secret values, purchases and what else is known to add to a bill, new deployments, retried jobs and what else runs code, and GitLab's GraphQL, release downloads and artifacts.
- `command-line::read` sends only the list's reads. `command-line::run` sends its changes too, after a person approved exactly that command as the account it names. One command may make several changes, and the line they read says so; which ones, it cannot say. That line has 256 characters, so in a long command the long arguments are cut there, each with its length. Every command therefore runs only when the person was shown the whole call.
- A redirect is held to the same rules as the first address: the tool asks for it itself, and it goes only where the list lets it. What a tool reads comes from the service itself: an answer that leads to another host is listed as `led_away`, and only a file, GitLab's raw one, is fetched where it lies. A change is never made again at another address, since the person approved the one the command names: it is listed as `led_away` when it was not made, or as `redirected` when it may have been, and the command has to be asked for with the new name.
- In every JSON answer a field named like a credential is blanked, beside what connect withholds itself. A credential under a name that does not say so, or inside a text, such as a job's log or a file, would pass. The result says `altered` when something was blanked. A file or a text that connect could not hand on as it came is held back and listed as `altered`, since nothing in it would say that it was changed.
- `npm` runs only the commands that talk to the registry, none that install or run a package. An option can still make a tool start another program inside its container, such as `npm --git`. That program has the placeholder and the same way out, nothing more.
- One command may have 100 requests open at once, 8 of them on their way, with about 30 MB of content together, and 1000 stopped in all. One that goes over is ended.

**What it does not do.** Some commands ask for an address that is not open yet and say so; opening one is a line in `src/open.ts`. Values connect withholds stay withheld, such as those of Vercel's DNS records. A tool sees no files of yours, so commands that deploy or publish a folder have nothing to work on. Answers above connect's limit, live streams and other hosts of a vendor (a log service, a database) are not reached. The command and what it printed are the caller's to read; the worker's events hold the tool, the account, the exit code and counts.

**`gh`** runs in iii's own [`github`](https://github.com/iii-hq/workers/tree/main/github) worker, with the sign-in connect hands that worker. This worker only asks it who it is signed in as, for the same line on the Connections page.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing. The engine calls `command-line::check` too, so that one takes more.

| Function | What it does |
| --- | --- |
| `command-line::tools::list` | The tools, and the accounts each was tried with |
| `command-line::read` | One command that only reads |
| `command-line::run` | One command that may change something, as a named account, after a person's approval |

`command-line::run` acts in the person's name: put it in the approval gate's `always_ask`. It takes only an approval by somebody who was shown the whole call, for a short command too. That needs an approval gate that signs its answers and says so, and the deployment's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts) in this worker. Without them it refuses every command.
