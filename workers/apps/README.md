# apps

Shows every app on the engine in one place: what each does, what starts it, what reacts to it, and a diagram. An app is a worker; an automation is an app that serves a flow of [`iii-effect-flow`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-flow). It reads what is registered on the engine and changes nothing.

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker apps)"
dir="$(mktemp -d)"
mkdir "$dir/apps"
tar -xzf "$bundle" -C "$dir/apps"
pnpm engine --with "$dir/apps"
```

It needs nothing else. With iii's `cron` it also shows schedules a person saved, and with iii's `iii-directory` each app's instructions for agents.

## Quickstart

```sh
pnpm call apps::list
# { "apps": [{ "app": "greeter", "title": "Greeter", "kind": "app", "counts": { … }, … }] }

pnpm call apps::get '{"app":"greeter"}'
# { "title": "Greeter", "tools": […], "events": […], "starts": { … }, "diagrams": […], … }
```

## Configuration

No settings.

## Functions

| Function | Does | Fails with |
| --- | --- | --- |
| `apps::list` | Every app, automations first and iii's own parts last: a title, one sentence, since when it is connected, and how many tools, events, schedules, web addresses and reactions it has | `CallFailed` |
| `apps::get` | Everything about one app, by the name `apps::list` gives | `AppNotFound`, `CallFailed` |

Both read the engine's lists of workers, functions and observers, one call each whatever the number of apps. `CallFailed` means one of those lists could not be read.

### What an app is said to be

- **Its sentence** is the worker's own description, else the first sentence of its skill in `iii-directory`, else empty. The parts of iii have a sentence of ours, since most describe themselves to developers or not at all.
- **A tool** is a function other workers and agents may call. Events, internal functions, what only the app's own page calls (`callers: "app"`) and what a schedule or web address runs are left out. `acts` is what it does in a person's name, as its contract marks it (`onBehalf`).
- **An automation** is a worker with a function that carries a flow's declaration on its metadata (`flow`), which `iii-effect-flow` puts on `<flow>::get`. Its steps, and the functions each step says it calls, come from there, so no automation is asked anything.
- **A schedule** is in words, on its own clock, with the next time. One that no plain sentence fits says "At set times". A job made with `iii-effect-adapters/schedule` is read from the Cron it declares, since what it observes can fire more often. A schedule that starts an agent belongs to no app and is not shown.
- **Part of iii** are the engine's own workers, the stock workers other apps run on (`state`, `http`, `cron` and the like) and the providers behind its model router and judge. A stock worker a person would call an app, such as `github` or `slack`, is an app.
- **Not shown:** a connection that offers no function and reacts to nothing, such as a command line or a browser tab; and wiring no person set up, such as a page's files or an app hearing of its own settings.

A cron or directory worker that takes longer than 600 ms, or answers something else, leaves its part out and the rest stands.

### Diagrams

`apps::get` answers diagrams as data, `{ nodes: [{ id, kind, title, detail?, app? }], edges: [{ from, to, label? }] }`: one per automation, and one of how the app connects to the others when anything starts it or reacts to it. More than six of one kind end in one node that says how many more there are.

## Events

| Event | Reports |
| --- | --- |
| `apps::on-changed` | An app came, went, or changed what it offers or reacts to: `apps`, how many there are now |

It says that something changed and not what: read `apps::list` again. It is raised at most twice a second, only while something observes it, and once after the first observer arrives. The next time a schedule runs is no change.

## Permissions

`apps::list` and `apps::get` only read what the engine tells any worker, so agents may call them without approval. `apps::on-changed` and `apps::on-engine-changed` are for the engine and this worker; agents may not call them.

## Observability

Each call is one wide event with the number of apps or the app asked for. Inputs and outputs stay out of the engine's traces.
