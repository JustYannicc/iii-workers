# inbox

Ask a person a question from an automation. The Inbox page in the iii console puts it beside the questions and pending calls in the harness's Needs-you index. The person can answer questions there and open a call in its original conversation. On a page of its own, off by default, they can read a held call whole and allow or deny it from a phone.

## Install

```sh
iii call compose::add worker=inbox
```

Run with persistent `state` supporting durable private compare-and-set, `cron`, and [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) configured with the person's own chat. For session items the harness must provide `harness::needs-you::list`. The page reports when that index is unavailable.

Install under the name `inbox`. On every start Inbox claims both private scopes from the stock state worker and checks that it returned all three accessors for that name. An alternate `III_WORKER_NAME` prevents startup, even if a previous installation already registered the accessors.

## Quickstart

Configure access first. From an authorized automation worker, use a stable request id and save the returned id.

```ts
const item =
  yield *
  call(ask, {
    requestId: "draft-7",
    title: "Which draft should I keep?",
    choices: ["First", "Last"],
  });
```

Import `call` from `iii-effect` and `ask` from `inbox/contracts`. Omit `choices` for text. A longer `body` and a deadline `expiresAt` in Unix milliseconds are optional. To answer it on the Inbox page, the page's connection needs both grants, which takes a listener that gives it a name of its own: iii's console picks a new one for each tab. The asking worker can read the result with `inbox::get`.

## Configuration

Access to questions from automations is closed by default. **Only grant access where the engine listener authenticates each caller and binds it to a unique connection name.** A client can choose its own name on an unrestricted engine. Leave the grants empty there. Give only Inbox access to its internal state functions. Restrict direct access to the harness, the gate, observers and traces separately.

**The console page needs no grant for session items.** Those are agents' questions, which it can answer, held calls, and whatever else waits in a conversation (a permission, trust, terminal or message card), which it lists in the harness's words. For a held call from a chat it shows the function, who asks and a shortened copy of the arguments. Credentials in them are hidden. They are found by their names and usual shapes, which cannot catch every one. For a call from outside iii's chats it shows the function, the name the caller gave, which nobody checked, and the worker it came in through, but no arguments. It never allows or denies a call. Questions from automations, open and answered, stay out of it without a grant, and the page says so. iii's console connects each tab under a new name starting with `browser:`, which nothing reserves, so any program that can connect to the engine under such a name gets the same.

Set these environment variables on the worker at startup. Each takes a comma-separated list of exact connection names. Wildcards grant nothing.

| Variable | Access |
| --- | --- |
| `INBOX_OWNERS` | Raise questions and list, read or claim only the questions this worker asked. Keep its name stable across retries. |
| `INBOX_READERS` | List all questions, answers and session items with `scope: "all"`. The console page requests this scope, and without this grant gets the session items alone, with `onlyChats: true`. |
| `INBOX_ANSWERERS` | Answer questions from automations, from an app connection that is also a reader. Agents' questions need no grant from the console page. |

One more variable is for an installation where something else tells the person of what waits in a chat, such as a notice that opens that chat:

| Variable | Default | What it does |
| --- | --- | --- |
| `INBOX_CHAT_NOTICE` | `false` | `true`: Inbox sends no message about what a chat waits for besides a held call: agents' questions, open or expired, permission, trust and terminal cards, failed relays, what only the person can do, and kinds of card Inbox does not know. It still lists them. It goes on telling of every held call, readable or not, of any card that names a call, of what comes from outside iii's chats, and of questions from automations, which have no chat. |

With it on, the harness decides about what only the person can do, by the rules in its own README. They are not quite Inbox's: it may also tell of the next thing when the agent's turn ends within the hour.

Two more say what a tap on a message opens:

| Variable | Default | What it does |
| --- | --- | --- |
| `INBOX_CONSOLE_URL` | none | The console's HTTPS origin. A message about what is answered there then opens it: the chat something waits in, for a sub-agent the one it belongs to, or without a chat the console itself. Give `notify` the same origin as `NOTIFY_CONSOLE_URL`, or it refuses the link and Inbox sends the message without one. Where notify hands its notices to a program of yours, that has to take these words with this link first (`WAITS`, `STILL_WAITS` in `notify/chat-words`), since one it refuses is tried again as it is. Only for a console that knows a chat's address, `/#/chat/<session id>`. |
| `INBOX_HELD_CALLS_OPEN` | `page` | `chat`: a held call's message opens its chat too, and not the decision page, for as long as no device can decide there. One from outside iii's chats has none, so its message opens nothing. Whether an Allow given in the chat counts is the gate's to say. |

