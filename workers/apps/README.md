# apps

Shows every app on the engine in one place: what each does, what starts it, what reacts to it, and a diagram. An app is a worker; an automation is an app that serves a flow of [`iii-effect-flow`](https://github.com/JustYannicc/iii-workers/tree/main/packages/iii-effect-flow), or one a person described to an agent, which this worker keeps and runs ([Automations](#automations)).

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker apps)"
dir="$(mktemp -d)"
mkdir "$dir/apps"
tar -xzf "$bundle" -C "$dir/apps"
pnpm engine --with "$dir/apps"
```

To show apps it needs nothing else. With iii's `cron` it also shows schedules a person saved, and with iii's `iii-directory` each app's instructions for agents. The map takes the accounts from [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), which site leaves where from [web-sessions](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions), and the routes from iii's `tailscale`, where they are on the engine. To run automations it needs iii's `harness` (1.22 or later) with `llm-router`, `session-manager` and a `state` that persists, `cron` for schedules, `approval-gate` for a person to be asked at all, and [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) for word of a pause and for what a run tells: start the engine with `pnpm engine --with harness --with approval-gate --with cron`.

## Quickstart

```sh
pnpm call apps::list
# { "apps": [{ "app": "todoist", "title": "Todoist", "kind": "app", "counts": { … }, … }] }

pnpm call apps::get '{"app":"todoist"}'
# { "title": "Todoist", "tools": […], "events": […], "starts": { … }, "diagrams": […], … }
```

```sh
pnpm call apps::automations::save '{"name":"Hello","description":"Looks at what is here.","trigger":{"kind":"byHand"},"steps":[{"kind":"call","id":"hello","title":"Look at the apps","function":"apps::list","with":{}}]}'
# { "id": "hello-3f2a1c", "on": true, "asksFirst": [] }
pnpm call apps::automations::run '{"id":"hello-3f2a1c"}'
```

## Configuration

A person changes these in iii, entry `apps`.

| Setting | Default |  |
| --- | --- | --- |
| `mostRunsPerHour` | 20 | An automation that starts more often than this within an hour is paused and the person told, through `notify`; one saved with a `mostRunsPerHour` of its own goes by that |
| `onlyReads` | `true` | An automation may only read, and tell the person: every step calls a function that is marked `readOnly` or `sends_to_person`, and none opens an address it is given. Checked when it is saved, switched on and started, and before each call of a run, with what it really sends and by what the function says of itself then. A link a model writes in a `think` step is taken out, and where values meet in what the person is told, anything that may be a link is kept apart by spaces, unless it goes on after a link such as `https://example.com/` that is written in the automation. The lines a `collect` step makes are kept apart in the same way, wherever they go. On a device, addresses in a message stand as "(address in iii)" and its link is left out: both are whole in iii. A link that one value holds whole is told as it is, also when it is what a function hands back of its own input. Off, it may do whatever the engine's rules let agents do, but for what leads to an agent (below): turn it off once those rules ask about each address an automation opens |
| `model` | empty | The model for `think` steps; empty takes the default model of the first provider that is set up, as iii's own workers do |
| `startsChats` | `false` | Whether automations may start chats at all. Off, no automation with a `chat` step is saved, and one saved before starts none and says so. Chats already started go on as they were |
| `chatAgent` | `automation-reader` | The agent profile the chats of `chat` steps run as: one with `functions_policy` and an empty `allow`, so that it may call nothing. With no such profile no chat is started |
| `chatTokens` | 200000 | The most tokens of one such chat |
| `mostChatsPerRun`, `mostChatsPerDay`, `mostChatsOfAll` | 5, 20, 50 | The most chats of one run, of one automation within 24 hours, and of all automations together within 24 hours. The person is told how many items got none, once an hour at most |
| `keepDays` | 30 | How long finished runs stay listed |

## Automations

An automation is data: a trigger and up to 200 steps (`src/automations/definition.ts` is the whole language). Nothing in it is code, so what a person sees in its diagram is all it does.

