# Vocabulary

**Engine**: the iii program. It knows which functions exist and passes calls between workers. It holds no credentials and does no work itself.

**Worker**: a program that connects to the engine and offers functions. Everything in this repository is a worker.

**Function**: a named thing that can be called, such as `reader::read`. The only primitive.

**Call**: run a function now.

**Contract**: a function's id, typed input, output and failures (`defineFunction`). The worker that offers the function and every caller use the same one.

**Wide event**: one structured log record per unit of work, holding everything learned during it: the invocation's fields, its outcome, its trace id. In code it is what `EvlogLogger` writes to.

**Session**: a unit of work wider than one invocation, such as a chat thread, with one wide event of its own (`defineSession`).

**Observe**: run one function whenever another runs. Events are functions their source calls, so reacting to an event is observing it.

**Host**: a machine workers run on. Hosts dial out to the engine: a server, a laptop, a phone, a customer's cloud.

**App**: the word people see. A package that adds functions, events, views and the accounts it needs. In code it is a worker.

**View**: one interactive piece an app ships, shown in a sandbox: an HTML file named on one of its functions, which MCP hosts draw beside that function's result (an MCP App). It may call only its own app's functions.

**Service**: an outside product people sign in to or hold a key for, such as Todoist. One worker offers its functions; the `connect` worker holds its accounts. `pnpm new-service` starts one.

**Suite**: services that share one sign-in, such as Gmail and Drive in the suite `google`. An account belongs to the suite, and a person turns on the suite's services for it. A service on its own is a suite of one.

**Account**: one sign-in to a suite, or one key, with a name, such as `work` for a second mail inbox. Functions take the account's name as an argument and use the suite's default without it.

**Layer**: what callers use for one kind of thing, whatever service is behind it. iii's stock workers are layers (`llm-router`, `judge`, `database`), taking backends as provider workers or settings entries. A layer of this repository is a worker tagged `layer`, named for what it serves (`photos`, `watching`), that finds its backends one of two ways: named in its settings (`photos`), or by the function ids they serve (`watching`).

**Backend**: what sits behind a layer and does the work for one service. Behind a layer of this repository it is a worker serving the layer's backend contract under its own name (`google-photos::photos::*` behind `photos`), beside its own functions for what only its service does. In `photos`, a **library** is a settings entry naming a backend worker and an account.

**Rule**: a function that answers continue, deny or hold before a call runs, or skip when the call is not its business. Its sentence is what a person reads.

**Guard**: what makes a function ask the rules (`rules::decide`) after its input is decoded and before its handler runs (`guard()` in `iii-effect`). An agent's call through the harness is decided first by iii's `approval-gate`, whose policy is the same rules (`rules::check`); the guard then only refuses what a rule refuses. So it is for a call the gate runs itself after a person's yes, for a client outside iii's chats. Every other caller is decided by the guard, agents reaching in through MCP included, and their held calls are refused.

**Hold**: a rule's answer that a person has to decide. An agent's held call waits in its turn, in `approval-gate`'s pending list, until a person answers; a call held by the guard is refused, saying so, because nothing can wait for it.

**Automation**: something that happens by itself, started by an event or a schedule: usually a worker with a flow, or a plain function when it is one call. Distinct from iii's own `workflow` worker, which orchestrates agent sessions.

**Flow**: the stages a thing moves through and where each may go next, declared with `iii-effect-flow`. The declaration is also the automation's picture.

**Stage**: one step of a flow: work (tried in the background), a question for the person, a wait until a time, or an end.

**Record**: one thing a flow handles (a mail, a capture), kept in `state` with its stage, its data and its history.
