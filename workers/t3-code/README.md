# t3-code

Connects iii to [T3 Code](https://github.com/pingdotgg/t3code), the app that runs coding agents such as Codex and Claude Code. T3 Code's threads stand among the chats of iii's console, with their text and status. A person can go on in them there, stop the agent and answer its questions, or begin a chat with T3 Code as its agent. Any caller in iii can start a thread. The worker is an ordinary client of T3 Code's own socket: T3 Code stays as it is and keeps its threads.

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker t3-code)"
dir="$(mktemp -d)"
mkdir "$dir/t3-code"
tar -xzf "$bundle" -C "$dir/t3-code"
pnpm engine --with "$dir/t3-code"
```

It needs iii's `secrets`, `state`, `session-manager` (1.7) and `harness` (1.22 or later), and a running T3 Code that speaks orchestration protocol 2. Its container's `environment` names T3 Code's address as `T3_CODE_URL`; until then the worker runs and says `off`.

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
| `project` | empty | The project of a chat begun in the console when its folder is not a project's: name, folder or id. Not needed while there is only one |
| `agent_threads_running` | `5` | How many threads started by iii's agents may be at work at once |
| `agent_threads_daily` | `20` | How many iii's agents may start in 24 hours. Threads that scripts, workflows and other workers start count too. What comes from the console, the command line or iii's schedules does not, so an agent that may use a terminal can get around it |
| `shown_threads` | `40` | How many of the latest threads stand among iii's chats |
| `shown_days` | `7` | Threads nobody used for longer stay in T3 Code only |
| `provider` | empty | The agent of a new thread when neither the caller nor the project names one, by the id of its entry in T3 Code, such as `codex` |
| `model` | empty | The model that agent uses |

Where the token goes is the machine's to say, never a setting:

| Environment | What it is |
| --- | --- |
| `T3_CODE_URL` | T3 Code's address over http or https, such as `http://127.0.0.1:3773`, or `unix:/path/to.sock` for a Unix socket (letters, digits, `.`, `_`, `-` and `/`). Unset, the worker runs without T3 Code and says `off` |
| `T3_CODE_DOOR` | The Unix socket on which T3 Code's machine may call this worker. Unset, there is none. Its folder decides who gets in: the socket is open to this worker's user and its group. While the folder is not there, the rest of the worker goes on and this is tried again every 15 seconds |

## In iii's console

T3 Code is one of the agents a chat can run on, beside iii's own.

- **Which threads are shown:** the latest ones, by the settings above, and every thread an agent works in. An older one appears once it is opened or continued in T3 Code. One you made your own stays: you wrote in it, named it or left a text in its input box. What T3 Code shows inside another thread is not a chat of its own.
- **Only its own chats:** the worker writes into the copies it made and the chats a person began with T3 Code, as long as T3 Code is their agent. What T3 Code calls a thread opens no other chat.
- **Messages from both sides:** what is written in T3 Code appears in iii and the other way round, each once. While the agent works, a message waits, or goes to the agent at once when T3 Code's agent takes one in between. A message that did not reach T3 Code is said to be unsent, and one whose connection broke on the way to be uncertain: this worker never sends it a second time by itself.
- **Agent and model** of a thread stay as they are in T3 Code, with their options, until you pick another one in the chat.
- **Stop** stops the run in T3 Code and takes back what you wrote in iii that still waits behind it. What somebody wrote in T3 Code waits there. A Stop that T3 Code cannot take at that moment is carried out as soon as it can: after a restart of this worker, and when T3 Code goes on by itself after a restart of its own; the chat says so while T3 Code is away.
- **After a Stop** your next message also sends on what T3 Code held back, as in T3 Code itself.
- **Archived threads:** a message in the chat of one brings the thread back into T3 Code's list.
- **The title** follows T3 Code's until you give the chat a name of your own.
- **Questions** become a card with up to four questions of two to four choices. It can be answered on either side. One has a card only when iii draws every word of it: up to 240 characters on one line, without a preview or an answer filled in beforehand. Whatever else T3 Code waits for, a secret or a sign-in too, is answered there, and the chat says within a few seconds that something waits. An answer that may not have reached T3 Code is said to be so. When a sub-agent asks in a thread of its own, the chat of the thread above it says so. **A permission** the agent asks for, such as to run a command, is always answered in T3 Code: iii cannot show for sure all of what would be allowed. The chat says that one waits.
- **Deleting a chat** removes it from iii for good. The thread stays in T3 Code. An agent at work in it is stopped first, as iii does for every chat it deletes.
- **When this worker was away,** the chat catches up with what happened meanwhile. After 30 seconds iii calls the turn failed; the worker opens a new one while the agent still works, and does the same for any other turn iii ended by itself.