| Trigger | Starts a run |
| --- | --- |
| `event` | Each time a worker raises that event, narrowed by exact values of its fields |
| `schedule` | At five-field cron times in a time zone; the steps read that day and hour on its clock |
| `byHand` | Only through `apps::automations::run` |

| Step | Does |
| --- | --- |
| `call` | Calls one function of the engine |
| `ask` | Asks the person to pick an answer, and waits |
| `think` | Asks a model for named texts |
| `chat` | Starts a chat of its own with an agent about one item; the run does not wait for it |
| `if` | Goes one way or the other |
| `each` | Takes steps once per item of a list, at most 100, one after the other |
| `collect` | Writes a list as one text, a line per item |
| `stop` | Ends the run |

`{{mail.subject}}` in a step's text is a field of what the step `mail` answered, `{{event.…}}` one of what started the run. Saving checks every function, argument and field against the schemas on the engine, and what the engine's rules let an agent call, and answers all problems at once. What comes in from outside is only ever a value: a `{{…}}` in a mail stays the text it is.

**What no automation may watch.** Events of iii's own core (`session`, `state`, `approval`, `harness`, `configuration`, `secrets` and the rest of `CLOSED` in `src/automations/check.ts`) carry every chat's messages, stored values and held calls. iii gives an agent none of them, and an automation is written by one, so save refuses them and the worker never observes them.

### How a run works

A run is a conversation of iii's own agent harness (`kind: "automation"`), and this worker is its model: `llm-router` asks `provider::apps::stream` for the next message, which is worked out from the definition and the answers so far. No model is asked and no tokens are spent, `think` and `chat` steps aside. So:

- **It asks where an agent would.** With `onlyReads` on, as it is at first, nothing in one needs asking, since it only reads and tells the person. Beyond that, every call passes the harness's pre-call hooks (`agent-guard`, `approval-gate`) and leaves the receipt a spend or a send needs. A held call waits, for days if it must, wherever the person answers an agent's calls. An automation may do what any agent on the engine may, and only call the functions its steps name.
- **It hands nothing to an agent past a `chat` step,** whatever `onlyReads` says. Save, switch on, start and each call of a run refuse a step that calls what starts a chat, goes on with one or moves it to another agent (`harness::*`, `session::create`, `fork` and `set-harness`, any `…::harness::…`, `acp-…` or `…::task`). The rest of iii's own workers, such as `workflow`, `fp`, `cron`, `shell` and `state`, is refused as well, and so are workers that can reach an agent or run a program, such as `kanban`, `github::exec` and `slack`, whose bridge answers what is written to it. Only a function that says it only reads (`read_only`), or whom it reaches (`on_behalf`), passes there, and few of iii's own say either, so even a plain read such as `state::get` is refused. `database` and `storage` stay open. The list (`src/automations/iiis-own.ts`) goes by names, so with `onlyReads` off it does not see through a name somebody gave: a function `bridge` forwards to another engine, one `rbac-proxy` serves under a prefix, or one a program registered through `code-runner`. No automation can set those up, but one can call what is there. With `onlyReads` on they are refused, since they say nothing of themselves. Nor does it follow what a call sends: with `onlyReads` off, a message to a bot can start a chat with an agent where that bot listens. The chat step itself starts chats in iii's own harness only, since Claude Code and Codex are held to no agent profile; iii's harness (1.27 to 1.29) also refuses to move such a chat, or a copy of it, to one of them.
- **It goes on after a restart.** The harness keeps the conversation; the next step is worked out again from it, so a step that answered is never made twice. A call whose answer was lost fails the run, saying that it may have happened; it is not made again. Once a minute the worker looks after the runs under way: one the harness gave up on while the router or this worker was away goes on, and one whose conversation is gone is over. The same after a hard stop of everything within seconds of a step, when the harness has not saved the run yet; a question that was open then is lost, and the run ends saying so. A Stop pressed in its conversation seconds before that is lost as well, and the run goes on.
- **One change, one run.** A run is saved under the event's `event_id` before anything else. An event without one starts a run on every delivery.
- **A change reaches the next run.** A run keeps the steps it started with.
- **It tells the person under its own name.** For a step that says `notify::send` a run calls this worker's `apps::tell`. That works the message out again from the step, takes nothing from its caller, heads it with `Automation "<name>"`, and sends a link only where the automation has it written. One run sends at most three messages and one automation ten within a day; the next is one word that there is more in Apps, and the rest stand only in the runs' chats. It answers nobody but a run whose current step is that message. A message is tried once: after a lost answer the run goes on rather than say it twice. Another function that reaches the person is refused at save, since it would neither name nor count. An automation removed and saved anew counts from zero, as does each of two that start one another; the person says yes to every save.

