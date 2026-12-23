# t3-code

Connects iii to [T3 Code](https://github.com/pingdotgg/t3code), the app that runs coding agents such as Codex and Claude Code. Any caller in iii can read T3 Code's projects and threads and start a thread in it. The worker is an ordinary client of T3 Code's own socket: T3 Code stays as it is and keeps its threads.

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker t3-code)"
dir="$(mktemp -d)"
mkdir "$dir/t3-code"
tar -xzf "$bundle" -C "$dir/t3-code"
pnpm engine --with "$dir/t3-code"
```

It needs iii's `secrets` and a running T3 Code that speaks orchestration protocol 2. Its container's `environment` names T3 Code's address as `T3_CODE_URL`; until then the worker runs and says `off`.

## Quickstart

1. Let T3 Code issue a token that may read and operate threads and nothing else, on the machine it runs on:

   ```sh
   t3 auth session issue --token-only --label iii --ttl 365d \
     --scope orchestration:read --scope orchestration:operate
   ```

   Without `--ttl` it ends after 30 days.

2. Store it as the secret `T3_CODE_TOKEN` with `t3-code` as its consumer.
3. Check the connection, and start a thread:

   ```sh
   iii call t3-code::status
   # { "connected": true, "projects": 3, "threads": 12, "since": "…" }
   iii call t3-code::threads::start project=website message="Fix the broken link in the footer"
   # { "thread_id": "iii:…", "already_started": false }
   ```

A new token counts at the next connection, without a restart: within 15 seconds while T3 Code refuses the old one.

## Configuration

| Setting | Default | What it does |
| --- | --- | --- |
| `token` | `secret://T3_CODE_TOKEN` | The secret holding the token T3 Code issued |
| `provider` | empty | The agent of a new thread when neither the caller nor the project names one, by the id of its entry in T3 Code, such as `codex` |
| `model` | empty | The model that agent uses |

Where the token goes is the machine's to say, never a setting:

| Environment | What it is |
| --- | --- |
| `T3_CODE_URL` | T3 Code's address over http or https, such as `http://127.0.0.1:3773`, or `unix:/path/to.sock` for a Unix socket (letters, digits, `.`, `_`, `-` and `/`). Unset, the worker runs without T3 Code and says `off` |

## Functions

- `t3-code::status`: whether T3 Code is connected, and if not, why (`off`, `no_token`, `bad_token`, `refused`, `unreachable`, `failing`).
- `t3-code::projects::list`: T3 Code's projects.
- `t3-code::threads::list`: its threads that are not archived, the last changed first. What T3 Code shows inside another thread is left out: a sub-agent's thread, a side chat, a workflow's step.
- `t3-code::threads::start`: a new thread with its first message. It answers as soon as T3 Code has taken the thread, not when the agent is done. With the same `request_id`, project and message again it answers the same thread and starts nothing.

A new thread runs with full access, as T3 Code starts its own: the agent may do in the project what the person may, any command included. So no rule lets an agent in iii call `threads::start` by itself: list it in the approval gate's `always_ask`.

## What T3 Code refuses

A refusal arrives as `T3Refused` with T3 Code's own error tag, never its words, which may name a folder or a branch. `InternalError` is this worker's word for a call T3 Code broke on: it may have done it. While there is no connection, calls fail with `T3Away` and the reason. When the connection breaks during `threads::start`, T3 Code may have started the thread: the call fails with `T3Unanswered`, and the same call with its `request_id` finds out without starting a second one.

## Building on the connection

Code of this worker that follows T3 Code takes the service `T3` from `src/t3/t3.ts`. There is one connection for the whole worker. It is opened again whenever it is lost, after half a second when it had held for ten seconds, and at most 15 seconds later otherwise, with the token as it is then.

| Of `T3` | What it gives |
| --- | --- |
| `link` | The open connection: `launch` starts a thread, `dispatch` sends any other command, `thread(id)` follows one thread. Fails with `T3Away` while there is none |
| `list`, `lists` | Projects and threads now; now and after each change |
| `whileConnected(follow)` | Runs `follow` on every new connection until it is lost. Use it for whatever has to follow T3 Code all the time |
| `state` | Connected or not, since when and why |

- **Ids:** T3 Code takes the ids its clients choose and answers a repeated `commandId` as it did the first time. So after `T3Away` or `InternalError` from `dispatch` or `launch`, when nobody knows whether it was done, send the same `commandId` again. Make them with `idFor(…)` from `src/ids.ts`, from what the request is about, and a repeat starts nothing twice. They all begin with `iii:`, so a message or thread that came from iii is known when T3 Code sends it back.
- **Shapes:** `src/t3/wire.ts` holds the fields this worker reads. Add the ones you need; T3 Code's own definitions are in `packages/contracts/src/orchestrationV2.ts` of its repository.
- **Tests:** `tests/stand-in.ts` is a real socket on loopback that speaks T3 Code's frames and takes one token. Its answers come from a real T3 Code.