What T3 Code says has limits, since every agent there can make it say anything: a message is shown up to 100,000 characters, a chat takes about 50 million in all and then says so, at most 100 threads are shown at once, and at most four questions of one chat and 100 a day become cards, 8 MB of them in all chats together until their chats are deleted. What is too much is answered in T3 Code.

A picture an answer links to is shown as a link and a Mermaid diagram as its text, so that the console fetches nothing from an address T3 Code names. In a text that names an address this also puts a space into `[![` in code.

What a chat does not show: a thread's pictures and files, the output of commands, in a long thread what lies before its latest part, and in a fork what came before it. iii's harness and session manager write a chat's title and the beginning of its messages into the engine's traces, so those of T3 Code's threads too.

What an agent, a schedule, a guest, T3 Code itself or a caller of `t3-code::threads::start` wrote is shown as a note that begins with “T3 Code:”, never as the person's own words. The functions that speak for the person (`t3-code::harness::*`) answer iii's harness only.

## What T3 Code may ask of iii

With `T3_CODE_DOOR` set, the worker listens on that Unix socket for calls from T3 Code's machine: one `POST /v1/<call>` with a JSON object. Whoever is in that machine can send anything there, in anybody's name, so the list in `src/door/calls.ts` is the wall:

| Call    | Fields | Does                            |
| ------- | ------ | ------------------------------- |
| `hello` | none   | Answers the version of the list |

- A call that is not on the list is refused, and so is a field a call does not know. No field names a function, a worker or a tool: the worker decides what runs.
- A request with an `Origin` header, or for another host than `127.0.0.1` or `localhost`, is refused: a web page in T3 Code's browser gets nothing.
- Nothing here answers an approval or a question of iii's.
- Before a call writes in a chat of another agent's, it marks the chat with `markFromT3` (`src/door/origin.ts`). The mark stays. `t3-code::chats::origin` answers for those, for every chat of a thread's own and for every chat that came out of one: a sub-agent's, a side chat, a copy. It tells whoever decides about a held call; a failure of that function has to be read as "from T3 Code". `because` says why: `written`, `copy`, `came_from_one`, or `not_known` when it cannot be told, which counts as yes. Where a chat came from is what iii notes in its metadata: a worker that replaces that note hides it.
- The log says once a minute what came in, by call and refusal, and nothing else about it.

A new call is a `doorCall` with strict schemas and a longest input in that list, a row in this table, and a test of what it refuses.

## Functions

- `t3-code::status`: whether T3 Code is connected, and if not, why (`off`, `no_token`, `bad_token`, `refused`, `unreachable`, `failing`).
- `t3-code::projects::list`: T3 Code's projects.
- `t3-code::threads::list`: its threads that are not archived, the last changed first. What T3 Code shows inside another thread is left out: a sub-agent's thread, a side chat, a workflow's step.
- `t3-code::chats::origin`: whether T3 Code has written in a chat, for whoever decides about a held call.
- `t3-code::threads::start`: a new thread with its first message. It answers as soon as T3 Code has taken the thread, not when the agent is done. With the same `request_id`, project and message again it answers the same thread and starts nothing.

A new thread runs with full access, as T3 Code starts its own: the agent may do in the project what the person may, any command included. iii's own agents may start threads too, and **a person is asked before each one**: put `t3-code::threads::start` in the approval gate's `always_ask`, since the worker itself cannot hold a call. The question names the project, the agent and model, and the beginning of the task with how many characters of it are not shown: iii's gate shows 256 in all. Beyond the two numbers in the settings the call fails with `TooManyThreads` and says which number, yes or no. The first message ends with a line that names who started the thread: the agent's chat, or the worker. The numbers hold for iii only: **a thread started by iii can start further ones without a limit**, with T3 Code's own tools, as every thread there can. Those are neither asked about nor counted.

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
- **Chats:** `src/chat/sync.ts` keeps one chat the same as its thread, `src/chat/chats.ts` decides which are followed, `src/chat/agent.ts` answers the harness, `src/chat/stop.ts` carries out a Stop, `src/chat/ours.ts` says which chats may be written into. Which chat belongs to which thread follows from the ids (`src/chat/ids.ts`).
- **Shapes:** `src/t3/wire.ts` holds the fields this worker reads. Add the ones you need; T3 Code's own definitions are in `packages/contracts/src/orchestrationV2.ts` of its repository.
- **Tests:** `tests/stand-in.ts` is a real socket on loopback that speaks T3 Code's frames and takes one token. Its answers come from a real T3 Code. `tests/harness.ts` stands in for iii's harness and session manager.