`INBOX_CHAT_NOTICE` is another matter, above. Turn it on only once that other notice covers all of those cards, has reached the person's device and opened the right chat. Inbox does not check that it is there, so without it they wait unheard. Turned off again, Inbox sends one message for each card that still waits and that it has not told of, even if the other notice did. `true`, `yes`, `on`, `y` and `1` turn it on, in small letters. Any value it does not know counts as `false`, with a warning in the log. It is no setting, because any caller of `configuration::set` can change one.

| Setting | Default | What it does |
| --- | --- | --- |
| `questionMessages` | `true` | Sends a message when an agent or an automation asks a question. Off: questions wait in Inbox without one. Turned on again, it sends one for each question still open. With `INBOX_CHAT_NOTICE` on, this is about automations' questions alone. Requests for approval always send one. So does an item whose details Inbox cannot read or show, an expired agent question among them, unless `INBOX_CHAT_NOTICE` leaves it to its chat. |
| `waitSeconds` | `30` | How long, 0 to 45 seconds, something must have waited before Inbox sends the first message about it, since the person may be looking at it in iii already. What is dealt with by then sends none. A question that runs out within five minutes of that wait is told of at once. |
| `reminderMinutes` | `5` | How long Inbox waits, 2 to 30 minutes, before its one reminder about a held call whose message may not have arrived. |
| `ownClickMinutes` | `3` | How long, 0 to 10 minutes, something the person clicked on a page in iii may wait for their approval before Inbox sends a message. The page they clicked on leads them to the decision itself. |

Change it on the Inbox page's settings, or with `configuration::set` on the entry `inbox` (in Compose `default-inbox`).

The wait counts from when the item came up, and Inbox looks again right when it is over. A look that is under way when the worker stops gets two seconds to finish. A restart in between loses that look, not the item: the sweep, once a minute, finds it. The wait stays under a minute because `notify::chat-notice` rings itself about a question or a held call that is a minute old and that Inbox has not told of. For what an agent says only the person can do it counts from the first such card of the conversation that nobody was told of, for as long as one is there: other words do not start it again.