- **A question closed without an answer ends the run.** An answer typed in the chat counts as well as a picked one.

- **A run that fails says so.** The person gets one message, once a day at most for each automation however often it fails; the reason is in Apps, in its runs. They hear nothing of one they stopped or switched off.
- **Off means off.** Switching an automation off, or removing it, ends what watches for it and stops its runs, those that wait for the person included. From that moment they make no call; where the harness is away just then, it is asked again every minute until it ended them. Only a call already made is not taken back. A removed one is kept and can be switched on again; nothing listens for it until then.
- **It starts from now, not from what waited.** An event that says when it happened (`at`) and is from before the automation was saved, switched on or given another trigger starts nothing, give or take two minutes, since that is the clock of the service. After an hour what waited has arrived, and an old `at` is no longer held against an event. An event without `at` cannot be told apart, so at first an automation on one may also run for older changes; save says so (`mayStartForOlder`). So may one on an event whose `at` is when its worker looked rather than when it happened. After a restart of the worker or the engine nothing is left out and nothing is done twice.
- **A missed time runs once, late.** Times of a schedule that passed while the engine, `cron` or this worker was away are made up for by one run within about three minutes of the return, for the last of them. Its steps read the day and hour it was meant for, not the hour it ran. Nothing is made up for that passed while the automation was off, or before a run that started later. This worker sees to it itself and does not use iii's `cron::schedules`: those do not repeat a run whose target was away, as this worker is at each of its restarts, and do not say which time a run is for.
- **Whose words a run starts with.** Somebody can start an automation by hand and give it an event, whose texts can become what a step looks for. Such an event is taken from the page and from the chat that made or last changed the automation, a helper's or a side chat's included, by the harness's word; everybody else may start it without one (`NotStarted`, `notItsChat`). What this does not close: whoever can cause the real event, by a mail or a new ticket, still puts words into it, and where a step searches with a field of the event, they decide what is looked for. They get nothing back: a run tells the person alone.
- **Why a run failed can quote another worker,** and with it what the run read. The page shows that whole; an agent that asks with `get` or `list` is told which step failed, and no more. It gets no id of a run or of its chat either, from no function here: the chat's is made of the run's. In `list` it reads an automation's name, what starts it, what it calls, whether it is on and how it last ran.
- **What is written in an automation is for its own chat.** `get` gives the whole to the page and to the chat that made or last changed it, a helper's or a side chat's included, by the harness's word; everybody else gets `OnlyItsChat`. A change needs that read, so it is asked for in that chat.
- **An account is written in the step that uses it,** whatever the service: saving refuses a function that has an `account` and gets none, and one that would take it from an event or an answer; a run refuses the second too.
- **Too many starts pause it.** The person gets one message, tried for ten minutes or until a restart while `notify` or `messages` is away, and the page shows why.

**An automation that reads mail, tickets or a calendar.** A stranger wrote some of what these hold, and nobody is there when it runs, so one that calls a read of `src/automations/private-reads.ts` (Gmail, Jira, Google Calendar) is held to more, whatever `onlyReads` says:

- **It reads those and then tells the person.** A step that calls anything else, a web page or a new appointment, is refused when it is saved, and the run ends where one turns up all the same. The line the person confirms says so.
- **Nothing a stranger wrote says what is read.** A search, an account and a limit are written out in the definition. Only an id, a key or a time may come from an earlier answer or the event, out of the field the service fills for it, and it is sent only if it looks like one. An event given by hand fills none: such a run says so and reads nothing.
- **It names each account it reads, and the line the person confirms says them,** with each calendar. Saving is refused for a read without an `account`, and for a mail or ticket event without one in `where`, so with two accounts nobody has to guess and none is added later. What does not fit on that line is not saved.
- **A name stands for the account it had when it was confirmed.** connect's id of it is kept, and looked at before each read. Where the name is another account's by now, or nobody's, the run ends and reads nothing; it never takes another account instead. Saved again, it is the new one.
- **What a model or the person answers goes into the message, and nowhere else:** into no argument, no list and no condition. Only an `if` that does nothing but stop may go by the person's answer. An `ask` step is fixed text with the automation's name before it, and asks for no password, code or key. A `think` step sends what was read to the company of the model in use, and the line the person confirms says that too.
- **Its chat goes after 30 days at the latest,** with everything it read, or earlier with `keepDays`; one still waiting by then is stopped. A side chat somebody opened beside it goes with it, since it holds the same mail. The chats it started go as well, but for one the person wrote in or opened a side chat beside: that one stays, with its side chats.
- **`agent-guard` may ask about each of these reads** (`apps::automations::open-step`) before it lets one pass that no person began. It gets one yes for each call: when the function, its arguments, the turn and the call are those of the run's open step, and the saved automation and the run's copy both still have the checksum from when it was saved, over its steps, its trigger and the accounts' ids.

**What a stranger's text can and cannot do.** The steps, the functions and the arguments' names are fixed when it is saved; text from a mail or a page only ever fills a value, and is never read as a `{{…}}`. A model's answer cannot say where something goes: save refuses a call whose recipient or address comes from a `think` step, one that takes such an answer whole, and one that starts another automation with it. A function that only changes the person's own things may keep a mail address or a phone number a model read, such as a new contact's, but never a link or a host. A function that answers what it was given is not seen through. What such a text can still do is steer what a `think` step writes, or which way an `if` goes that asks about it; so what is sent is shown to the person whole, with its real recipient, on every run. A yes counts for that one call, never for the next run. Should iii's harness stop just while such a call is being made, the call is not made again, though it may still be shown to answer: once it is answered or gone, the run ends after half an hour and says to look whether it happened. In a run's own chat only the calls the run makes pass: whoever writes there with a model gets answers and no call. A question is answered by the next message in the run's chat: a worker that may call `harness::send` could write one, which iii's rules refuse to agents.

**A chat about a stranger's text.** A `chat` step starts a conversation of its own among the person's chats, for one mail or whatever else it is about.

- **The task is the automation's.** It is written out, and save refuses a `{{…}}` in it. The text goes in between two marks nobody can guess, as material and not as a task, with iii's own signs for files, skills and items broken up. A field that is missing is left empty.
- **It calls nothing.** What one message allows lasts for one turn, and iii's console allows everything with each, so the limit is an agent profile's (`chatAgent`), which lasts as long as the chat. That profile has `functions_policy` with an empty `allow`; with any other no chat is started. What is left is a link in an answer: it is opened only by a click, and can carry no more than the chat knows, which is the text, the task and what the person writes. This worker holds these chats too: while it runs, the harness asks it before each turn and call of theirs, a chat that no longer runs as such a profile does not go on, a message with a system prompt of its own included, and no call in it passes. A copy of the chat is a chat of its own, and this worker doesn't hold it. Picking another agent in iii's console starts a new chat with a summary of this one, and that chat has the other agent's limits.
- **iii's memory stays out of it.** The chat names a memory bank that cannot exist, so iii's `memory` worker learns nothing from it and hands it nothing, unless the person picks a bank in that chat.
- **It says whose text it is.** From its start the chat shows a line that somebody else wrote the text and may steer the answer, and one more when somebody chooses full access, which changes nothing. Its metadata has `holds_text_of_others: true`, for whoever reads chats: an agent that finds the text there sees no marks around it.
- **Where the text goes.** To the model through `llm-router`, which keeps it in the engine's traces, and into the chat, until the person deletes it. `chatTokens` holds for that chat, not for a side chat opened beside it.

