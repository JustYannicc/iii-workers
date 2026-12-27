# iii-effect

Write iii workers in [Effect](https://effect.website) 4, with one [evlog](https://evlog.dev) wide event per function invocation. Every worker in this repository uses it; [`workers/greeter`](../../workers/greeter) is the example to copy.

## A worker in four steps

```ts
import { Effect, Layer, Schema } from "effect";
import {
  CallFailed,
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";
// Another worker's contract, imported from its package.
import { price } from "pricing/contracts";

import manifest from "../package.json" with { type: "json" };

// 1. The contract: id, typed input, output and failures. Callers import it too.
class OutOfStock extends Schema.TaggedError<OutOfStock>()("OutOfStock", {
  sku: Schema.String,
}) {}

export const reserve = defineFunction({
  id: "shop::reserve",
  description: "Reserves stock for an order.",
  input: Schema.Struct({ sku: Schema.String, quantity: Schema.Int }),
  output: Schema.Struct({ reservation: Schema.String }),
  // Its own failure, and pricing failing for any reason of its own (timed out, not running).
  error: Schema.Union([OutOfStock, CallFailed]),
});

// 2. The handler: input arrives decoded, fields go on the invocation's wide event. It must return
// the contract's output and may fail only with what the contract declares; anything else does
// not compile.
const reserveLive = implement(reserve, ({ sku, quantity }) =>
  Effect.gen(function* () {
    const log = yield* EvlogLogger;
    log.set({ order: { sku, quantity } });
    const quote = yield* call(price, { sku });
    log.set({ order: { price: quote.amount } });
    return { reservation: `r-${sku}` };
  })
);

// 3. The worker: a scoped connection to the engine in III_URL, named and versioned by its package.
const worker = layer({
  name: manifest.name,
  version: manifest.version,
  description: "Reserves stock.",
});

// 4. Serve until SIGINT or SIGTERM.
runMain(serve(reserveLive).pipe(Layer.provide(worker)));
```

`pnpm new-worker <name>` copies [`workers/greeter`](../../workers/greeter) into a renamed worker that passes every check; start there.

**Numbers are `Schema.Finite` or `Schema.Int`, never `Schema.Number`.** `Schema.Number`'s JSON form admits the strings `"NaN"`, `"Infinity"` and `"-Infinity"`, so the engine, the console and every agent would accept them, and the field's description disappears. `defineFunction` and `defineSettings` throw at startup on a schema that admits them, naming the place.

## Settings

Anything a person might want to tune is a setting: declared once, changed in iii while the worker runs.

```ts
import { Effect, Layer, Schema, Stream } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

export const settings = defineSettings({
  description: "How shop::reserve reserves.",
  schema: Schema.Struct({
    holdMinutes: Schema.Int.annotate({
      title: "Reservation time (minutes)",
      description: "How long to hold an item before releasing it.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
    // A secret by reference only; resolve it with secrets::resolve when it is needed.
    apiKey: SecretRef.annotate({
      title: "Shop key",
      description: "The key the shop uses to check requests.",
    }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://SHOP_API_KEY"))
    ),
  }),
});

// In a handler: the current value, decoded and typed.
const holdFor = Effect.gen(function* () {
  const current = yield* settings.get;
  return current.holdMinutes;
});

// Code that must react (rebuild a client, move a schedule): every accepted change, as a Stream.
const follow = (
  rebuild: (value: typeof settings.schema.Type) => Effect.Effect<void>
) => settings.changes.pipe(Stream.runForEach(rebuild));

// The worker: the settings layer sits between the functions and the connection.
runMain(
  serve(reserveLive).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
// In tests: settings.of({ holdMinutes: 1, apiKey: "secret://TEST" }) instead of settings.layer.
```

A person changes a setting with `configuration::set` (from any caller allowed to, such as `pnpm call configuration::set '{"id":"<entry>","value":{…}}'`), or by editing the engine's `config/<id>.yaml`. The schema is registered with the entry, so the configuration worker validates every change against it. The same settings appear under **Settings** in ADE. The worker supplies its own form through `metadata.ui_form` and a separate script registered with `host.configForms.register`. No page is required. The script is offered to ADE as an asset of kind `form`, which ADE downloads only when somebody opens these settings. An ADE that does not know the kind refuses it and gets the same script as kind `script`, which it downloads whenever it opens. The worker asks again each time ADE comes back, so an update of ADE needs no restart of the workers. If ADE fails to load the script, the worker logs a warning and offers it again the next time it reconnects to the engine. ADE owns the draft, validation, save and reset. Give each field a title with its unit and one sentence describing the effect of changing it, in the words of [the word list](https://github.com/JustYannicc/iii-workers/blob/main/docs/setting-words.md). The form leaves secret references and environment templates alone.

To add a report to the shared form, build `ui/settings.tsx` alongside `page.tsx` and `styles.css`. Give `defineSettings` the option `form: new URL("../ui/dist/settings.js", import.meta.url)`. Its public script replaces the generated one. In that script's default export, call `registerSettings(host, worker, { children: report })` from `iii-effect-ui/settings` with the report as a React node. Keep the page registration in `page.tsx`. ADE uses the last form it loads for each ID, so registering a second form can hide the first. See [Package Updates](../../workers/package-updates/ui/settings.tsx).

Group long forms with `sections: [{ title: "Limits", fields: ["maxItems"] }]`. The first group and groups with errors open by default. Use `itemTitles: { instances: "name" }` to label a list item with a public string field. A field outside every group stays visible under Other settings. Use `emptyWarnings` to explain what clearing a field will stop. Fields listed in `readOnlyFields` appear with their nested values in the form without editing controls. This only affects the form and does not restrict configuration calls.

For a chat model setting, add `chatModels: { model: "Off" }` to `defineSettings`. The key names the field and the label describes what an empty string does. The form asks its own worker for the router’s chat catalog when it opens and on Refresh. A saved model stays visible even if the router is unavailable.

A worker that starts before setup is complete can name fields in `requiredForUse`, such as `["vault"]`. The form flags empty values in the draft and the status panel. An empty default still lets the worker start. The entry uses the service display name and the form shows the same mark as Connections.

When Compose starts the worker, `III_COMPOSE_FILE` names the server definition and `III_WORKER_NAME` identifies its container. The worker checks that container’s `config_override` on each status read. Only field paths declared in its public schema reach the form. A dictionary is marked as a group to keep its keys private. The form shows the current value and marks where the server will reapply a value at restart. If the file cannot be read, the form says so.

The status panel reports when this process last read its settings, a rejected read or a retry, and the last completed public call. A successful call does not prove an account is connected. For choices that must stay on the host, `operator: [{ env: "SHOP_ORIGIN", title: "Shop address", description: "Only the operator can choose where the key goes." }]` reports whether the variable was set at startup. It never returns the value.

What the layer does, from that one declaration:

1. Starts the worker on the defaults at once (unless it was told to `wait`, below): it never waits for the engine, and keeps running while the engine or the configuration worker is away. Until the stored value has been read once, every invocation's wide event carries `settings.defaults: true`, so a call served on the defaults says so.
2. Calls `configuration::ensure` with the entry id (the worker name, or `III_CONFIG_NAME` when Compose sets it), the description and the JSON Schema derived with `jsonFormat`, each field's default filled in. While that cannot reach the configuration worker it tries again, from every 2 seconds, doubling, to once a minute; the first such failure is one wide event with `settings.defaults: true` (`failure: SettingsUnavailable`, `settings.step: "ensure"`). A refusal (a code naming `invalid`, `forbidden`, `denied` or `schema`, in any case) is one such event each time (`failure: SettingsRejected`) and is not retried; the worker goes on to read.
3. Registers `<worker>::on-config-change` (typed input: the change notice; typed output: `{ changed }`) and observes `configuration::on-updated` for its own entry, retried like `ensure` (`settings.step: "observe"`), each failed attempt leaving nothing behind; once it observes after a failure it reads again, for a change it missed. Observing never holds up the first read. Deny the function to agents in `iii-permissions.yaml`.
4. Reads the entry with `configuration::get` and `raw: true`, so a `${VAR}` placeholder in a value stays as written and never expands into a secret. It reads at start, once more as soon as its observer is active (a change made before that reached no notice), on every change notice, every time the connection to the engine comes back (a change made while the worker was disconnected is applied then), and again after a read that failed for a passing reason (a timeout, the configuration worker not running), with the same backoff.

`settings.loaded` says whether the stored value has been read once since start; until then `get` gives the defaults. A worker whose defaults are looser than what a person stored checks it first (the rules worker refuses to answer until it is true).

`defineSettings({ description, schema, wait: "10 seconds" })` holds the settings layer, and so every function served on it, until the stored value has been read once or `wait` has passed; then it starts on whatever it has. Waiting means a worker whose engine or configuration worker is slow serves nothing for up to `wait` after every start; not waiting means its first calls may run on defaults looser than the stored limits (their events say `settings.defaults: true`).

Every read is one wide event: `settings.entry`, `settings.trigger` (`start`, `reconnect`, `retry`) or `settings.change` (the notice: event type, the notifying invocation and its time), and `settings.changed`, the names of the settings whose value changed. Values never go on an event. `changes` emits only when a value changed.

Defaults, stored values and new versions combine by one rule:

- Defaults live in the schema; the first start stores them, and from then on the stored value wins.
- A stored value is decoded with the running worker's schema: a field it lacks takes its default, a field the schema no longer has is ignored.
- A value that does not decode is refused as a whole: the worker keeps its last good value (the defaults at start) for every field, not just the one that no longer fits, and the refusal is a failed `<worker>::on-config-change` wide event (`failure: SettingsRejected`).
- After a schema change, `configuration::ensure` keeps the stored value without checking it, and the configuration worker may then refuse to read it (`SCHEMA_INVALID`) before the worker's own decode runs: the same refusal, until someone sets a value that fits.
- Two copies of a worker on different versions each `ensure` their own schema at start, so the entry's schema is whichever started last. Roll a schema change out to every copy.

Most invalid values never get that far: the configuration worker validates every `set` and file edit against the registered schema and answers `SCHEMA_INVALID` to whoever made the change. The worker's own decode catches what JSON Schema cannot express, and a stored value left over from a different schema.

A worker has one settings declaration, with every setting in its schema: a second `defineSettings` layer in the same worker fails at start, saying so. (As fixed values in tests, any number of declarations can be provided side by side.)

What belongs in settings: values a person tunes without a code change, such as words, limits, intervals, schedules, models and feature switches. What stays out: behaviour (code), and secrets, which a setting names as `secret://NAME` or `env://NAME` (`SecretRef`), the convention iii's own workers use, and which the worker resolves through `secrets::resolve`.

## Views

A function can show its result to a person: name a view on its contract, and MCP hosts (Claude, VS Code, T3 Code, [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) hosts generally) draw it beside the call. A view is one HTML file in the worker's `views/` folder.

```ts
export const greet = defineFunction({
  id: "greeter::greet",
  description: "Greets the given name and shows the greeting in a view.",
  input: Name,
  output: Message,
  view: "greet", // workers/greeter/views/greet.html
  readOnly: true, // it changes nothing, so its view may call it again
});

export const shout = defineFunction({
  id: "greeter::shout",
  description: "Puts a message in capitals. Only the greeting's view calls it.",
  input: Message,
  output: Message,
  visibility: ["app"], // MCP hosts hide it from the model; it refuses nobody
  callers: "any", // its view calls it through mcp-apps, where every call is an agent's
  readOnly: true, // optional here: views may call ["app"] functions either way; MCP hosts see the hint
});
```

Serve them as usual (`serve(greetLive, shoutLive)`); nothing else changes. The output still matters: agents and MCP hosts without views see only that.

### The HTML

One complete HTML document, with its scripts and styles inline. Every view gets `iiiView()`, put at the top of its head when it is handed out; nothing to import or build.

```html
<h1 id="greeting">…</h1>
<button id="shout" type="button">Shout it</button>
<script>
  iiiView().then((view) => {
    view.onResult((output) => (greeting.textContent = output.message)); // the function's output
    view.onError((message) => (greeting.textContent = message)); // it failed or was cancelled
    shout.onclick = async () => {
      const { message } = await view.call("greeter::shout", {
        message: greeting.textContent,
      });
      greeting.textContent = message;
    };
  });
</script>
```

| `view.` | What it is |
| --- | --- |
| `onInput(f)` | Runs `f` with the function's input once the MCP host sends it, at once if it already has. MCP hosts send the input before the result; keep it if a later `call` needs it. |
| `onResult(f)` | Runs `f` with the function's output (its structured content) once the call finished. |
| `onError(f)` | Runs `f` with a message when the call failed or was cancelled. |
| `call(id, input)` | Calls a function of the same app by its id; resolves with its output, rejects with its failure's message. Which calls are allowed is below. |
| `host` | The MCP host's answer to the handshake: `hostInfo`, `hostCapabilities`, `hostContext` (theme, styles). |

The MCP host's theme arrives as `data-theme="light|dark"` on `<html>` and its colours and fonts as [standard CSS variables](https://modelcontextprotocol.io/extensions/apps/overview) (`--color-background-primary`, `--color-text-primary`, `--font-sans`, …); give each a fallback. `iiiView()` reports the page's height so the MCP host sizes the frame. For more of the protocol (input while it streams, display modes, messages into the conversation), use the official [`App` class](https://www.npmjs.com/package/@modelcontextprotocol/ext-apps) instead; it is about 150 KB compressed, `iiiView()` about 2.

`view` also takes the resource fields of MCP Apps, passed to MCP hosts as written: `view: { name: "board", csp: { resourceDomains: ["https://esm.sh"] }, permissions: { clipboardWrite: {} }, prefersBorder: true }`. A view reaches no network address unless `csp` names it. Several functions may name one view; its fields must then be the same on each.

### What the declaration becomes

Function metadata the engine stores and lists (`engine::functions::list`), a convention of this repository that any door or page can read:

| Key | On | Value |
| --- | --- | --- |
| `title` | a function with `title` | What a person calls it, which the iii app, the registry and MCP hosts show: 1 to 40 characters on one line without a period at the end, beginning with a verb (an event's says what happened). A worker with one of another form does not start. |
| `ui` | a function with a view, or with `visibility` | `{ resourceUri: "ui://<worker>/<view>.html", visibility }`, the shape of MCP Apps' `_meta.ui` on a tool, so it passes on untouched. Without a view, `{ visibility }` alone. `visibility` defaults to `["model", "app"]`. |
| `ui_read` | a function with a view | The function that hands out the view: `<worker>::ui-read`. |
| `read_only` | a function with `readOnly: true` | `true`. Doors pass it on as MCP's `readOnlyHint`. |
| `callers` | a function with `callers` | `"app"` or `"any"`. `mcp-apps` never offers a `callers: "app"` function. |
| `caller_bound` | a function with `callerBound: true`, `callers: "app"` or `approvedBy` | `true`: it acts on who calls it, so approval-gate never holds a call of it to run itself. See [Who may call it](#who-may-call-it). |
| `returns_credential` | a function with `returnsCredential` | Who its answer's credential is for. No agent may call it: `pnpm check:worker` holds it to agent-guard's default deny list and to a `!` rule in its worker's `iii-permissions.yaml`. |
| `approved_by` | a backend's write with `approvedBy` | The hub function that asks the person for it, so a listing of the engine's functions tells a write asked at its hub from one that skips the person. |
| `called_by` | a `deletes_for_good` write with `calledBy` | Who calls it, and why that is not an agent: it asks for no approval, so a listing tells it from one the gate has to ask about. |

`serve` adds `<worker>::ui-read` (marked `internal`, so default listings hide it) when any function it serves has a view: given `{ uri }`, it answers `{ uri, mimeType: "text/html;profile=mcp-app", text, _meta? }`, with `iiiView()` in the text and the view's resource fields in `_meta.ui`, or fails with `NoSuchView`. Its contract is `viewReader(worker)`. A worker serves all its views from one `serve` call; a second with views stops the worker at start, as does a view whose file is missing.

**A view is not private.** Any connection to the engine can call `ui-read`. Put nothing in the HTML you would not publish; fetch what is private through a function call.

### What a view may call

MCP hosts let a view call only the MCP server that showed it. [`mcp-apps`](../../workers/mcp-apps) gives each app its own address, so a view reaches only its own app's functions that have `ui` metadata, and never one that is `callers: "app"`, `returnsCredential`, `private` or `internal`. Of the rest, until rules decide per call:

- **view-only functions** (`visibility: ["app"]`) are offered to views;
- **read-only functions** (`readOnly: true`) are offered to views;
- **anything else** is offered to the model alone, and MCP hosts that follow the standard refuse it to a view.

The door cannot tell a view's call from the model's: an MCP host forwards both the same way, and nobody at the door is proven. So the door treats every call as an agent's: before it runs, it asks `agent-guard` and then `approval-gate`, as the agent harness does, and a write waits for a person there. A view-only function is therefore one an agent may call, and says `callers: "any"`. The third rule holds only in MCP hosts that enforce it (T3 Code does; the reference host does not). Each call is an ordinary engine call, so `serve`'s checks apply to it as to any other.

### Who may call it

`visibility` is a listing hint for MCP hosts. It refuses nobody: another worker and `iii call` reach a `visibility: ["app"]` function as they reach any other. What refuses is `private` (the engine) and `callers` (`serve`). Measured on a scratch engine, iii 0.27.1 with `ade` 1.11.10: one function of a probe worker per row, called by each caller in turn, answering the name the engine gave it:

| A function marked | the worker itself | another worker | its page in iii's console (`browser:<id>`) | its views, through `mcp-apps` | `iii call` (`iii-cli:call`) |
| --- | --- | --- | --- | --- | --- |
| nothing, or `visibility: ["app"]` | runs | runs | runs | runs when the door offers it, `agent-guard` and `approval-gate` allow | runs |
| `internal: true` | runs | runs | runs | not offered by the door | runs |
| `callers: "app"` | runs | refused (`denied`) | runs | not offered by the door; `mcp-apps` calling it is refused (`denied`) | refused (`denied`) |
| `private: true` | runs | refused (`FORBIDDEN`) | refused (`FORBIDDEN`) | not offered by the door | refused (`FORBIDDEN`) |

An agent's session was not part of that run: iii's `harness` worker makes the calls a session asks for, so the session is another worker here, refused by `callers: "app"` and `private`. `callers: "any"` says on purpose that any worker may call a function; `pnpm check:worker` asks every function marked `visibility: ["app"]` (and not `private`) to say one or the other.

`callers: "app"` lets in the worker and any `browser:` connection of its namespace, and refuses everyone else, `mcp-apps` included, and a call the engine names no caller for. Where that stops:

- **The door.** Nothing at `mcp-apps` proves a person: a view's call arrives as the model's does, and any HTTP client that reaches the address, a worker included, passes too, since the door has no sign-in. So the door never offers a `callers: "app"` function, and every call it does run is an agent's: `agent-guard` and `approval-gate` decide it first. A person acts on a page-only function in the console, which calls over the worker port.
- **The console.** Every page in a console tab calls under the tab's one `browser:` name, so another worker's page passes too: the name says that a page called, not whose.
- **The names.** The worker is the one the engine has under its name (`III_WORKER_NAME` when set) in this worker's namespace. A call another worker delivers on the worker's behalf (an observer's activation, a cron tick, a route, a queue's consumer), whose caller is that worker: do not mark such a target `callers: "app"`.

So it keeps other workers, agents' sessions and the door out. The engine has no marking that admits a worker's own page and keeps other workers out; [docs/upstream.md](../../docs/upstream.md) records it.

`callerBound: true` says a function acts on who calls it: it refuses callers by name, keeps its caller's name with what it stores, or answers each caller with its own. approval-gate can keep a call from a client outside iii's chats and run it itself after a person's yes; the function then sees `approval-gate` as its caller, so the gate never holds a call of one that says this (`caller_bound: true` in its metadata). `callers: "app"` and `approvedBy` imply it. Where a handler reads the caller and a call the gate runs is still as right as any other worker's, the contract says why instead, `callerBound: { no: "It only logs who asked." }`, and nothing is registered; `scripts/caller-bound-no.json` lists it with that reason. `pnpm check:worker` asks for one or the other wherever a handler reads the caller. The mark refuses nobody: it is for whoever would call in another's place.

`callerIs(allowed)` is the check itself, for a handler that decides by caller in its own way (connect's pages answer only the `http` worker, and so does `mcp-apps`); `appCaller(worker)` is the test `callers: "app"` uses. `callerName` is the name of the worker that called, for a handler that keeps it or answers each caller with its own. `callerConnection` is the id of the connection that called, for a handler that asks the engine itself which worker holds it: from the invocation iii vouches for, never from the payload, and `undefined` for a call through an observer. `CurrentInvocation`'s `caller.worker` is for logs.

**How a caller is recognised.** By its connection, not only by its name. The engine sends the caller's connection id with every call, and the package asks it which worker, in which namespace, that connection is: `engine::workers::list`, and `engine::workers::info` for a connection the list leaves out, as a console page. The caller counts when that is the worker the call names, in this worker's own namespace. A call the engine makes itself, a cron tick or an event of its own, comes without a connection under the name `iii-engine` and counts as the engine's. An answer is remembered for the connection, so a caller costs one question and one list serves all the workers on it; a worker's calls of its own functions cost none. A connection the engine does not have, one of another namespace and a call without a connection are not recognised: `callerName` is `undefined` and `callerIs` refuses. A call that comes without its caller's name, as one made right after connecting can, is looked up in the engine's list by its connection, the one the engine says it came from and never a field of the payload.

**While the engine does not say who called.** It may answer late, right after a start above all, refuse its list (RBAC), or have no name for the connection yet. That is no refusal, so `serve` asks before the handler starts, for every function whose contract says who calls it matters (`callerBound`, either way, `callers: "app"` or `approvedBy`): again and again for 8 seconds, or 3 for a call without a name. Without an answer the call fails as `CallFailed{code: "caller_unanswered"}`, which proves that nothing was done: `neverLanded` is true of it, and the call can be made again. In the handler of a function that acts in a person's name (`onBehalf`, all but `nobody_else`) `call` does so by itself for what only reads, twice at most and each time with its whole timeout: the person's approval may be used up by then. What reads is a function whose contract says `readOnly`, and a call that says `reads: true`, as connect's kit does of a GET. A write fails instead, whoever's it is: the handler may have looked just before whether a thing is still what the person approved, and a repeat without that look could change, send or delete another. A handler that wants to try again makes the look and the write again, both. It never repeats a call that may have done something: any other code, and the same code passed on from further in, end it. A limit of your own around such a call (`Effect.timeout`) cuts a try off that may still act, so give `call` its `timeout` instead. `guard()` waits the same way before it asks the rules. The wide event says why in `callers.unrecognised`: `elsewhere`, `unidentified` or `unanswered`. `knownCaller` gives the name and the reason and never fails, for a handler to which the caller is a side matter or that says so in its own way; `settledCaller` is the same after the wait above. A caller that is not built on this package may take every failure for a call that did something: for it a contract says `answersUnnamed: true` beside `callerBound: true`, and after the same wait the handler starts, reads `unanswered` from `knownCaller`, which does not ask a second time, and answers in its own words that nothing was done. It must not read `callerName` or `callerIs`, which still fail the call then. The field does not go with `callers: "app"`, and with `guard()` the call still fails. In a handler of any other function `callerName` and `callerIs` fail the call when the engine does not say.

**A console in a namespace of its own.** `layer({ …, pagesFrom: "console" })` also takes pages from the namespace it names. Such a page is a connection whose name starts with `browser:` and which the engine has under that name in that namespace. Only the check for `callers: "app"` lets it in: `callerName` is `undefined`, `callerIs` refuses it, `guard()` sends no name, `knownCaller` says `console` and the wide event has `callers.page`. Any other worker of that namespace stays refused, whatever its name. It is off by default, and it trusts every connection the engine lets into that namespace, so set it only where the engine decides who gets there, as `gateway` does for the console of a managed pool.

In tests, `testLayer({ caller: { worker, recognised } })` says what the engine would.

### Where it shows, and the sandbox

In an MCP host, the host's sandbox holds the view: a frame of its own, the network rule from `csp`, device permissions from `permissions`. What that protects is the host's business.

On our own Apps page (not built yet), views will first run in a frame with `sandbox="allow-scripts"` and the HTML passed in directly, with the network rule written at the top of the HTML. That departs from the MCP Apps specification, which wants the view on an address of its own with the rule sent as a header, and until views move to such an address:

- a view has no browser storage, and loses what it keeps across a reload;
- an outside service that answers only known origins refuses its requests, which carry none;
- a rule written into the HTML is weaker than a header: a view can send its own frame to another address and carry data out in that address;
- engine and tailnet addresses are refused whatever a view declares, but nothing stops a view from showing a person something misleading.

Whatever shows it, a view reaches every address its `csp` names. One that names the engine's http worker reaches every route there, the door's other apps included unless the door refuses its origin (it refuses any browser origin a person did not list). Reading what a view declares before it is shown is part of managing views, which the Apps page will do.

### Seeing a view

Run the worker and [`mcp-apps`](../../workers/mcp-apps) (the door), then point an MCP host at the app's address: `http://<the http worker>/mcp/<worker>` (by default port 3111 on the engine's machine). The [reference host](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host) shows one without any account: `SERVERS='["http://127.0.0.1:3111/mcp/greeter"]' npm start`. A view's file is read again on every open, so an edit shows on the next call without a restart.

### Testing a view

Serve the functions on `testLayer({ name })` with `viewFiles(new URL("../views/", import.meta.url))` (views are otherwise read from `views/` in the folder the worker starts in), and `call(viewReader(name), { uri })` to get the HTML, where `name` is the worker's name (its package name) and `uri` is `ui://<name>/<view>.html`; `workers/greeter/tests` does this. `pnpm pack-worker` inlines every named view into `dist/index.js`, so the bundle has no `views/` folder, and fails when one is missing.

## Guard

With `guard()` provided, every function a worker serves asks the rules before it runs: after its input decoded and before its handler, it calls `rules::decide` (the `decide` contract, served by [`rules`](../../workers/rules)) and runs only when the answer is `continue`. Without `guard()` nothing is asked and `serve` behaves exactly as before; the guard is off by default until an announced change turns it on (see [Turning the guard on](#turning-the-guard-on)).

An agent's call through the agent harness is decided before it is made by iii's `approval-gate`, the harness's pre-call hook, which asks the same rules (`rules::check`) and holds the call in the agent's turn until a person answers. The guard is what covers everything else: another worker, a schedule, a queued delivery, a web request, a program, and agents reaching in through MCP. For a call from the harness the rules still refuse what a rule refuses, and let through what they would only hold, because the gate already asked (their `decidedByGate` setting). The same goes for a call approval-gate runs itself for a client outside iii's chats, after a person's yes (caller kind `approved`).

```ts
import { guard } from "iii-effect";

runMain(
  serve(reserveLive).pipe(
    Layer.provide(settings.layer),
    Layer.provide(guard()), // options: timeout (2 seconds), rulesEntry (found)
    Layer.provide(worker)
  )
);
```

A contract tells the rules what only the function knows, or says why it runs without asking. Whether a call only reads is taken from the contract's `readOnly` when its facts do not say, and a function that does not say it only reads counts as a write, as the gate's policy reads it from the engine:

```ts
export const send = defineFunction({
  id: "mail::send",
  // Facts about this call, from its decoded input: read or write, and the account it acts for.
  guard: { facts: ({ account }) => ({ account, effect: "write" }) },
  // …input, output, error
});

export const health = defineFunction({
  id: "mail::health",
  // Runs without asking. The reason is required and lands on every call's wide event.
  guard: { unguarded: "Reads nothing and changes nothing." },
  // …
});
```

What the guard does with the answer:

| Answer | The caller gets | The handler |
| --- | --- | --- |
| `continue` | the result | runs |
| `deny` | `CallFailed{code: "denied"}`, its message naming the rule, the rule's sentence and the reason | does not run |
| `hold` | `CallFailed{code: "held"}`, saying a person is needed. The guard cannot wait: an agent's call is held by approval-gate before it is made | does not run |
| the rules are away: not running (`function_not_found`), slower than `timeout` (`TIMEOUT`), stopping (`interrupted`), or not ready (`RulesNotReady`: they have not read their stored settings since they started) | `CallFailed{code: "rules_unavailable"}`, unless the function is listed in the rules' `runWhenRulesAway` setting | does not run, unless listed |
| an answer the guard cannot read (any other failure: a malformed decision, the question failing to encode) | `CallFailed{code: "rules_unavailable"}`; `runWhenRulesAway` does not apply | does not run |
| the function's own `facts` throw | `CallFailed{code: "invocation_failed"}`, naming only the error's name: a bug in the function | does not run |

A caller that is not on this package (`pnpm call`, an HTTP client through the `http` worker, the agent harness) sees the same code and message inside the failure envelope (see [Failures](#failures)). The invocation's wide event carries `guard.{decision, rule, reason, evaluated, ms}`, `guard.away` (the code) when the rules could not answer, `guard.unguarded` (the reason) for an unguarded function, and `failure: Denied`, `Held` or `RulesUnavailable`.

**What the handler sees.** `serve` provides the verdict around every handler as `GuardVerdict`, a `Context.Reference`: `{ decision, rule }` with `rule` the rule whose answer decided, or `undefined` when nothing was asked (no `guard()`, or the function unguarded). A handler only runs on `continue`. `rule` is absent when no rule decided: a default for the kind of caller, the rules switched off, a call approval-gate decided that a rule would only hold, or the rules away and the function listed in `runWhenRulesAway`. A function that should run only where one rule lets it through checks it first, so that rule is the only way in:

```ts
const verdict = yield* GuardVerdict;
if (verdict?.decision !== "continue" || verdict.rule !== "plays-from-own-storage") {
  return yield* new NotAllowed({ … });
}
```

A function the handler calls sees its own verdict. A guard refusal stops the call before the handler runs. A guarded contract can add a fixed `guard.refusalHint` to the refusal message so the caller knows which rule or setting to check even when the rules are unavailable.

**What leaves for the rules.** The function id; the caller (`worker`, when it is [recognised](#who-may-call-it), `function`, and `observer` when the call is an observer's delivery: a cron tick, a queue message, a web request); the facts; the input as the function's own schema encodes it; and the per-call metadata (the agent harness puts its session there, `{"__harness_session": "<id>"}`). Before they leave, the input and the metadata pass through `src/guard-view.ts`, and a value becomes `[REDACTED]`:

- where the contract holds it as `Redacted` (encoding would otherwise give back the secret itself);
- under a key the engine's own rule names as a credential (`password`, `api_key`, `authorization`, `secret`, `token`, a key ending in `_token`, …), or that rule with the key's punctuation and case taken away, so `accessToken`, `privateKey`, `x-api-key`, `pwd`, `cookie` and `jwt` count too;
- as a string that starts with an HTTP auth scheme (`Bearer …`, `Basic …`), whatever its key;
- as a credential in a URL's query (`?token=…`), by the engine's rule.

A secret in a URL's path (some webhook addresses are one) is not recognised. A secret a worker holds by reference (`SecretRef`, `secret://NAME`) travels as that reference and is never resolved on this path. Neither the guard nor `rules::decide` puts the input or the metadata on a wide event; the SDK's own trace of each call records its payload, redacted by the engine's rule only (`III_DISABLE_TRACE_PAYLOADS=1` turns that off for a worker). A rule's reason goes to the caller and onto both events, so a rule says what it saw in words (the function, the account), never by quoting input. A `facts` function that throws fails the call naming only the error's name, because its message may quote the input.

**When the rules are away.** The guard reads `runWhenRulesAway` (function names, `*` for any run of characters) from the rules worker's settings entry through the engine's own configuration worker, which answers while the rules worker is stopped. A person loosens one function there; every other guarded function refuses until the rules are back. Settings that cannot be read in `timeout`, or that do not decode, loosen nothing. The guard finds the entry as the deployment names it: under Compose, where this worker's own entry is `default-<worker>` (`III_CONFIG_NAME`), it reads `default-rules` first, then `rules`; without Compose, `rules`. Only an entry that does not exist (`NOT_FOUND`) sends it to the next name. `guard({ rulesEntry })` names the entry outright.

**What it does not see, and what it trusts.** Calls to functions served without `guard()`, and calls to workers not on this package, are not checked. A function calling a neighbour in the same worker is checked when the neighbour is served under `guard()`. The caller's name is the last link of a chain: a call an agent puts on a queue arrives as `queue`, and one that passes through another worker arrives as that worker. A program picks its own name when it connects. The guard trusts whoever serves `rules::decide` in its namespace: the engine gives a function id to the first worker that registers it, so a program on the engine's port that registers `rules::decide` while the rules worker is stopped answers in its place.

**What it costs.** One call to `rules::decide` per guarded call. From a laptop to an engine on another machine, with both workers on the laptop: 7.3 ms added to a median of 6.4 ms (300 calls each). In one process, without the network: 0.03 ms. On the engine's own host the round trip is about 1.4 ms (measured for the plan, not re-run here).

### Turning the guard on

Today a worker opts in with `guard()`. A later, announced change makes the guard the default for every `serve`. What a worker does before then:

1. Declare `guard: { unguarded: "…" }` on each function that must run when the rules cannot be asked, and `guard: { facts }` on each function whose rules need to know read or write, or the account.
2. Make sure its callers have a kind in the rules' `callerKinds` setting: a caller name no line matches is `unknown`, and `unknown` and `agent` calls are held when no rule answers.
3. Expect its functions to refuse while `rules` is not running, except those listed in `runWhenRulesAway`.

The package's own `<worker>::on-config-change` is unguarded: it only re-reads the worker's own settings. So is `<worker>::ui-read`: it hands out the worker's view files, which are public by design (see [Views](#views)), and a view that needed the rules to open would fail while they are away. A function with a view asks the rules like any other, and so does every function a view calls. `mcp-apps::mcp` is unguarded too: it forwards an MCP host's requests, asking `agent-guard` and `approval-gate` before each tool call as the agent harness does, and each function it calls asks the rules itself, with `mcp-apps::mcp` as the calling function, which the rules' default `callerKinds` count as an agent.

## Testing

`testLayer()` is a worker without an engine: serve your implementations on it (and stand-ins for the functions they call, as ordinary `implement`s) and `call` them. Calls go through the same decoding, failure path and wide events as on an engine, with trace and caller filled in as the engine would (a call made outside any invocation names no caller); a payload that is an object carries `_caller_worker_id`, the calling connection's id, which the engine writes into it over anything a caller sent: here a made-up id, one per caller, or the one a call names with `metadata: { __test_connection: "<id>" }`; `callerConnection` answers the same one. A list, a text or null gets none, nor does an activation, nor a worker's own function called from inside it; `onEvent` receives each wide event. iii's state worker is there in memory, so sessions work; pass one `memoryState()` to two test layers, one after the other, to test a restart. `intercept` runs around every call the layer sends (`proceed` makes it), told the call's `functionId`, `payload`, `dispatch` and queue action. A test that queues a call supplies the receipt through this interceptor. Otherwise the layer reports a missing queue provider. The interceptor can delay it, fail it with `CallFailed` (the state worker away, a `TIMEOUT`, a refusal), proceed and then fail (an answer lost after the work was done), or fail now and proceed later in a detached fiber (a call held up on a connection). `reconnects` is a stream the test drives to say the connection came back. `onObserve` receives each observer the worker sets up (`{ source, target, options }`); observers never fire here, so a test fires one by calling its target. A call with `metadata: { __test_observer: "<id>" }` arrives as an activation of that observer (`CurrentInvocation`'s `observer`), as an engine-delivered tick or event would, so a handler that acts only on the engine's delivery can be tested both ways; on an engine, only the engine sets it.

```ts
const events: WideEvent[] = [];
const worker = serve(
  reserveLive,
  implement(price, () => Effect.succeed({ amount: 3 }))
).pipe(
  Layer.provideMerge(
    testLayer({
      onEvent: (event) => {
        events.push(event);
      },
    })
  )
);
const result = await Effect.runPromise(
  Effect.result(call(reserve, { sku: "a", quantity: 1 })).pipe(
    Effect.provide(worker)
  )
);
```

Wait for what a test asserts, never for a fixed pause: a loaded machine outlasts any pause. `waitFor(what, done, { seen })` checks `done` (a function or an Effect) every millisecond of real time, so it works on `TestClock` too, and dies after 30 seconds, failing the test, naming what it waited for and what `seen` shows. For something the code does next in the background (an observer set up, a row deleted after the caller has its answer), wait for that thing itself.

## Sessions

A wide event per invocation fits a request. Some work spans many invocations, such as a model conversation of many requests over hours: `defineSession` gives it one event of its own.

```ts
const conversation = defineSession({
  name: "conversation",
  idle: "30 minutes",
});

// In a handler: open or extend the session under a key, add to its running totals, close it
// when the work is done.
const onRequest = (id: string, model: string, tokens: number) =>
  Effect.gen(function* () {
    yield* conversation.set(id, { conversation: { model } });
    yield* conversation.add(id, { usage: { tokens, requests: 1 } });
  });
const onEnd = (id: string) =>
  conversation.close(id, { conversation: { resolved: true } });

// The worker: provide conversation.layer next to the settings.
```

The session lives in iii's state worker (scope `sessions.<worker>.<name>`, with the worker's package name), so it outlives the worker and the engine restarting. Its event (`action: "conversation"`) carries the merged fields, `iii.worker`, and `session.{id,key,touches,opened,end,dropped,invocations,traces}`, with `end` either `closed` or `idle`, and `session.continues` on a session that continues another. It is emitted in the session's own trace, chosen when it opens, with span links to the traces that touched it; each of those invocations' events carries `session.conversation.{key,id,trace}`, so either side finds the other by trace id.

**One process writes it.** iii allows one live process per worker name (a second gets `WORKER_NAMESPACE_CONFLICT`) and one worker per function id, so a session's record is written only by the process that holds the worker's name, and by its successor once that one is gone (a restart, a crash, the engine's nightly restart). If iii ever lets several processes serve one function, sessions need a way to hand a key to one of them (a lease, or the engine routing a key to one process) before two processes may declare the same one.

**A touch never waits.** `set`, `add` and `close` queue the write and return at once; the process writes each key's touches in order, those that queued up together as one compare-and-set. The invocation's event gets `session.<name>.{id,trace}` when the process already knows the session (always, once it has loaded the store at start), and `session.<name>.error` when the store is failing: the write is kept and tried again, backing off to every 30 seconds, until it lands. Fields that are not JSON (a `BigInt`, a cycle) or alone pass the size cap are dropped when the touch is made (`session.<name>.dropped: true`, the reason in `error`); the touch still counts and its amounts still add. Past 1 000 touches waiting on one key, or 100 000 on all, a touch is refused: nothing of it is stored, and its event says so (`dropped`, `error`).

**When the store refuses.** A timeout, or the state worker or the engine away, is tried again. Any other refusal (`FORBIDDEN`, the state worker failing the call) will not pass by itself: the write is dropped, one failed wide event (`action: "iii-effect::session"`, `failure: SessionWriteDropped`, `session.{name,key,dropped}`) and an error line report it, and the key goes on with its next touch. The same holds for the end of a session: a delete refused after the session was emitted is reported the same way (`session.dropped: 0`), the record stays closing until the key's next touch replaces it or the sweep after the next reconnect removes it, and this process does not emit it again. A compare-and-set that keeps missing is tried again after 10 ms, doubling up to every second.

**It comes out once.** Every value stored carries the id of the write that stored it, so when an answer is lost the next read says whether the write landed, and nothing is applied twice: totals and touch counts stay exact. A `close`, or an idle check that finds nobody touched the session for `idle`, stores it as closing; the process emits it and then deletes the record, or replaces it with the next session when touches are waiting. iii has no conditional delete, so a delete whose answer is lost while its record is still there holds that key's next write for 90 seconds, longer than a call held up on a broken connection can still arrive: a late delete never removes a newer session. On start (until it works, if the engine is away) and on every reconnect the process loads the scope, each record once: an open session goes on with its idle time counted from its last touch, a closing one is emitted and removed.

**When it comes out twice.** A session's record left closing after its event was emitted is emitted again by the process that finds it next: two events with the same `session.id` and `end`. That happens when a process dies, or stops, between the emit and the delete or replacement, and when the store refused that delete and the process stopped before the record was removed. A session's first write that timed out and reaches the store only after the session was closed and deleted (a call held up on a broken connection, about a minute late) brings back an open copy of that first touch: the next session under the key extends it, keeping its old `session.id`, or a later sweep emits it again. Nothing is lost silently: a crash loses only the touches not yet stored, a clean stop gives queued writes 2 seconds and leaves open sessions stored, and anything the store refuses is reported.

**Touches during an end continue it.** A touch that arrives once its session is being ended, by a `close` or by the idle check, opens a new session under the same key, whose event says `session.continues: <ended id>`; the touch's invocation is told the new session's id, and the new session is emitted in full when it ends. If the store refuses that idle end, the old session stays open and those touches are stored on it, under its id rather than the one their invocations were told.

**Running totals add up.** `add(key, { usage: { tokens: 812 } })` adds each number at its path in the session's fields. Numbers are JavaScript numbers: add integers (tokens, requests, cost in micro-units) to keep totals exact.

**Idle is this process's clock.** The idle check runs every twentieth of `idle` (at least a second, at most a minute), so a session ends between `idle` and `idle` plus that after its last touch. A session resumed after a restart counts from the `last` its predecessor stored; a successor on a host whose clock differs shifts that one expiry by the difference.

**It is not private.** Anyone allowed to call `state::get` or `state::list` can read the stored fields, and `state::on-changed` reports every write: put nothing on a session you would not put on a wide event. iii's `state::claim-namespace` would hide the scope, but a claimed scope offers its owner only `get`, `list` and `compare-and-set` (no `delete`, `list_keys` or `update`, engine 0.27.1) and a claim cannot be undone, so sessions do not claim theirs (see [docs/upstream.md](../../docs/upstream.md)).

**Caps.** A session's fields hold at most 32 KiB of JSON: a touch whose fields would pass it does not store them, and `session.dropped` counts it on the session's event. Up to 100 invocations and traces are linked per session; it keeps counting past that. The process keeps about 1.5 KiB per open session in memory (more with long keys), and a copy of the stored record for up to 1 000 of them; a key whose end failed is kept until its record is gone.

**A kind of session no worker declares any more** (a worker retired, a session renamed) has nobody to sweep it. Its records stay until a person removes them: `pnpm call state::list_groups '{}'` lists the scopes, `sessions.<worker>.<name>` among them; `pnpm call state::list_keys '{"scope":"sessions.<worker>.<name>"}'` lists its keys, `state::get` shows one, and `pnpm call state::delete '{"scope":"…","key":"…"}'` removes it.

## Exports

| Export | What it is |
| --- | --- |
| `defineFunction` | A function's contract. `request_format` and `response_format` are derived from its schemas. `private: true` lets only the hosting worker call it, for events others observe. `args`, made with `observerAsks(schema, input, wants)`, lets an observer of an event ask for some of its calls: the engine refuses args that do not fit, `wants` says which calls an observer then gets, and `observerArgs(event, schema)` answers what the observers there are asked for. `observable: false` makes the engine refuse every observer of it, for a function whose input or output carries a credential or a secret's value. `callers`: `"app"` or `"any"`, and `callerBound`, see [Who may call it](#who-may-call-it). `internal: true` keeps plumbing (an observer's or a route's target) out of the engine's default listings, as `<worker>::on-config-change` is. Options `view`, `visibility`, `readOnly`: see [Views](#views). `approvalDescribe`: the id of the function approval-gate calls to describe a held call in one line, registered as `approval_describe` metadata (see the `person-approval` package). `guard`: the facts it states for the rules, or `{ unguarded: "reason" }`: see [Guard](#guard). |
| `callerIs`, `appCaller`, `callerName`, `knownCaller`, `callerConnection` | Who called: a caller is recognised by its connection, and refused when it is not; see [Who may call it](#who-may-call-it). |
| `implement` | Pairs a contract with an Effect handler; `.handler` is the typed handler. A contract that says `refuses` takes only person-approval's `refusing` for it: any other handler throws, naming the function and the fix. |
| `markRefusing` (`iii-effect/refusing-mark`) | How person-approval's `refusing` marks the handler it builds for a contract, so `implement` knows it. It is not on the main entry: only person-approval imports `iii-effect/refusing-mark` (`pnpm check:worker` fails a worker that names `markRefusing` or imports the entry, `pnpm check:imports` any other package). It stops a mistake, not code that means to get past it. |
| `serve` | A Layer that registers implementations for as long as it lives, and needs what their handlers need. It fails for an implementation of a `refuses` contract that `implement` did not build. |
| `layer` | The worker connection, tracing and wide events, as one scoped Layer; its calls wait until the engine knows the worker's name (see [Connecting](#connecting)). Options: `name`, `version`, `description`, `url`, `shutdownGrace`, `telemetry`, `connections` (see [What a worker needs to be connected](#what-a-worker-needs-to-be-connected)), `pagesFrom` (see [Who may call it](#who-may-call-it)). |
| `connectionsContract`, `connectionsId`, `Connections`, `ConnectionDeclaration`, `Need`, `servedConnections` | The contract of `<worker>::connections`, its id, the manifest declaration, the running worker’s answer and one need; the layer that serves a declaration on its own. See [What a worker needs to be connected](#what-a-worker-needs-to-be-connected). |
| `runMain` | Runs a Layer until SIGINT or SIGTERM, then closes it. Exits 1 when it fails, or when the engine refuses the worker. |
| `call` | Calls a function by its contract: `Effect<Output, Failure \| CallFailed, IIIWorker>`. Options: `timeout`, `metadata`, `namespace`, `dispatch`. |
| `enqueue` | Encodes the consumer input and returns the engine receipt ID for a named queue. Delivery runs separately. |
| `CurrentInvocation`, `Invocation` (type) | The call a handler is serving: its caller (`worker`, `function`), the observer it came through, and the per-call `metadata` the caller attached (the agent harness puts `{"__harness_session": "<id>"}` there). A handler reads it with `yield* CurrentInvocation`; it is `undefined` outside a handler. |
| `observe` | Runs a target on every call of a source while the scope lives. Options (`ObserveOptions`): `id`, `max_fires`, `expires_in_ms`, `max_in_flight`, `metadata`. |
| `isObserved` | Whether anything observes a function this worker hosts, as the engine last told the connection (no call is sent; false while disconnected): skip building an event nobody receives. `changes()` in `iii-effect-adapters` polls only while it is true. |
| `refuseObservers`, `ObserverRefusal` (type) | Refuses every observer of a function this worker hosts with a code and a sentence, and drops the active ones with the same, until it is called without a refusal: for an event a person can switch off. An observer that was refused is not taken back by itself; its worker observes again. Where a setting decides, serve the event only once the settings are `loaded`: until then they are the defaults, and the observers the engine hands a restarted worker would be refused by them. |
| `raise` | Raises an event this worker hosts (`<worker>::on-<thing>`): `call` with `dispatch: "remote"`, always, so an answer means the engine took the event and passes it on to observers itself. A plain `call` of a function the worker hosts runs it in-process and feeds observers from a buffer the SDK sends after the answer, lost if the worker stops right after. `pnpm check:worker` refuses a worker's `call` of its own private event. |
| `withoutCallsAgain` | Runs an effect in which `call` makes no read again by itself: for whoever repeats the effect as a whole and counts its tries, such as a look whether a draft is still the one approved together with its sending. |
| `neverLanded` | Whether a failed `raise` or `call` of a function, its second argument, never reached that function's handler: the engine refused it (`function_not_found`, `FORBIDDEN`) or did not say who called (`caller_unanswered`). Any other failure may have landed, a raise held while disconnected and failing as `TIMEOUT` included. |
| `reconnects` | A Stream that emits each time the connection to the engine is back after it was lost: when to re-read what may have changed or been missed meanwhile. |
| `ranUnwritten` | Whether a failed call's function ran, though its answer could not be written (`answer_unwritten`): one that changes something is not to be called again for it. False says nothing: another failure may have run too. It speaks of `failure.functionId`: when the function called passed on the failure of one it called, both ran, and that the inner one only reads says nothing about the outer. |
| `testLayer`, `memoryState`, `waitFor`, `eventText` | A worker without an engine, for tests (options `intercept`, `reconnects`, `onObserve`, `refuseObserver` for the failure an observer is refused with, `observed`; what the worker refuses with `refuseObservers` is refused here too); iii's state worker in memory, to share between test layers; a wait for what a test asserts; the wide events as JSON without their build commit, random ids, timestamp and duration, to assert a value never reached them. See [Testing](#testing). |
| `defineSettings`, `SecretRef` | A worker's settings (option `wait`): `.get`, `.loaded`, `.changes`, `.layer`, `.of` for tests; a setting that names a secret, on the secrets worker's grammar (`secret://NAME` or `env://NAME`, scheme in any case, NAME a letter or `_` then letters, digits, `_`, `.`, `-`, 128 at most). See [Settings](#settings). |
| `guard`, `decide`, `RulesNotReady` | The guard as a Layer (options `timeout`, `rulesEntry`); the contract of `rules::decide` (its schemas are `decide.input` and `decide.output`), with `Answer` and its one failure; `functionMatches`, the `*` pattern rule. See [Guard](#guard). |
| `Facts`, `GuardFacts` (type), `GuardDeclaration` (type) | What a function states about a call, as a schema and a type; what a contract's `guard` holds. |
| `defineSession` | One wide event for work that spans invocations: `.set`, `.add`, `.close`, `.layer`. See [Sessions](#sessions). |
| `EvlogLogger` | The current wide event (re-exported from `evlog/effect`). |
| `asUnit(action, fields)` | Give work that outlives its invocation a separate wide event with the same outcome reporting and defect redaction. Apply it inside the detached fiber, for example `Effect.forkDetach(work.pipe(asUnit("example::refresh", {})))`. Choose fields that are safe to log. Defect redaction does not filter arbitrary fields. |
| `IIIWorker` (type) | What `call`, `observe` and `serve` need; `layer` and `testLayer` provide it. |
| `CurrentInvocation`, `Invocation` (type) | The invocation a handler runs in: its function, id, caller, observer, the call's `metadata`, and `payload`, the input as it arrived before the contract decoded it (what a hook in front of the call saw). `undefined` outside an invocation. |
| `CallFailed`, `ObserveFailed` | The failures the package adds. `CallFailed` is a schema, so a contract can declare it. |
| `viewReader`, `viewFiles`, `ViewResource`, `NoSuchView`, `viewUri`, `viewReaderId`, `VIEW_MIME` | A worker's `ui-read` contract and its answer; where views are read from in tests; the `ui://` address and reader id of a view. See [Views](#views). |
| `iii-effect/contract` | What a contract needs and nothing that needs Node: `defineFunction`, `Facts`, `CallFailed`, `ObserveFailed` and the contract types. A worker's `src/contracts.ts` imports from here, so its console page, views and apps can import the worker's own contracts and call its functions with them. `pnpm check:worker` says when an import could move here; `node scripts/contract-imports.ts` moves it. |
| `iii-effect/connections-contract` | `connectionsContract`, `Connections`, `ConnectionDeclaration` and `Need` with nothing that needs Node, for the page that draws them (connect's). Apart from `iii-effect/contract`, so no other page carries them. |
| `consolePage`, `uiContent`, `uiContentId`, `UiAssetMissing` | A worker's page in iii's console: `consolePage(new URL("../ui/dist/", import.meta.url))` serves what `ui/build.mjs` built through `<worker>::ui-content`, offered with one `ade::ui::asset` observer per file. The console loads the page on every visit, so code a single view needs is built as a file of its own, named in `consolePage(dist, { modules: ["chart.js"] })` and loaded by that view with `host.importModule("<worker>/chart.js")` (absent on older consoles, so check for it, and try a rejected import again: the console may not serve the file yet). Such a file is for plain code, such as a chart library: a component in it would bring its own copy of the page's atoms. Tailwind classes that only it uses are compiled when `iii-effect-ui`'s `pageModules` builds it, not when it is only one more entry point. Or it is the whole page, which then [loads when it is opened](../iii-effect-ui/README.md#a-page-that-loads-when-it-is-opened). The page itself is built with [`iii-effect-ui`](../iii-effect-ui/README.md). |
| `iii-effect/client` | `call`, `observe`, `reconnects` and `IIIWorker`, with nothing that needs Node: a page provides its own `IIIWorker` (`iii-effect-ui` does, over iii's console) and calls functions exactly as a worker does. |
| `iii-effect/private` | Imported first in a worker's `src/index.ts` (`import "iii-effect/private";`), it sets `III_DISABLE_TRACE_PAYLOADS=1` whatever the environment says, so the SDK, which reads the variable on each invocation, keeps every function's input and output out of the engine's traces. `layer()` turns off the SDK helpers' `fetch` patch in every worker, which records every request's `url.full` and `url.query` unredacted and adds the caller's `traceparent` and `baggage` to every request (`src/trace-headers.ts`). Effect's own client span still records the request, with a URL parameter given as a `Redacted` (as connect gives a service's key) and signed-URL names as `<redacted>`; a key or a person's search written into the URL as plain text is not redacted there. `live/fetch-spans.ts` proves on an engine that a `Redacted` key reaches no span with payloads off. `payloadsOffTraces()` reads the switch as the SDK does; `iii-effect/payloads-off` exports it without setting the switch, for a module that only asks (connect's kit refuses to ask for key material in a process with payloads on). Every worker imports `iii-effect/private` first, unless it says why its payloads stay on (AGENTS.md); `pnpm check:worker` holds that, and refuses the variable set or read by hand. |
| `iii-effect/state` | Contracts for the part of iii's `state` worker the package and its adapters use: `stateGet`, `stateSet`, `stateSwap` (compare-and-set), `stateTake` (delete), `stateList`, `stateKeys`. |

## What happens on each invocation

1. The SDK opens its `execute <function>` span and calls the handler.
2. The payload is decoded with the input schema's JSON codec. A mismatch fails the call with `invalid_input` before the handler runs. A payload whose object key cannot be read reliably on this runtime is refused too; see the self-test (`src/backslash-keys.ts`), which runs once when the package loads and decides. On a runtime that passes it nothing is refused and no payload is walked; Node 24.22.1 and 26.12.1, and later releases of each, pass it. On a runtime that fails it, the worker says so in one line at start naming the Node version, every function it registers carries `keys_guarded: true` in its metadata, and an input or a call's result with a backslash in an object key fails with `invalid_input` or `invalid_output`, the message giving the key's place by position only (`/{0}/{1}`), never its content. By default every key of the payload is checked. A contract may narrow that, only where `scripts/key-guard-modes.json` lists it with why (`pnpm check:worker` holds it): `keyGuard: "read"` checks only the keys its schemas read (the schema's own encoding of what it decoded; one that does not encode again is refused), which holds only for an answer the engine itself builds, since a sender that escapes a plain field name could make an optional field vanish unseen; `keyGuard: "caller"` checks nothing, and its caller checks each item it keeps with `unreadableKeyIn` and skips one that fails, for a list read whole such as the engine's log records. With the check on, a payload is walked twice (read as JSON, then its keys), three times under `"read"`. The check covers what crosses the engine as a payload or a result; JSON a worker parses itself, out of a string or a body it read (a service's answer, content handed back as bytes), it checks with `unreadableKeyIn`. `forceKeyGuard()` turns the check on in a process whose runtime passes the self-test. With `guard()` provided, the rules are asked next (see [Guard](#guard)). A package the worker runs may put a fact about the process on every function's metadata the same way, with `setFunctionFact(key, value)` before `serve` registers (person-approval's `receipt_key`).
3. The handler runs as an Effect, in its own `Scope` (resources it acquires are released when the invocation ends), in a span named after the function that continues the SDK's span, so `Effect.withSpan` and `call` spans land in the trace the engine shows. The invocation rides in the Effect context, so a call made from it names it as the caller even when the Effect was launched from a callback another invocation runs (a captured context, a runtime made in the handler); Effect code with no invocation in its context falls back to the SDK's async context.
4. evlog's `withLogger` makes the invocation one wide event. The package adds `iii.function`, `iii.worker` (the name the engine knows the worker by: its container's under Compose, from `III_WORKER_NAME`, else the worker's own name; the package name stays in `service`), `iii.invocation`, `iii.caller.{worker,function,invocation}` (where the engine provides them), `outcome` (`success`, `failure`, `interrupted`) and, for a typed failure, `failure` (its `_tag`) and `error.{name,message}`. evlog adds `traceId`, `spanId`, `parentSpanId`, `durationMs`. `Effect.log*` inside the handler lands on the same event. A `log.set` evlog cannot take (a getter that throws) is recorded as `[Unreadable]` instead of failing the invocation.
5. The result is encoded with the output schema. One that breaks it is a defect of the worker's, and the caller is told that the function ran (`answer_unwritten`, see [Failures](#failures)).

## Failures

The Node SDK sends every handler failure to the caller as `{ code: "invocation_failed", message, stacktrace }`: it fixes the code and keeps the message and the thrown error's stack. So this package puts its own failures in the message as JSON, an envelope `{"iii-effect": 1, "origin": "<function id>", …, "trace": "<trace id>"}` that names its format, the function that failed and where its record is, and only its own failure path makes one:

- a **typed failure** travels as `"failure": …`, encoded with the contract's `error` schema in legacy mode. In redacted mode it carries only the approved fields. `call()` returns the typed class with full fields after a successful reference read, or when the redacted writer says every encoded key and value survived unchanged. If anything was withheld and the detail read does not supply the full failure, it returns `CallFailed{code: "redacted_failure"}` whose message carries the safe failure tag and code; it never invents placeholder values or fills a withheld field from a decoding default.
- **invalid input**, the guard's refusals and **interruption** travel as `"error": {code, message}` and reach `call` as `CallFailed` with code `invalid_input`, `denied`, `held`, `rules_unavailable` or `interrupted`. In redacted mode, their messages are fixed library text, never the failure's message or input issue. This keeps the envelope readable by callers that predate redacted failures. Input the caller's own schema refuses fails with `invalid_input` before anything is sent.
- a caller decodes an envelope only when its `origin` is the function it called. An envelope from further down, passed on by a callee that is not on this package (or an older one), reaches the caller as `CallFailed{code: "invocation_failed", origin: "<the function that failed>"}`, never as a typed failure or code of the function it called. A failure the callee declares and passes on arrives typed, as the callee's.
- a **defect** reaches `call()` as `CallFailed{code: "invocation_failed"}`. With trace payloads off, the wide event, Effect span and SDK error carry only `[redacted]` for the defect, without its name, stack or fields. With payloads off, and always in redacted mode, it is sent in an `invocation_failed` envelope; legacy with payloads on sends it as plain text. With payloads on, events, Effect spans and the legacy SDK error keep the message and stack with host paths removed. Legacy prefixes a message that looks like an envelope with `defect: ` so a caller cannot mistake it for a typed failure.
- an **answer the contract does not take** is the worker's fault and not the caller's, but the function ran. It reaches `call()` as `CallFailed{code: "answer_unwritten"}`, whose message says so and to look before calling again, or, for a `readOnly` function, that it only reads and may be called again. It names the field (`rows[1].count`) in the contract's own names: a key the contract does not write itself, such as a record's, stands as `[…]`, a number that is no position in a list of the answer too, and neither the value nor a check's message, which may quote it, is in it. The wide event, the spans, the error reporters and the log have the same words, with payloads off too, since they hold nothing of the answer. Whoever repeats a failed call asks `ranUnwritten(failure)` first: a flow does (`iii-effect-flow`), while iii's queue worker delivers a message again after any failure of its consumer. A caller that is not on this package reads the code in the envelope, since the SDK's own stays `invocation_failed`.
- anything iii reports (`TIMEOUT`, `function_not_found`, `FORBIDDEN`) reaches `call` as `CallFailed` with that code.

### Failure wire during the transition

Each worker reads `III_EFFECT_FAILURE_WIRE_MODE` when its `serve()` layer starts. It defaults to `legacy`; set it to `redacted` for that worker to use the redacted writer. A different value fails the worker at startup. Changing the environment after serving starts has no effect, so set it to `legacy` and restart that worker to roll back without a release. The caller accepts both forms:

- **Legacy:** the message carries the failure encoded by its contract; `call()` decodes it into the declared error class. Beside `"failure"` stands `"message"`, the sentence its class makes of those fields, for a caller that does not know the class: an agent, or a page of iii's console. A failure without a sentence has none, and the redacted form never carries it.
- **Redacted:** the message carries `_tag`, a stable `code`, literal fields and explicitly approved scalar fields. It also carries `complete: true` only when redaction preserved every key and value of the encoded failure. A missing or false statement means the redacted form is incomplete, so `call()` does not decode it; if a detail read cannot supply the full failure, it returns `CallFailed{code: "redacted_failure"}` with the tag and code. The caller ignores this extra field when reading legacy envelopes, so callers from before this change remain compatible. The `publicInRedactedFailure(schema)` helper is exported from `iii-effect/contract`; use it for a number, boolean or identifier only when its value is safe for the caller. A string is included only when its field is named `id` or ends in `_id` and its value is at most 256 characters and matches the failure-id grammar. Lowercase names, 64-character hex values, UUIDs and phone-number digits pass that grammar when marked. Marking a field public exposes its value in the wire failure and any caller-facing text that displays approved fields. Arbitrary free strings are withheld even when marked. Unmarked numbers, booleans and identifiers are withheld too. Arrays remain withheld. The code is the literal tag for ordinary declared failures; a top-level `CallFailed` keeps its `code` only when it passes the safe-code grammar. A nonliteral tag becomes `Failure`. Error messages and issue text stay out. An unencodable failure or defect becomes `CallFailed{code: "invocation_failed", message: "[redacted]"}`.
- **Redacted with reference:** the same safe fields plus a random 128-bit reference. `call()` builds the redacted result first, then asks the callee's generated `<worker>::failure-detail` route for the full failure when the caller timeout has time remaining. The detail read is capped at 1.5 seconds and counts against that timeout. Any non-interruption read failure, defect, decode problem or timeout returns the redacted typed failure or `redacted_failure`; interruption remains interruption.

The detail route is registered only when that worker starts in redacted mode. It is internal, marked `onBehalf: "nobody_else"` because it only reads worker-local transient state, and non-observable. Agent-guard hard-denies every id ending in `::failure-detail`, regardless of saved deny lists or reviewed-worker trust; the default deny list keeps the matching glob too. Every worker built on iii-effect reserves that suffix: `serve()` refuses an implementation whose id ends in `::failure-detail`. Entries live only in memory; they are never written to state or logs, a matching fetch consumes one, they expire after 60 seconds and they are cleared on shutdown. A wrong caller's read reveals nothing and leaves the entry available to the rightful caller. The response puts the full failure under `secret`. The pinned SDK's `@iii-dev/helpers/observability` `redactAndTruncate` helper is applied to the output in a test and redacts that key; this checks the helper only. What the engine itself records for a function's output has not yet been observed. `call()` unwraps the response inside the worker.

The detail binding compares `worker_name`, `function_id`, `invocation_id` and, when present, the `__harness_session` metadata value. Only `worker_name` is stamped by the engine; function and invocation ids come from the caller's SDK, and the session marker is caller-supplied metadata. These are not proof of the caller. The protection is the worker identity, a random one-shot 128-bit reference, its 60-second lifetime and agent-guard's hard deny. A present but invalid session marker disables detail resolution. `call()` sends `CallOptions.metadata` unchanged to every callee, including the detail route; during a marked invocation it attempts the read only when that supplied metadata already contains the same valid marker. Scalar and array metadata therefore stay byte-for-byte unchanged and do not gain the marker. The store holds at most 256 entries and 1 MiB, evicts the oldest entry at either cap, and does not allocate a reference or evict an entry for an oversized failure.

The tests exercise both caller paths: the stock harness sees only the redacted failure (`_tag`, `code` and explicitly public fields), while Effect `call()` resolves the full typed failure through its reference when available. A worker with no mode setting stays on `legacy`, so the stock harness continues to see the legacy envelope until that worker is switched. Turning off trace payloads does not change which fields a declared failure sends in either mode. Workers still choose what they put in their own log fields.

Typed failures in a wide event carry their tag only. OpenTelemetry spans record tag and code, and `ErrorReporter`s receive only tag and code (the tag is the code when the failure has no separate stable code). The error's own message and free-string fields stay in the caller's memory and never enter those records. The shared tracer omits SQL statement text and database parameter attributes before OpenTelemetry records them. SQL spans still report the database system and Effect method. A database worker records its own function calls separately. Disable payload tracing there too when those calls carry private data.

A log line names a failure too. `failureName(failure)` and `failureKind(cause)` give the name to put in one. A failure, an error or a cause handed over whole, by itself or inside fields, is named before any logger writes it: in `Effect.log*`, in a log annotation and in `EvlogLogger`'s methods but `audit` (`src/logged-failures.ts`). `pnpm check:worker` refuses a failure's `message`, `String(error)` or `Cause.pretty(…)` in a log line, on the wide event or on a span.

The SDK's own `execute <function>` span is told the name alone as well, in its status and its exception event (`NoteNotFound`, `invalid_input`, `CallFailed (TIMEOUT)`), while the error the caller gets is left whole; `layer()` sees to it (`src/execute-span.ts`). No setting is needed. With payloads on the SDK also copies a call's output onto that span, a failure's whole answer included: only a worker that imports `iii-effect/private` keeps it off.

A name is never text that came in while the worker ran. On the SDK's span it is a tag the function's contract writes as a literal; on the worker's own spans, on the wide event and for error reporters it is the tag the failure's class declares (`Schema.TaggedError`, `Data.TaggedError`). Anything else is `Failure`: a tag a contract leaves open on the first, a plain object or an error renamed at run time on the others. Beside `CallFailed` only a code from the list in `src/failure-identifiers.ts` is named. What a handler throws that no contract declares is `invocation_failed` on the SDK's span and `[redacted]` on the worker's own with payloads off; with payloads on it keeps its message.

To find a failed call again: every envelope ends with `"trace"`, the id of the trace the call ran in. `engine::logs::list` with that `trace_id` shows the wide event, with the function, the worker, the time, the invocation and the failure's name, and `engine::traces::tree` the spans.

This covers the workers built on this package, and what is recorded from the version on that has it: records an engine already holds stay as they are until its stores drop them. What another worker keeps of a failure it was answered, or copies onto its own spans, is that worker's: the queue worker, for one, keeps a failed job's error text in its own store, beside the job's payload. The SDK also logs a thrown error's message for an invocation that carries no id; engine 0.28 gives every call one, a call nobody waits for included. `pnpm --filter iii-effect-workflow live live/failed-calls.ts` proves it on a real engine: it fails calls in every way with a marker in them and searches everything the engine holds for it. Run it when `iii-sdk` or the engine moves.

Expected failures carry no stack anywhere the package controls. A worker that is not on this package records what its SDK records (the thrown error's stack, with its host's paths) on its own spans.

**Error reporters.** A failed invocation's cause also goes to the `ErrorReporter`s in `serve`'s context, as Effect's `HttpEffect` reports a request's: provide `ErrorReporter.layer([…])` to `serve`'s layer and an outside error tracker sees every defect, typed failure and `rules_unavailable`. Invalid input, `denied` and `held` are answers to the caller and are not reported. Tagged failures are reduced to tag and code before any active reporter sees them, including explicit reports made inside a handler. A reporter built with `ErrorReporter.make` also skips interruptions and reports an error once even when the handler wraps itself in `Effect.withErrorReporting`; one written by hand gets each sanitized cause. Every declared failure is reported, at `Info` unless its class sets `[ErrorReporter.severity]`; one a tracker should not see sets `[ErrorReporter.ignore]`. The report runs outside `CurrentInvocation`, so the reporter's fiber holds no payload, and a reporter that throws changes nothing for the caller. With payloads off (`iii-effect/private`), a schema error (a check's message or a `reportInput` issue can quote the value) is reported as a `SchemaError` that names only the function. With payloads off, reporters receive a fixed description for other defects. A nested `CallFailed` can retain a known framework code. With payloads on, reporters retain diagnostics for untagged defects.

### A call that repeats

A poll, a cron's work, a sweep after every reconnect: a call that repeats says a failure once when it starts or changes, and once when it works again, and never swallows one unsaid. `sayingChanges("<what it is>")` is a pipe step that says so and keeps the failure; `saidOnce("<what it is>")` says so and answers the failure, a defect included, as `Option.none()`, for a loop that goes on (an interruption still passes); `sayOnChange(what, failure)` is the same for a caller that says what failed itself. The first two say the failure's name (its tag, and a `CallFailed`'s code), never its message, unless given `{ say: "message" }` for a failure whose words the worker wrote. They remember by name, for the worker they run in. `pnpm check:worker` holds a repeating call to them: a swallow (`Effect.ignore`, a bare `Effect.option`, a handler that only answers a value) fails unless the failure goes through one of them or is logged, or the line above says `// Swallowed on purpose: <why>`.

## Connecting

A worker's calls wait until the engine knows its name. The engine runs a connection's calls as soon as they arrive, but it learns the connection's name from the SDK's `engine::workers::register`, which the SDK sends on every socket open and does not wait for. A call that arrives first reaches its callee with an id and no `caller.worker`, and a callee that decides by the caller's name (a guard rule, `person-approval`, an owner check) refuses it. So the connection asks `engine::workers::list` every 5 ms until a row has its id and a name, which takes a few milliseconds, and holds the worker's outbound calls (everything `call` sends) until then. While the connection is down it polls only while a call waits: once every waiting call has gone or timed out, the poll stops, and the next call starts it again. Once the connection is open, the wait for its name runs to its bound whether or not a call still waits, so a connection the engine never lists is given up on once, 3 seconds after it opened, not held again for every call.

- **At start**, `layer` is built once the name is listed, or after 3 seconds, whichever comes first: an engine that is away or slow to answer never keeps the worker from starting.
- **After every reconnect** the SDK registers again, so calls wait again: those made while the connection was down, and those made in the first milliseconds after it is back. A reconnect is seen by each call as it is made (the SDK counts its socket opens), not by the 250 ms watch behind `reconnects`.
- **Bounds.** Once the connection is open, a hold lasts at most 3 seconds; past that that connection's calls go on, and the worker says so once per connection. A call never waits past its own timeout, and the time it waited counts against that timeout: a call whose timeout runs out while held fails with `CallFailed{code: "TIMEOUT"}` and is never sent, so its callee never runs it. When the engine refuses `engine::workers::list` with `FORBIDDEN` (an engine whose RBAC denies it), that connection's calls go at once and the worker says so; the next connection asks again. Any other failure of the list is asked again within the bound.
- **What is not held**: invocations the engine sends the worker, which its handlers answer at once, and the void calls the wide-event drain sends.
- **Where it says so.** Each time calls go on without the name, one wide event at `warn`, `action: "iii-effect::connection"`, with `iii.name_gate`: `unlisted` (not listed within 3 seconds of the connection opening), `refused` (the list denied), `unavailable` (the installed `iii-sdk` no longer keeps the connection count the gate reads, so nothing is held at all), or `unanswered` (the engine had not taken the connection when the layer stopped waiting at start; calls stay held). It goes through the drain like any other event, so `iii.name_gate` finds it in the engine's logs. A worker without telemetry sends no events, and prints it on stderr instead, one JSON line, as it prints a failed invocation. A worker the engine refuses outright says nothing here: the connection's watch reports the refusal.

On engine 0.27.1, a fresh layer's first call arrived without the name 29 times in 60 without the hold, and 0 times in 100 with it; calls made every 10 ms while the engine was restarted under the worker arrived unnamed 3 times in 1,587 without it, and 0 times in 1,484 with it. The cause is the engine's, and the fix belongs there: [docs/upstream.md](../../docs/upstream.md#the-first-call-on-a-new-connection-arrives-without-its-callers-name).

## What a worker needs to be connected

`layer({ connections })` serves the worker's declaration of what it needs to be connected as `<worker>::connections`, read-only, internal and unguarded (it names a kind of credential, never one), for the Connections overview to read from the engine. A worker passes its `package.json`'s `connections` as it is (`connections: manifest.connections`), which `pnpm check:worker` holds to the worker's imports and settings:

```json
"connections": { "needs": ["account", { "key": { "setting": "managementKey" } }] }
```

A worker can also declare a display `name` and a settings destination, for example `"settings": { "field": "vault" }`. An empty `settings` object points to the whole form. The running worker adds `settings.configuration_id` from the same entry it uses for settings, including a Compose override. Include only public labels and field names. The answer contains no setting values.

A need is `"account"` (an account signed in or a key linked through connect), `"sign_in_by_hand"` (a site signed in by hand through web-sessions), `{ "key": { "setting": "<name>" } }` (a `SecretRef` setting of its own, a nested one by its path), or `{ "key": { "env": "<NAME>", "why": "…" } }` (a key read from its environment, with why it is not a setting); `[]` needs nothing. The declaration is decoded when the layer is built, and one that is not a declaration stops the worker. `servedConnections(given)` is the same layer on its own, its failure typed.

## Shutdown

On SIGINT or SIGTERM, `runMain` closes the layer: each `serve` unregisters its functions and answers calls that still arrive as `interrupted`, lets running invocations finish for `shutdownGrace` (an option of `layer`, 5 seconds by default), then interrupts each one as soon as it may be interrupted. An invocation inside an uninterruptible region is let finish it, and if its result arrives within one more second it is its caller's result. After that second the worker stops waiting: the callers left get `CallFailed{code: "interrupted"}`, and each of those invocations one event with what it had recorded, `outcome: "interrupted"` (at `warn`) and `iii.abandoned: true`. `interrupted` means the worker stopped before the handler returned: work done in an uninterruptible region may have completed, so a caller that retries needs the work to be safe to repeat. Then the wide events are flushed and the engine left (at most 3 seconds); the process exits 0. A second signal exits at once (130).

The worst case is about `shutdownGrace` + 4 seconds per `serve` layer. Keep the supervisor's stop timeout above it: Docker's default 10 seconds fits the default grace; raise `shutdownGrace` only with the supervisor's timeout (`docker stop -t`, systemd `TimeoutStopSec`, Kubernetes `terminationGracePeriodSeconds`).

The SDK reconnects to a lost engine forever, so the connection ends for good only when the engine refuses the worker. Another process holding its name (`WORKER_NAMESPACE_CONFLICT`) exits 1 with `WorkerStopped`. So does a refusal code the SDK does not know, which an engine update can add: every worker on the old SDK then exits 1 and its supervisor restarts it until `iii-sdk` is upgraded to the engine's version; the message says so. A function the engine refuses because another worker in the namespace already exports its id does not stop the worker: after each connection `serve` asks the engine who serves its functions, and a refusal is one failed wide event (`action: "iii-effect::serve"`, `failure: FunctionsRefused`, `iii.refused`) and an error line in the worker's output.

## Where wide events go

Each wide event is one call to the engine's `engine::log::*` function for its level, sent through the worker's own client without waiting for an answer, so it arrives whether or not the worker exports OpenTelemetry: the whole event as JSON in the message, its key fields (`action`, `outcome`, `failure`, `iii.*`, `session.*`) and its own `level` and `timestamp` as dotted attributes (the engine stamps the time it receives the call, and records `fatal` as `error`), and the invocation's trace and span ids on the record. Before it goes anywhere the event is made JSON-safe (a `BigInt` becomes a string, a cycle is cut, an object reached twice is copied twice, a getter that throws reads `[Unreadable]`), its `error` (message, stack, cause) loses this host's paths, and it is capped at 64 KiB: an event over the cap keeps its core fields, each string in them cut to 2 KiB, and lists the fields it dropped under `truncated`; if even that is too big it keeps only what finds and counts it (`action`, `outcome`, `failure`, `traceId`, `spanId`, …). The engine stores it next to the trace:

```sh
pnpm call engine::logs::list '{"trace_id":"<trace id>"}'   # the wide events of one call chain
pnpm call engine::traces::tree '{"trace_id":"<trace id>"}' # the spans of the same chain
```

evlog also prints each event in the worker's own output (pretty in development, JSON lines in production). A record's service is the event's own `service`, the name given to `layer`: `OTEL_SERVICE_NAME` renames the worker's spans, not its wide events. The `version` given to `layer` is in the message. With the SDK's OpenTelemetry off (`OTEL_ENABLED=false`) the events still arrive, in no trace: Effect's tracer then gives all-zero ids, which the record leaves out.

While the connection is down the SDK keeps every call until it is back, with no limit of its own. The drain hands it at most 1000 events per outage, what the engine keeps by default; past that it drops the newest (the SDK holds the queue, so the drain can only stop adding to it), and the first event sent once the connection is back counts them in `iii.dropped`, on the event (so `events` stores it) and on the record. A connection that drops and comes back with no event in between starts a new outage with its own limit (the drain counts reconnects by the SDK's count of socket opens, the one the name gate tells a new connection by), and drops from back-to-back outages add up on the next event. A call that fails is printed on stderr and never reaches the invocation.

This package has one route to the engine. The upstream `evlog/iii` proposal also offers the SDK's OpenTelemetry logger, for a record stamped with the event's own time and a `fatal` severity. Here the event's `timestamp` and `level` are in the data, which is what `events` and `engine::logs::list` read, and the OpenTelemetry route sends nothing when the SDK's OpenTelemetry is off.

### A connection without telemetry

With `telemetry: false`, use `redactLocalEvents: true` to limit the local JSON line to the service name and a fixed notice. This option covers invocation failures and name gate events. It does not change what other code writes directly to stderr.

`layer({ …, telemetry: false })` connects a worker that leaves no trace of its own: no spans, no wide events and no metrics leave the process, and only a failed invocation, or calls going on without the worker's name (see [Connecting](#connecting)), is printed (one JSON line on stderr). It is for a function the engine calls once per record it stores, such as a target observing `observability::on-log` or `observability::on-span`: with telemetry on, each activation writes an `execute <function>` span holding the whole record into the engine's trace store, and a wide event that becomes another log record. The SDK's telemetry is one per thread, so a worker that needs both kinds of connection runs the quiet one in a `node:worker_threads` thread under a second name; [`workers/events`](../../workers/events) does.

## Finding a trace

- From a call you make: `pnpm call` prints the trace id of the call it made, on stderr, with the command that lists its wide events.
- From inside a handler: its wide event has the `traceId`; put it on whatever the handler returns or stores if someone will need to come back to it.
- From a session: the session's event lists the traces that touched it, and each of their events names the session's trace.
- From a settings change: the `configuration::set` trace holds only the call; the reload is a separate trace the engine starts for `configuration::on-updated`. Its event carries the notice's invocation id, event type and time (`settings.change`), not the trace of the change: find it by entry and time.
- From a time window: `engine::logs::list` also filters by time and severity. Its filters (engine 0.27) are trace id, span id, severity and time; it cannot search attributes. The engine keeps only its newest 1000 log records, for an hour (`logs_max_count`, `logs_retention_seconds`; checked on engine 0.27.1), so `total` never passes 1000 and a busy engine's list reaches back minutes, not the hour.
- From something the event holds (an order number, an account, a link, a failure): [`events`](../../workers/events) stores every wide event and searches it by any field; each result carries its trace id.

## Why one package

The wide event's lifetime is the invocation's lifetime, which this package owns: splitting evlog into a second package would need a public per-invocation hook with a single user. The evlog part lives in `src/wide-event.ts`, `src/event-safe.ts` and `src/event-record.ts` so it can move into an upstream `evlog/iii` without touching the rest. See [docs/upstream.md](../../docs/upstream.md).

## Files

| File | For |
| --- | --- |
| `src/contract.ts`, `src/json-format.ts` | Contracts, schema-to-format derivation |
| `src/finite.ts`, `src/finite.page.ts` | The non-finite number check, and what a console page's build takes for it (`browser` in `package.json`): nothing, since the worker checked the same contracts |
| `src/console-page.ts` | `consolePage`: a worker's page in iii's console |
| `src/client-entry.ts`, `src/wire-call.ts` | `iii-effect/client`, and the caller's half of the failure wire format |
| `src/contract-entry.ts`, `src/failures.ts`, `src/is-record.ts` | `iii-effect/contract`, and the parts of it kept apart from modules that need Node |
| `src/wire.ts` | The failure wire format, the workaround [docs/upstream.md](../../docs/upstream.md) says should go |
| `src/logged-failures.ts` | What a log entry says of a failure handed to it: its name |
| `src/collection-items.ts` | What a list, a map or a set holds, and the same made again from other items |
| `src/execute-span.ts` | What the SDK's own span of a call says when the call fails: the failure's name |
| `src/failure-detail-contract.ts`, `src/failure-details.ts` | The per-worker detail read and its bounded memory-only store |
| `src/failure-identifiers.ts`, `src/failure-redaction.ts`, `src/failure-wire-mode.ts` | Safe failure identifiers, redacted fields and the transition mode |
| `src/host-paths.ts` | Taking this host's paths out of text that leaves the process |
| `src/service.ts` | The `IIIWorker` service: what serving, calling and observing need of a worker |
| `src/caller-directory.ts` | Which worker a connection is, as the engine has it |
| `src/sdk-client.ts` | `IIIWorker` over the iii SDK client, the caller carried into each call |
| `src/connection.ts` | `layer`: the connection, tracing and wide events; the watch for a refusal or a reconnect |
| `src/connection-name.ts` | The hold on outbound calls until the engine lists the connection under the worker's name, and its `iii.name_gate` wide events |
| `src/tracer.ts` | The Effect tracer, its spans' failures cleaned |
| `src/serve.ts`, `src/running.ts`, `src/ownership.ts`, `src/report.ts` | `implement` and `serve`; running invocations and their shutdown; whether the engine took the functions; what a failed invocation reports to `ErrorReporter` |
| `src/call.ts` | `call` and `observe` |
| `src/calls-again.ts` | When a call that never started is made again; apart from `call.ts`, which every page loads |
| `src/guard.ts`, `src/guard-view.ts` | The guard: `guard()`, the `rules::decide` contract, what the answer does; what of a call the rules may see |
| `src/main.ts` | `runMain` |
| `src/test-layer.ts`, `src/test-caller-field.ts`, `src/state.ts`, `src/wait-for.ts` | `testLayer`; the engine's field in a payload; iii's state worker's contracts and its in-memory twin; `waitFor` |
| `src/wide-event.ts`, `src/event-safe.ts`, `src/event-record.ts` | The wide event of a unit of work; making it safe; sending it to the engine |
| `src/session.ts`, `src/session-keeper.ts` | Sessions: the API; what one process keeps (an entry per session, the idle check, the start sweep) |
| `src/session-lane.ts` | One key's writes in order, lost answers, and how a session ends once |
| `src/session-record.ts`, `src/session-store.ts`, `src/session-event.ts` | The stored record and its rules; the store and which failures pass; the session's event and the report of a dropped write |
| `src/settings.ts`, `src/settings-start.ts`, `src/settings-entry.ts` | Settings: the layer and its reloads; the start (ensure, observe, first read); the configuration entry and the decode-and-default rule |
| `src/view-spec.ts`, `src/view.ts`, `src/view-client.ts` | Views: the declaration; the metadata, files and `ui-read`; the `iiiView()` script, sent to views as its own source |
| `src/private.ts`, `src/payloads-off.ts` | `iii-effect/private`: trace payloads off, whatever the environment says; `iii-effect/payloads-off`: the read of the switch |
| `src/trace-headers.ts` | What every worker's outbound HTTP runs with: no `traceparent`, `b3` or `baggage` on a request out (Effect's propagation off, the SDK helpers' `fetch` patch off), query values redacted when payloads are off |
| `src/refusing-mark-entry.ts`, `src/refusing-mark.ts` | `iii-effect/refusing-mark`, `markRefusing` alone, which only person-approval imports; the mark itself and the checks `implement` and `serve` make with it |
| `src/errors.ts` | `CallFailed`, `ObserveFailed`, `WorkerStopped`, and reading anything thrown without throwing |
| `tests/` | Everything above against the test layer, a stand-in SDK client, or the real SDK on a stand-in engine (`tests/engine-stand-in.ts`); no engine needed |