Notifications use the destination configured for `notify::send`. Each message says that something waits, without copying question text or call arguments to chat. For a held call it carries a link to the [decision page](#deciding-a-held-call) when that page is on, or to its chat where `INBOX_HELD_CALLS_OPEN` says so. When nothing was sent for certain (no destination, more messages than the pace allows, or a service that refused it for now), or notify could not use its records for a question or a reminder, Inbox asks again about once a minute while the item is open. On the device route notify itself waits longer after each refusal, up to 15 minutes. An uncertain send is never repeated under its own id. For a held call Inbox sends one reminder, at the earliest after `reminderMinutes`, when it could not confirm the message, or when `notify::delivery` says that a restart may have lost an accepted one (`possibly_lost`). It has an id of its own and the words that it is a repeat, opens nothing but a chat (`INBOX_HELD_CALLS_OPEN`), and goes out only if the gate still holds that call right before. A call gets one reminder at most: one whose own sending is uncertain is not repeated either. Questions get none. When the gate cannot be read as a call starts to wait, a message without the link goes first, and the one with it follows once it can. Where a held call opens its chat, the first one leads there already, and no second follows.

What an agent says only the person can do (an `action` card, such as waking a computer) can be worded anew at any time. Inbox sends one message about it, and one an hour at most about a conversation with its sub-agents. New words alone are no reason for another. The next thing to do is told again, also when it takes the place of the last one at once. If the hour is not over by then, the message goes out when it is, unless that is done too. Inbox takes a card for the next thing when it was gone in between, or when it says something else and no longer hangs on all it hung on at first (an observer, a timer, a command). So a next thing in the same words, or on the same standing observer, is not told while there was no gap. And the same thing in new words is told again when a timer of it ran out, once an hour at most. A side chat is a conversation of its own here.

Once the gate no longer holds a call, Inbox asks notify to take its messages back (`notify::withdraw`), the reminder among them, at a sweep soon after. For a message it could not confirm that is two minutes after sending at the earliest. The same goes for a question of an automation that was answered or expired. It asks once and nothing waits for it, so a message may stay on a device. Its link then says what became of the call, as far as the gate can tell. For a held call only the gate's own answer counts, never its absence from the harness's list. Messages about an agent's own questions, and about what only the person can do, are not taken back.

## Functions

`inbox::raise`, `inbox::answer` and `inbox::take` refuse a call with a field they do not take, name the field and change nothing.

| Function | Use |
| --- | --- |
| `inbox::raise` | Save a question. The same worker and request id return the same item. A different question under that id fails with `conflict`. |
| `inbox::list` | List your own questions by default. Set `includeClosed` for outcomes. Only `scope: "all"` reads the harness. There, `stockAvailable: false` means the list may be incomplete. |
| `inbox::notices` | For the console page alone: what iii's workers told the person and that is not over, and whether it reached their device. |
| `inbox::get` | Read your own automation question and its outcome by id. Another owner's id returns `missing`. |
| `inbox::answer` | Submit the page's replies to an open question. The first valid answer wins. A late or repeated answer fails. |
| `inbox::take` | Claim an outcome once as the worker that asked. Only a successful claim authorizes the next step of that automation. |
| `inbox::decide-link` | For the worker `page-calls` alone: the address where the person decides a call their own click waits on ([Deciding a held call](#deciding-a-held-call)). |
| `inbox::refresh` | Internal observer of `harness::on-needs-you`. |

Each minute a cron job records expirations and recovers pending events and notifications. A question stays open until answered or its deadline passes. Inbox checks the deadline after reading the question, at answer acceptance. An answer checked at or after the deadline fails. An earlier valid answer can finish writing after the deadline if its compare-and-set wins against expiry. The state worker stores questions and delivery receipts in the private scopes `inbox.questions` and `inbox.delivery`. Both outlive a restart. Outcomes stay available even if the asker is offline. A claim never removes the answer. If a claim's response is lost, check the destination before acting. Use the item id as its idempotency key. Inbox cannot confirm what happened in another system.

### What iii told you

The console page also lists the notices iii's workers sent the person through [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify): a connection that needs a new sign-in, a mail that was not sent, an automation that was paused. Their phone shows two short lines. Here each stands whole, with its links and where they lead, until the worker that told it says that it is over, or for 14 days. One that did not reach the phone says so, and the page warns above the list when any did not, or when `notify` cannot be asked. For that, set `NOTIFY_BACKEND` for Inbox to the value `notify` has. With notices going to a chat there is no list. The page gets this without a grant, as it gets what waits in chats. Agents do not.

### Automation requests

The intended upstream home for `inbox::raise` is a keyed `approval::request` in [approval-gate](https://github.com/iii-hq/workers/tree/main/approval-gate). Stock iii does not offer that function today. The worker name and `requestId` identify a question across attempts. Keep its title, body, choices and deadline stable. A flow can use its question key as `requestId`, keep the returned id and claim the outcome when it can resume. An answer to a question never releases a call or replaces an approval receipt: questions and held calls are kept apart, and nothing in Inbox but the [decision page](#deciding-a-held-call) decides a held call.

### Session items

`harness::needs-you::list` supplies session items. Inbox answers ordinary model questions through `harness::ask::answer`. When `acp-client` opens a question or permission card, it appears through the same index. Open the original conversation for the card's controls. An expired question that still blocks the session stays in the waiting list with a chat link. If a detail lookup fails, other items remain available and the page warns that the list is incomplete. A failed relay stays visible there and in Inbox.

For a pending call, use the session and call ID shown in Inbox to match the record in your configured approval client. On engines that restrict decisions to the command line, use the existing approval helper to retrieve the current request and check its namespace and arguments before deciding. The chat link provides context. The console page shows a redacted excerpt, never releases or edits the call, and cannot supply the rule or reason omitted by the stock gate.

An MCP endpoint that refuses a call without parking a harness turn creates no pending item. A client that needs a decision must hand the action to a supported harness session and follow that session's result. Retrying the refused call or asking an Inbox question cannot create an approval.

## Deciding a held call

An agent's call that waits in approval-gate can be decided on a page Inbox serves itself: what it would do, who asks, the account, every value it would send, **Deny** and **Allow once**, and for the functions the gate names for it **Allow in this chat from now on**. The person shows themselves with a passkey: once to see the page, and again for every Allow. It needs an approval-gate that knows one-call deciders (`--call-decider`), a server that ends HTTPS in front of the socket, and these variables. A wrong value stops the start.

| Variable | Value |
| --- | --- |
| `INBOX_DECIDE_URL` | The page's public origin, such as `https://inbox.example.org`. Unset: the page is off. Give it a name of its own: passkeys are made for its host and work nowhere else, so changing it means making them again. |
| `INBOX_DECIDE_SOCKET` | The Unix socket the page listens on, such as `inbox-decide/page.sock`. Its folder must belong to this worker's user and be closed to everyone else, and nobody but that user and root may be able to replace it or a folder above it. In a user namespace that has no number for root (systemd makes one for a user's service with `BindReadOnlyPaths=`, for example), the worker cannot tell root's folders from another user's: it takes those from `/` down to the first folder of its own user for root's, so check from outside that they are. An absolute link below that folder is refused there. The worker makes the folder when it is missing, and does not start when any of this is not so. The passkeys are kept in the same folder. |
| `INBOX_DECIDE_KEY_FILE` | An Ed25519 private key in PKCS#8 PEM, readable by this worker alone. Start the gate with `--call-decider inbox=<file>`, the file holding its public half as an OpenSSH line. |

`INBOX_DECIDE_LOGIN` and `INBOX_DECIDE_DEVICES`, which the page went by before, stop the start: unset them.

The server in front must run as this worker's user or as root, hand `/decide` and what is under it to the socket, keep the `Host` header and set `X-Forwarded-Proto` itself. With Caddy, `reverse_proxy unix//<absolute path of the socket>` does. **Never put a TCP port between the two:** while Inbox is stopped, another program on the machine could take the port and show a page of its own under this name.

Let a device decide, on the machine Inbox runs on, as its user and with the two first variables set as the worker has them:

```sh
node dist/index.js passkey add             # prints a link: open it on the phone within ten minutes
node dist/index.js passkey list            # the passkeys, their names first, and a device that waits
node dist/index.js passkey forget <name>   # a lost phone: it is signed out and can't sign in again
```

- **No function decides.** The page is not reached through the engine, so an agent, a worker or a page in the console has nothing to call, and none can make a passkey. The gate takes a decision under this worker's name only with a signature by its key, over a challenge for exactly that call.
- **Who gets in.** Whoever holds a passkey made from a link, and whom the device has just verified by fingerprint, face or PIN: a session of 15 minutes, in this browser alone. A link works once, for ten minutes, and a new one ends the one before. **Two devices at most, a phone and a computer say.** The first one decides as soon as it has its passkey. A second one only asks: it shows a code, and the first one has to say yes under `/decide`, where the same code stands, with its own passkey. The code is worked out from the new device's public key, and the yes is signed over that key, so it lets in no other device, and whoever gets hold of a link can add none alone. One asks at a time, for ten minutes; a new link sends it away. The person is sent one message once a second device is in, which is not repeated when it fails. For a new phone, `forget` the old one: the command says which device decides alone from then on, by what its browser said it is (an iPad often says that it is a Mac) and when it was made, and ends any open link, so that nobody comes in as the first device in its place. After ten failed tries within a minute nobody can sign in until that minute is over. The page can't tell who tries, so **whoever can reach it can keep the person out that way**, or by filling the browser with cookies of a shared parent domain. That gains them nothing, and the terminal still decides: let only the person's own devices reach the page. The worker keeps public halves and a hash of the link, never a secret, and no page shows a call without a session.
- **What the passkey signs.** For an Allow the device asks again, and signs this showing of the page, the call's id, when it was asked, the digest of its arguments and which Allow it is. That is of no use for any other call, answer or showing. A wrong or missing signature decides nothing and uses the page up. **Deny** and **Take back** need the session alone. A decision must also be posted by the page itself, over its HTTPS origin, within ten minutes. A second tap decides nothing more and is told what the first did.
- **Where the passkey lives.** The page asks the device for one that stays on it. Some keep it in the person's account instead, and it can then be used on their other devices, each asking for its own fingerprint or PIN. The page says which it became, and so does `passkey list`. A device that keeps its passkey may count its uses, and one whose count does not grow is refused. A copied one always says 0.
- **What an Allow covers.** One call, with exactly the values shown, once. The gate itself refuses it for anything else.
- **Allow in this chat from now on.** This call, and every later call of the same function in the same chat, whatever it would send. The page says so above the button. It is offered only for functions the gate was started with, each named whole (`--call-decider-always <function id>`; keep each in the gate's `always_ask` too, so that every other call of it does ask), only on a call shown whole, and never for one the gate asks about each time; the gate checks all of it again and wants a signature over exactly this answer. The call it is pressed on runs with an approval receipt. The later ones have none, so a function that spends or sends in the person's name still refuses those without an answer of its own. The gate keeps these in memory: **its restart ends them all**. **Each also ends by itself, 12 hours after it was given:** Inbox looks every minute and takes the old ones back with its own key, those given in a terminal too. While Inbox does not run, none ends that way.
- **What runs without asking.** `/decide` lists what counts now: the function, how long ago it was allowed, when it ends, the chat's title, and **Take back**, after which the next call asks again. A call that already started is not stopped, and a Deny ends no such approval. A function approved a second time in the same chat, from a terminal say, is listed twice.
- **When the call asks something else by now.** An allowed call can come back under the same link and ask for a folder. The page always shows what is asked now, and says when that is access to a folder. Before it sends an answer, a Deny too, it reads the call again: if it is no longer what the open page showed, or was allowed meanwhile, nothing is sent and the page shows what is asked now, with a link to answer it. The new question also sends a message of its own. Between that look and the gate's own there is a moment in which a Deny, which the gate ties to no contents, could reach a newer question; it runs nothing.
- **When there is no Allow.** The page says why and offers only **Deny** when a value is hidden or looks like a credential, the call is too long or too deep to show, a number cannot be shown exactly, the gate has no copy of the call that matches its record, the call asks for a folder, or something changed its record since it was asked. Characters that cannot be seen or that reorder text are written out, as `[U+202E]`, so what they hide can be read and allowed. Credentials inside a text are found by their usual shapes, which cannot catch every one. A line that only says where one comes from, such as `token = os.environ["TOKEN"]` or `$(…)`, holds none and is shown. For that the whole value must be a variable, a call or a look-up that ends on its line and does not go on in the next, and the line must be made of plain words. It stays hidden with a word of letters and digits mixed, more than two words or numbers with a digit, a text for when there is no value (`or "…"`, `get("NAME", "…")`), or more than 400 characters. **What gets through:** a secret handed to a call that is made of letters only, or of words with at most two digits at their end, such as `log_in("Summer24")`, up to two groups of four digits, as backup codes have, a password that is a word or the words of a recovery phrase, or is made of signs alone, and a password written as a name is: `{"password": mysecretpassword}`, `$CORRECTHORSE`, or a plain word beside a variable (`$DEPLOY,correcthorse`). None of these can be told from what a script usually says.
- **To know it before asking.** A worker that asks for such a call can take `obstacleIn` from `inbox/readable` and give it the call's values: `{ line: 12, path: ["script"], why: "fallback" }`, or nothing when the page would show them whole. It is the page's own verdict, so the two can't differ in one version, and it never says what stands there; the names in `path` are the call's own. It says one thing at a time. It knows nothing of what the gate hides before the page sees the call, such as a value named `password`, nor of the other reasons above.
- **A longer text, such as a script.** Beside its name stands how many lines and characters it has, and each line has its number, so a line that wraps is not taken for two. Many spaces in a row are written as `[90 spaces]`, since what follows them would be out of sight. A Cyrillic, Greek, Coptic, Armenian, Cherokee or Lisu letter in a word of our letters has its number beside it, as `а[U+0430]`, and so has a word made only of letters that look like ours, but for short ones in a line that is plainly written in that alphabet. So have the usual signs that pass for a slash, a hyphen, a colon, a semicolon or an exclamation mark, a longer dash only where a word starts with it. The page says before the text when it has any of these, a character that starts a new line in some programs, or letters written from right to left, around which the order on the page can differ. Lookalikes within our own alphabet, such as `l` and `I`, are not marked, nor are several accents over one letter.
- **What the page can't read.** A call the gate describes in a way this version does not know is counted on `/decide`, never shown as if it were not there, and takes no answer here. It may wait or may already have been allowed, and the page says so. When such a call comes without its ids, no link to a call that is not listed takes an answer either, since it may be that one. The others are shown as always.
- **When the outcome is not known.** If no clear answer comes back, the page says that the call may have run, and nothing repeats it. Its chat may go on waiting for it, and the gate takes no second Allow. So its link and `/decide` say so, and the link offers **Deny**. If the call never started, the agent is told no and can continue. If it is still running, a Deny does not stop it, and nothing that already ran is taken back. A call from outside iii's chats has none, since the gate runs that one itself.
- **A call from outside iii's chats.** A gate that holds calls for other programs, a coding agent with a key for example, marks them, and the page shows them apart. It says which worker the call came in through, and separately the name and the key the caller gave, both marked as not checked. **The worker's name is no proof either:** the engine supplies it, not the caller, but while the real worker is away any process that reaches the engine's worker port can connect under its name. An Allow covers that one call and never the function's later ones: the page neither offers nor takes that answer. When the caller has not asked about the call for ten minutes, the page says so; the call would still run. A question of a kind the page does not know can only be denied. **A restart of the gate ends the ones that wait,** and the caller has to ask again. After a late Allow nothing wakes the caller: it finds the result only when it asks. With a gate that marks no call, nothing of this shows.
- **How Inbox hears of a call from outside.** It asks the gate for its list once a minute, and whenever the harness says that something changed, so a message can be a minute late. A call is told of once, whichever of the two lists, the gate's or the harness's, has it, and the console's Inbox shows it too. That list waits three seconds for the gate, and then says that it may be incomplete. While the gate can't be asked, only those the harness lists are told of, a click of the person's own among them without its wait. A message without a link says the same as one about an agent's call.
- **A click of the person's own.** A page in iii can ask for something through the worker `page-calls`. That worker alone gets the address of the decision page from `inbox::decide-link`, for a call the gate holds for it and only while it waits, so the page can open it at once. It fails as `missing` when nothing waits, as `unavailable` when the gate can't say, and as `closed` where there is no decision page. The address decides nothing.
- **A link to a call that is gone.** Where the gate can say it (`approval::waiting-outcome`), the page tells what became of the call: allowed, denied, not answered in time, taken back, or ended by a restart. It says when, and for a call from outside also the function, the unchecked name and the account, where the gate says them, never a value. After a restart the gate has these from stored state, so they are no proof. A state it does not know is told as not known, never as run. **The calls that waited when the gate restarted are listed on `/decide` by themselves,** since nobody tells the caller: nothing ran, and the agent has to ask again. The gate has no list of these, so the page asks it about the newest 300 calls whose links Inbox made in the last three days, for three seconds at most, and says when it could not check them all. Inbox keeps the two ids behind each link it made in `links.json`, in the folder of the page's socket, for seven days and at most 1,000 links. Without a session every link leads to the same sign-in, whether its call waits, is gone or never was.

**Limits.** Anyone who can unlock one of the person's devices can allow a call, and let a second device in with a link. So can a program on this machine that runs as root or as this worker's user: it can read the page's key, make a link or add a passkey. The passkey is checked by this worker, not by the gate.

## Events

`inbox::on-raised` reports a new automation question and `inbox::on-settled` an answer or expiry. Both carry only `id` and `event_id`. Delivery is at least once while observed. Publishers share a lease and recheck the receipt before raising an event. A crash before the receipt is saved or a lease expiring during publication can repeat the same event id. Deduplicate by `event_id` and read current state with `inbox::get`. After downtime check outstanding ids directly. For session changes observe `harness::on-needs-you`.

## Permissions

The default agent guard denies the entire Inbox namespace. The app caller check on `inbox::answer` keeps harness agents out, but proves neither which page made the call nor who is using it. Every page of the same console tab has the same access. Missing or ungranted caller names are refused with `forbidden`, except the console page for [session items](#configuration). Never grant shared agent gateways a worker's identity. A name in a request or its metadata grants nothing.