An item that got no chat is told: its step says why in the run's own chat, and the person gets one message, once an hour at most, with how many there were and that they are in Apps. A run with such a step that fails is told too, since nobody knows what it left; one the person stopped is not. A message that did not go out is tried again each hour, and until then the automation's page shows the number. Where nobody can say whether it went out, it counts as told. Should this worker stop right after sending it, it may come twice. The day's limit counts the last 24 hours.

What it does not do: catch up on an event raised while this worker was away (events built on `changes()` wait while nobody observes them); run steps side by side; pass on an answer over the harness's limit (256 KB), which fails the step.

`think` steps send their prompt to the model in the settings through `llm-router`, which keeps it in the engine's traces, whatever this worker's own trace setting.

## Functions

`runsLeft` counts older saved runs beyond the latest 20. When `leftOutUnavailable` is true, the number of items without a chat or runs that ended early could not be read.

| Function | Does | Fails with |
| --- | --- | --- |
| `apps::list` | Every app, automations first and iii's own parts last: a title, one sentence, since when it is connected, and how many tools, events, schedules, web addresses and reactions it has | `CallFailed` |
| `apps::get` | Everything about one app, by the name `apps::list` gives | `AppNotFound`, `CallFailed` |
| `apps::map` | Only for the page: for each egress route a diagram from the accounts to the exit nodes, and the apps that take none. `unread` names what is missing since its worker did not answer |  |
| `apps::automations::save` | Stores an automation, or changes one by its `id` and the `revision` it was read at. A change replaces the whole automation; the question for the person's yes says what is different, as far as the line has room, and counts the rest, or that it could not be compared. Answers which functions ask the person first | `NotSaved`, `NoSuchAutomation`, `ChangedMeanwhile`, `CallFailed` |
| `apps::automations::list` | The automations, whether each is on, and why one was stopped | `CallFailed` |
| `apps::automations::get` | One whole: definition, diagram and latest runs; for the page and its own chat | `NoSuchAutomation`, `OnlyItsChat`, `CallFailed` |
| `apps::automations::check` | The steps whose function would not take their arguments, in what is saved and in the runs under way: for after a worker was changed. Names only, never a value | `CallFailed` |
| `apps::automations::switch` | On, off, or out of the list; nothing is deleted for good | `NoSuchAutomation`, `ChangedMeanwhile`, `NotAllowedHere`, `CallFailed` |
| `apps::automations::run` | Starts one now | `NoSuchAutomation`, `NotAllowedHere`, `NotStarted`, `CallFailed` |
| `apps::think` | A running automation's question to a model; refuses every other caller | `NoAnswer` |
| `apps::start-chat` | A running automation's chat with an agent; refuses every other caller | `NoChat`, `CallFailed` |
| `apps::hold-chat` | The harness's hook for the chats of automations: one a run started goes on only as a profile that may call nothing, and no call in it passes; in a run's own chat only the run's calls do |  |
| `apps::automations::open-step` | Whether a call the harness is about to make is the open step of a run that reads mail, tickets or a calendar; answers `agent-guard` alone, once for each call, and every doubt is a no |  |
| `apps::tell` | A running automation's message to the person; refuses every other caller | `NotTold`, `CallFailed` |

`apps::list` and `apps::get` read the engine's lists of workers, functions and observers, one call each whatever the number of apps. `CallFailed` means one of those lists could not be read. When the automations saved here cannot be read, `apps::list` answers the other apps with `automations_unread: true`, and `apps::get` of an app the engine does not know fails with `CallFailed`, since it may be one of them.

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

## Console page

