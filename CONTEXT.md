# Vocabulary

**Engine**: the iii program. It knows which functions exist and passes calls between workers. It holds no credentials and does no work itself.

**Worker**: a program that connects to the engine and offers functions. Everything in this repository is a worker.

**Function**: a named thing that can be called, such as `reader::read`. The only primitive.

**Call**: run a function now.

**Observe**: run one function whenever another runs. Events are functions their source calls, so reacting to an event is observing it.

**Host**: a machine workers run on. Hosts dial out to the engine: a server, a laptop, a phone, a customer's cloud.

**App**: the word people see. A package that adds functions, events, pages and the accounts it needs. In code it is a worker.

**Account**: one sign-in to an outside service, such as a second mail inbox. Functions take the account as an argument.

**Rule**: a function that answers continue, deny or hold before a call runs.

**Automation**: a workflow of plain steps with waits, started by an event. Distinct from iii's own `workflow` worker, which orchestrates agent sessions.