An **Apps** page in iii's console. The list has automations first, then apps, then **Part of iii** folded away, and a search over names and sentences. An automation's row says when it last ran and what came of it, and whether it is off or was paused. A row opens the app in the same page: its diagrams, what starts it with the next time, what it can do and what that does in the person's name, what it announces and who reacts, a way to its settings form, and its instructions for agents. A part the app has nothing of is not shown. While there is no automation, the list says how to describe one; where the engine's rules refuse `apps::automations::save` to agents (`canSave` of `apps::automations::list`), it says that building them comes with a later update instead, until they no longer do. The page follows `apps::on-changed` and asks for nothing on a timer but what could not be read; what it shows stays while it reads again. Back on the page in the same tab, the list and an app you opened are there at once as they were last read, with **Updating…** until the fresh answer is there, or how old they are when none could be had; right after an automation was switched, run or removed they are read afresh instead. Until then an automation cannot be switched, run or removed. The tab keeps them in memory for an hour, with each automation's last run (its chat's id and, when it failed, why), but never the whole definition of an automation or its list of runs, and nothing in the browser's storage. The open app and the search end with the visit.

An automation saved with `apps::automations::save` also has a switch, **Run now** (where its steps need nothing of the event that starts it; a scheduled one reads the present day), **Remove** (which asks first, and says how to have it back), why it was switched off when the worker did that, and its latest runs: how each stands, when it started, why it failed, and a way to its chat where the console can open one. It shows a run that began or ended by itself; what happens in between, such as your answer in a chat, on **Refresh**. When the automations cannot be read, the page says so at the top, and what it does not show for it, with **Try again**; it also tries again by itself, at first after five seconds, then every half a minute.

A diagram runs left to right where it fits and top to bottom on a phone. Lines that return to an earlier step are dashed. Its boxes are a list of buttons in reading order, and each says where it leads, so it works from the keyboard and a screen reader. `ui/src/diagram` draws any `Diagram` and knows nothing of iii.

**Map**, beside the list, shows where each app's traffic is set to leave, and for which accounts: one chain per egress route, from the accounts over the apps to the route and its exit nodes, then the apps that take none, and those of which nobody said, as while web-sessions is away. Only accounts signed in on a website can take a route. A route says whether it is up, as iii's `tailscale` reports it, and one that is set but not on the engine says that. It shows what is set in web-sessions, never where traffic went; a worker that sends its own traffic through a proxy by other means stands under **Directly** all the same. It is read again when an app comes or goes and when the person comes back to the tab.

## Events

| Event | Reports |
| --- | --- |
| `apps::on-changed` | An app came, went, or changed what it offers or reacts to, or an automation ran: `apps`, how many there are now |

It says that something changed and not what: read `apps::list` again. It is raised at most twice a second for the apps, and once more for each run that begins or ends, only while something observes it, and once after the first observer arrives. The next time a schedule runs is no change.

## Permissions

`apps::list` and `apps::get` only read what the engine tells any worker, so agents may call them without approval. `apps::automations::list`, `get`, `check`, `switch` and `run` need none either: they reach nothing the person did not see saved.

**Put `apps::automations::save` in approval-gate's `always_ask`.** A run is asked for call by call, but a call that needs no approval, such as fetching a page, can carry what the run read to an address, and a saved mistake does so every time, long after the chat. The approval shows one line: what starts the automation, the addresses and recipients written in it, what it calls and, for a change, what is different, with a count of what did not fit in the 256 characters the gate shows. A run has the deployment's own rules for agents, not those of the chat that saved it; the automation keeps that chat's id (`savedIn`).

A deployment that also asks before `switch` and `run` shows a line for them: the automation's name; for switching on and starting also where it reaches and what it calls, and for switching on what starts it. They name no revision, so a yes is for the automation as it is when it is given; a change in between is a `save`, which asks for itself.

`apps::map` answers only the worker's own page: it names the person's accounts and exit nodes, and which site leaves where, which web-sessions tells no agent.

`apps::on-changed` and `apps::on-engine-changed` are for the engine and this worker; agents may not call them. The worker listens to the engine's own news only while somebody observes `apps::on-changed`, such as an open page, and looks at most once a second; what browser tabs register is left out by the engine, and the calls of `apps::on-engine-changed` leave no line in the log.

## Observability

Each call is one wide event with the number of apps or the app asked for. Inputs and outputs stay out of the engine's traces.
