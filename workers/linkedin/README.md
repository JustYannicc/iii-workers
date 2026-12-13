# linkedin

Reads and edits a person's own LinkedIn profile: headline, about, experience, education, skills, open to work and featured. LinkedIn has no API that writes a member's profile, so this worker works the way the person would: it asks [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) to open LinkedIn's own edit forms in a private tab signed in as them, fill them in and press Save, at a person's pace. It never holds the session, a cookie or the password, and neither does any agent that calls it.

## Install

```sh
iii call compose::add worker=linkedin
iii call compose::add worker=connect
iii call compose::add worker=web-sessions
iii call compose::add worker=browser
```

It needs [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect), `web-sessions` and iii's `browser` worker on the engine, and a LinkedIn account added on Connect's page and signed in through `web-sessions` (see [The first account](#the-first-account)). The worker registers the service `linkedin` with Connect as it starts, so Connect's page offers **Connect** for LinkedIn. Saving a change also needs iii's `approval-gate` with receipts (`approval::receipt::consume`, the change listed in [`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/tree/main/docs/upstream.md) as "a receipt for a person's allow, spent once"); with stock `approval-gate`, or none, every save is refused and only the preview works (see [Saving needs the person's approval](#saving-needs-the-persons-approval)). And it needs the machine's operator to say where LinkedIn sees the person from, in the worker's environment: `LINKEDIN_EGRESS_ROUTE`, or `LINKEDIN_ALLOW_ENGINE_ADDRESS=1` (see [Configuration](#configuration)). With neither, every function that opens a LinkedIn page fails with `ExitNodeRequired` and nothing is sent.

## Quickstart

With `LINKEDIN_ALLOW_ENGINE_ADDRESS=1` in the worker's environment:

```sh
iii call linkedin::profile::get
# { "account": "personal", "profile": "example-person-000", "name": "Example Person", "headline": "Engineer at Acme",
#   "experience": [{ "id": "12", "title": "Engineer", "company": "Acme · Full-time", … }], … }

iii call linkedin::profile::set-headline::preview '{"headline":"Staff Engineer at Acme","audience":"everyone who can see the LinkedIn profile"}'
# { "status": "preview", "account": "personal",
#   "change": "Set the LinkedIn headline to \"Staff Engineer at Acme\", seen by everyone who can see the LinkedIn profile",
#   "shown": { "headline": "Staff Engineer at Acme" } }

# The change itself, with the same input, is the save. It runs only on the person's allow of exactly
# this call in approval-gate, made by an agent through the harness; from the CLI it is refused,
# before any page is opened:
iii call linkedin::profile::set-headline '{"headline":"Staff Engineer at Acme","audience":"everyone who can see the LinkedIn profile"}'
# NeedsPersonApproval { reason: "not_through_harness" }: nothing is saved
```

Every function takes `account`, the name the LinkedIn account was signed in under in `web-sessions`; leave it out when there is only one.

## Configuration

The worker's environment, set by whoever runs the engine. Neither is a setting: any caller of `configuration::set` could change a setting, and where LinkedIn sees the member is the machine operator's choice.

| Variable | What it does |
| --- | --- |
| `LINKEDIN_EGRESS_ROUTE` | The egress route of iii's `tailscale` worker every LinkedIn page must leave by, such as `home`: a name of lowercase letters, digits and hyphens, as `tailscale` takes it. Every run requires it (see [Where LinkedIn sees the person from](#where-linkedin-sees-the-person-from)). A value that is not a route's name is `ExitNodeRequired` |
| `LINKEDIN_ALLOW_ENGINE_ADDRESS` | `1` lets LinkedIn traffic leave from the engine's own address when no route is named. Anything else, or unset, does not |
| `LINKEDIN_SITE_ORIGIN` | For a proof against a stand-in only: a loopback origin (`http://127.0.0.1:<port>` or `http://localhost:<port>`) takes the place of `https://www.linkedin.com` in the site web-sessions drives, which web-sessions accepts only with `WEB_SESSIONS_ALLOW_LOOPBACK=1`. Any other value is ignored, with a warning when the worker starts |

With no route named and no `LINKEDIN_ALLOW_ENGINE_ADDRESS=1`, every function that opens a LinkedIn page fails with `ExitNodeRequired`, naming `LINKEDIN_EGRESS_ROUTE`, and nothing is sent. A save asks for the person's approval before anything else, so a save the person allowed spends that allow and then fails the same way; its preview, which comes first, has already failed with `ExitNodeRequired`, so a person is not normally asked. The functions that open no page (the refusals and the describe functions) answer as always.

Entry `linkedin` in iii's configuration worker for the rest, changed with `configuration::set` while the worker runs.

| Setting | Default | What it does |
| --- | --- | --- |
| `pace_ms` | `5000` | The least time between two LinkedIn pages for one account. The worker registers LinkedIn with `web-sessions` at this pace, and again when it changes. `web-sessions` never goes faster than its own `pace_ms`, whatever this says |
| `save_wait_ms` | `15000` | How long an edit waits for a form to appear, and for LinkedIn to close it after Save, before failing with `PageChanged` |

This worker runs nothing in the background: no polling, no schedule. `web-sessions` does: its keep-alive opens every connected account each `keep_alive_hours` (12 by default) to check it and save its renewed session, which for a LinkedIn account is a LinkedIn page, from the engine's own address, whatever this worker's environment says. An account whose `routes` entry in `web-sessions` names an egress route (`{ "runs_on": "engine", "egress": "<route>" }`) is never opened by the keep-alive; set that entry for the account to keep LinkedIn from seeing it from the engine's address between calls.

## Functions

| Function | Does |
| --- | --- |
| `linkedin::profile::get` | The profile: name, headline, about, open to work, and the experience, education, skills and featured lists with each entry's `id`. `sections` picks lists; each list is a page of its own (see [Reading the profile](#reading-the-profile)) |
| `linkedin::profile::set-headline` | Sets the headline |
| `linkedin::profile::set-about` | Sets the About text |
| `linkedin::profile::experience::add` / `edit` / `remove` | A role: title, company, employment type, location, location type, start, end (`"present"` for a current role), description. An add says `share_with_network` (see [Adding a role or a school](#adding-a-role-or-a-school)); a removal names the role's `title` beside its `id` |
| `linkedin::profile::education::add` / `edit` / `remove` | A school: school, degree, field of study, start, end, grade, activities, description. An add says `share_with_network`; a removal names the `school` beside its `id` |
| `linkedin::profile::skills::add` / `remove` | A skill; a removal names it (`name`) beside its `id` |
| `linkedin::profile::open-to-work::set` | Open to work on, with `visibility` (`recruiters_only` or `all_members`) and roles to add. Turning it off (`open: false`) is refused with `NeedsAnotherRoute` before anything is asked or opened (see [What is read before Save](#what-is-read-before-save)) |
| `linkedin::profile::featured::add` / `remove` | A featured link or one of the person's own posts (`urn:li:activity:<id>`); an uploaded file (`kind: "media"`) is refused with `NeedsAnotherRoute`, before the save asks for approval. A removal names the item's `title` beside its `id` |
| `<change>::preview` (`linkedin::profile::set-headline::preview` and one beside each change above) | The change's preview, with the change's own input: the form filled in, the change in words, and what the form shows right before Save; saves nothing and asks nobody |
| `linkedin::messages::send`, `linkedin::connections::invite`, `linkedin::posts::create`, `linkedin::comments::create`, `linkedin::reactions::add`, `linkedin::endorsements::give`, `linkedin::people::get`, `linkedin::follows::add`, `linkedin::feed::list`, `linkedin::jobs::search`, `linkedin::jobs::apply`, `linkedin::profile::photo::set`, `linkedin::account::change` | What this worker does not do: each fails with `NeedsAnotherRoute`, naming the route that does it and why this worker does not (the table below), and opens no page |

Every change changes one thing, in two calls with the same input:

1. **Preview.** `<change>::preview` opens LinkedIn's form, fills it in as asked, and reads it right before Save. Nothing is saved. It returns `status: "preview"`, the change in words (`change`: what the profile says once saved, built from the input) and what the form shows right before Save (`shown`). Show the person both.
2. **Save.** The change itself, with the same input. approval-gate holds it for the person, with a one-line description of what it would do, and the person allows exactly that call.
3. The save asks for that allow before it does anything else, spends it once, and otherwise fails with `NeedsPersonApproval` before any page is opened. It builds its write with `web-sessions`' `approvedWrite` from that proof and from its own arguments, then runs the same steps: the form is filled in again, read again right before Save, and `web-sessions` presses Save only if it shows exactly what the call's arguments say. The call returns `status: "saved"` and the same `change`. A form that shows something else fails with `NotAsAgreed`, and nothing is saved.

Each argument is the change itself; nothing from the preview is passed back. The sentence goes to `web-sessions` as the write (`intent.write`), and the steps and the sentence are the same in both calls. An edit reads the entry's form first, so the sentence names the entry as the person knows it ("the role "Engineer at Acme" (id 12)"), and a box such as "I am currently working in this role" is clicked only when it is not already as asked. An edit changes only the fields it names.

### What is read before Save

Save is the one step that commits (`commits: true`); every step that fills the form in before it is marked `prepares`, since it changes only the open form, which only the person sees. Right before Save, with nothing between them, one preview reads the fields that hold what is published, live (`prop: "value"` for what was typed or picked, `prop: "checked"` for a switch or a radio button), and names them as `published: { content, audience? }`. What each must read is rebuilt from the call's own arguments, never from a page: the headline as typed, the share switch as asked, the entry's name as given. `web-sessions` refuses any fact there that is not among the arguments the person approved.

- **Who sees it.** Where the form shows it, it is read there as `audience`: the share switch on a new role or school, Open to work's choice of who sees it. Where it does not (headline, About, edits, removals, skills, featured), the call states it in `audience`, which is required and has one value, `"everyone who can see the LinkedIn profile"`: LinkedIn shows the profile's fields to whoever can see the profile, and the person approves who sees a change, so it is one of the arguments and approval-gate's line says it.
- **Typeahead fields** (location, school, skill) are read back too: LinkedIn's first suggestion is taken only when it reads exactly as given. Otherwise the preview fails with `NotAsAgreed`, its `expected` and `found` saying what was asked and what LinkedIn would save; call again with LinkedIn's words.
- **Not read back.** A role's employment type and location type are chosen by LinkedIn's words for them, and an end of `"present"` is a box, so a role edit names at least one field the form reads back as given (title, company, description, location, start, or an end date) and changes those only beside one. Open to work's roles become chips on the form and are not read back. Turning Open to work off is refused with `NeedsAnotherRoute` (LinkedIn's own app, by the person): LinkedIn deletes it from a form that shows nothing reading as the call's own words, so there is nothing to hold the save to.
- **Removals** name the entry as `linkedin::profile::get` shows it beside its `id` (a role's `title`, a `school`, a skill's `name`, a featured item's `title`). Delete only opens LinkedIn's confirmation; the name is read on the entry's form right before the confirmation's button, which is the step that commits, and an entry named otherwise is `NotAsAgreed`, with nothing removed.
- **A featured post** is held to its urn, which LinkedIn puts on the post, read right before the menu's "feature" item.

### Adding a role or a school

Adding a role or a school can tell the person's network about it: LinkedIn's form has a switch for that ("Share with network", "Notify network"). `share_with_network` is required, and false unless the person asks for their network to be told. The worker reads how the form was sent first, clicks the switch only when it does not already stand as asked, and the preview right before Save reads it live as who is told: the save goes on only if it stands as the person approved. The sentence, and approval-gate's line, end with "not shared with the person's network" or "shared with the person's network". The switch's selector and its starting state are not yet checked against LinkedIn's live pages; a form without the switch fails with `PageChanged` before anything is saved.

### Saving needs the person's approval

A profile change is published in the person's name for others to see, so every change function is marked `onBehalf: "sends"` and goes through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval): its handler starts with `requirePersonApproval`, which spends approval-gate's receipt for the person's allow of exactly this call, with exactly these arguments, in this agent session, before it opens any page, reads its settings or checks the egress. Only refusing an uploaded file to feature, and turning Open to work off, come before it, from the input alone. Its preview, a function of its own, saves nothing and asks for nothing.

`web-sessions` checks only that the form shows what the call's arguments say; it cannot know a person approved anything. None of these is the person's allow, and each is refused with `NeedsPersonApproval`, with nothing saved:

- approval-gate holding the call while the person decides;
- an allow rule or an "always allow" grant that lets the call through;
- mode `full`, in which nothing is held;
- the same input as the preview, with no allow;
- an allow already spent, or one for other arguments (another headline, another entry);
- a call that does not come from the agent harness (another worker, the CLI, a schedule);
- an argument longer than approval-gate's card shows: the card shows strings up to 256 characters, so an About text (or any other argument) longer than that is refused with `reason: "not_shown_in_full"`;
- an engine whose approval-gate keeps no receipts (`gate_without_receipts`), or that runs none (`no_gate`).

The failure's `reason` says which case it was; an agent treats every reason alike: nothing was saved, it never retries the same call, and it asks the person.

`MaybeDone { step, committed, cause }` means Save acted and the run failed after it (`committed` is the Save step, `step` the one that failed): the change may be saved. The worker reads the profile back where it can tell (the headline, the About text, a skill added, an entry removed) and answers `status: "saved"` when it shows the change; otherwise `MaybeDone` comes back. Read the profile back and tell the person it may be done; never run the same save again as if nothing happened.

They fail with `NeedsPersonApproval` (above), `MaybeDone` (above), and with `web-sessions`' other failures, unretried: `NeedsPerson { why, fix }` (signed out, LinkedIn's security check, a captcha, a second factor: the person acts, and `fix` says how), `PageChanged` (LinkedIn's page no longer looks as this worker expects: [src/pages.ts](https://github.com/JustYannicc/iii-workers/blob/main/workers/linkedin/src/pages.ts) needs updating), `NotAsAgreed` (the form does not show what the call's arguments say, `expected` and `found` saying how; nothing saved), `NotAllowed`, `TooFast { retry_after_ms }` and `SiteUnavailable`. `ExitNodeRequired { variable }` means the machine names no egress route and does not allow the engine's own address, so nothing was sent: whoever runs the machine sets `LINKEDIN_EGRESS_ROUTE` or `LINKEDIN_ALLOW_ENGINE_ADDRESS=1`. `RouteUnavailable` means the machine names an egress route and the account does not leave by it, so nothing was sent (see [Where LinkedIn sees the person from](#where-linkedin-sees-the-person-from)). `UnexpectedPage` means a page read back in a shape this worker does not know. `NeedsAnotherRoute { route, reason }` says what this worker does not do, the route that does it, and why this worker does not: turning Open to work off, featuring an uploaded file, and every refusing function in [What a person does in LinkedIn's app](#what-a-person-does-in-linkedins-app). `NotPossible { reason }` is for what no route does for an agent; nothing here is.

## What a person does in LinkedIn's app

Of the 22 things below, 7 go through LinkedIn's own edit forms, 15 need another route (each call refuses with `NeedsAnotherRoute`, naming the route), and 0 are not possible for an agent. The route and the reason are the failure's `route` and `reason`.

| In LinkedIn's app | Through LinkedIn's own forms | Through another route | Not possible |
| --- | --- | --- | --- |
| See their own profile | `linkedin::profile::get` |  |  |
| Change their headline, About text | `linkedin::profile::set-headline`, `linkedin::profile::set-about` |  |  |
| Add a role or a school, telling the network or not | `linkedin::profile::experience::add`, `linkedin::profile::education::add` |  |  |
| Change or remove a role or a school | `linkedin::profile::experience::edit`, `::remove`, `linkedin::profile::education::edit`, `::remove` |  |  |
| Add, remove a skill | `linkedin::profile::skills::add`, `linkedin::profile::skills::remove` |  |  |
| Turn Open to work on | `linkedin::profile::open-to-work::set` |  |  |
| Feature a link or one of their posts, remove a featured item | `linkedin::profile::featured::add`, `linkedin::profile::featured::remove` |  |  |
| Turn Open to work off |  | `linkedin::profile::open-to-work::set` with `open: false`: LinkedIn's own app, by the person. LinkedIn's form shows nothing that reads as the call's own words when it deletes Open to work, so web-sessions has nothing to hold the save to before it is confirmed |  |
| Feature an uploaded image or document |  | `linkedin::profile::featured::add` with `kind: "media"`: LinkedIn's own app. web-sessions has no step that uploads a file; a link to the file can be featured here |  |
| Change their photo or banner |  | `linkedin::profile::photo::set`: LinkedIn's own app. web-sessions has no step that uploads a file |  |
| Read and send messages, InMail |  | `linkedin::messages::send`: LinkedIn's own app, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that send messages |  |
| Send or accept a connection request |  | `linkedin::connections::invite`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that add contacts or send invitations |  |
| Post |  | `linkedin::posts::create`: LinkedIn's own app, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that create posts |  |
| Comment on a post |  | `linkedin::comments::create`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that comment on posts |  |
| Like or react to a post |  | `linkedin::reactions::add`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that like or react to posts |  |
| Endorse someone's skill, write them a recommendation |  | `linkedin::endorsements::give`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that drive engagement, and an endorsement or a recommendation lands on another member's profile |  |
| View someone else's profile |  | `linkedin::people::get`: `exa::web::search` with category `people`, for what is public about the member on the web, not their LinkedIn profile. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that scrape or copy members' profiles, and viewing a profile while signed in shows in that member's "Who viewed your profile" |  |
| Follow a member, a company or a page |  | `linkedin::follows::add`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that drive engagement, following members, companies and pages included |  |
| Read their feed |  | `linkedin::feed::list`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that scrape or copy the service, the feed included |  |
| Search jobs |  | `linkedin::jobs::search`: LinkedIn's own app or site, by the person. This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that scrape or copy the service, its job listings included |  |
| Apply to a job (Easy Apply) |  | `linkedin::jobs::apply`: LinkedIn's own app. An application sends the person's details and CV to an employer, and web-sessions has no step that uploads a file |  |
| Change their email or password, close the account |  | `linkedin::account::change`: LinkedIn's own settings, by the person. Changing the account's email or password, or closing it, asks for the person's own password, which web-sessions withholds from every worker, and this worker declares no settings page |  |

Each refusing function changes nothing, opens no page and asks no approval, whatever the machine's egress; its wide event says why (`refused`). Those that would reach another person (a message, an invitation, a post, a comment, a reaction, an endorsement, a follow, viewing a member's profile, which shows in their "Who viewed your profile", the photo or banner, and Easy Apply) are declared as the sends they would be: `onBehalf: "sends"` with a describe line and `NeedsPersonApproval` among their failures, `refuses` saying why, served by person-approval's `refusing`, so building one means removing `refuses` and asking for the person's approval. Reading the feed and the job listings stay `readOnly`, and changing the account itself (its email, its password, closing it) is the person's own account, reaching nobody else: `onBehalf: "nobody_else"`, which takes no `refuses`, with a handler that fails the same way.

## Where LinkedIn sees the person from

The machine's operator chooses, in the worker's environment; with neither variable set nothing reaches LinkedIn (`ExitNodeRequired`). With `LINKEDIN_ALLOW_ENGINE_ADDRESS=1` and no route, LinkedIn traffic leaves from the engine's own address, `web-sessions`' default. LinkedIn sees that address for every page this worker opens, and for `web-sessions`' keep-alive (see [Configuration](#configuration)), and may treat a new address, or a data centre's, as a reason for its security check.

With `LINKEDIN_EGRESS_ROUTE` set in the worker's environment (a named egress route of iii's `tailscale` worker, as [`asvz`](https://github.com/JustYannicc/iii-workers/tree/main/workers/asvz) takes `ASVZ_EGRESS_ROUTE`), every run this worker asks of `web-sessions`, reads included, carries `require_egress: <route>`: `web-sessions` refuses it with `RouteUnavailable`, before anything is sent, unless the account's `routes` entry in `web-sessions` is exactly `{ "runs_on": "engine", "egress": "<route>" }`. Set that entry too; with it, `web-sessions` holds the sign-in to the route and its keep-alive never opens the account.

web-sessions sends no browser tab through an egress route, so with `LINKEDIN_EGRESS_ROUTE` set every function fails with `RouteUnavailable` and nothing reaches LinkedIn. [`web-sessions`' README](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) says why: the stock `browser` has no proxy per private tab.

## Reading the profile

A read only goes to pages and reads them: `web-sessions` refuses a read that clicks. So nothing is opened by clicking ("Show all", "see more"): the top of the profile is read at `/in/me/`, and each list at its own details page (`/in/<profile>/details/experience/` and the like), which shows every entry with its edit link. That costs one page per list, at the account's pace: a full read is five pages, about 20 seconds at the default `pace_ms`, and the first read of an account learns its profile's address first. Pass `sections` to read only the lists needed.

The profile's address is read off the top card's "Contact info" link, not the page's canonical `<link>`, which `web-sessions` withholds like every `link`, `meta` and `script` element. The worker never reads a credential: LinkedIn's CSRF token is in its forms and pages, where `web-sessions` withholds it, and its forms post it themselves.

## LinkedIn's terms, and a person's pace

LinkedIn's User Agreement restricts automating a member's account: it forbids bots and scripts that scrape or copy the service, automated messaging, posting and reacting, and getting around its security checks, and LinkedIn may restrict an account it believes breaks these rules. Read the current terms before connecting an account; using this worker is the account holder's decision.

The worker is built to act as the person would, and only when they ask:

- **One change per call, each allowed by the person.** Every change is previewed first and saved only on the person's allow of exactly that call, used once; its sentence says what changes.
- **A person's pace.** One LinkedIn page every 5 seconds per account by default (`pace_ms`), never faster than `web-sessions` allows; a call that would go faster fails with `TooFast` instead of queueing.
- **Nothing in the background of its own.** No polling, no schedule, no keep-alive in this worker. `web-sessions`' keep-alive does open each connected account every `keep_alive_hours`, from the engine's own address unless the account's `routes` entry names an egress route (see [Configuration](#configuration)).
- **LinkedIn's own forms, not its private API.** Edits go through the same pages a person uses, so LinkedIn's own checks run on them. No JSON endpoint is declared, so `web-sessions` refuses any.
- **Its checks stop it.** LinkedIn's security check ("let's do a quick security check") and captcha are declared to `web-sessions` as pages that need the person, so a run stops at once with `NeedsPerson`, and the account waits for its person instead of being retried.
- **Only the person's own profile.** It reads no other member's profile and sends nothing to anyone: what would (messages, invitations, posts, comments, reactions, endorsements) refuses with `NeedsAnotherRoute`.

## Permissions

`linkedin::profile::get` and every `<change>::preview` only read, so agents may call them; so may `linkedin::feed::list`, `linkedin::jobs::search` and `linkedin::account::change`, which refuse and reach nobody. Every change, and every refusing function that would reach another person, acts in the person's name and is left out of `iii-permissions.yaml`, so each needs approval: put each in approval-gate's `always_ask`, so no mode, rule or grant lets one through. Their contracts tell iii's rules the account, and that a preview reads while a change writes. In mode `full`, or under an allow rule, nothing is held, no receipt is left, and the save is refused (see [Saving needs the person's approval](#saving-needs-the-persons-approval)).

Each change function, and each refusing function that would reach someone, has a describe function, `<function>::describe`, which approval-gate calls to show the person deciding one line built from the call's input: for a change, which account (the default account when none is named), what changes, naming an entry by its id (and a removed one by its name), and who sees it; for the others, as which account and what would be sent to whom. They change nothing, and `iii-permissions.yaml` lists them. `linkedin::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

LinkedIn belongs to this worker in `web-sessions` and in Connect: it registers the site under its own name when it starts, and the `web_session` service of the same id with Connect, where the person's LinkedIn accounts are kept, and makes every `web-sessions` call itself, so another worker, or a call that names no worker, gets `NotAllowed` there. Agents are denied `web-sessions::*`, so an agent changes the profile only through `linkedin::*`.

## Observability

Each invocation is one wide event, with the kind of change (or, for a refusing function, `refused`: why), the number of steps it sent, whether it was a save, whether it ended at the preview or saved, on a `MaybeDone` its `cause` and `step`, and, on a save, `personApproval`: whether the person's allow was found and, if not, its `reason`. The profile's content, the sentence and the values typed never go on it, and the worker sets `III_DISABLE_TRACE_PAYLOADS` to `1` unconditionally, before it serves anything, whatever its environment says, so its inputs and outputs stay out of the engine's traces too. `web-sessions`' own event for the run says the account and whether it wrote.

## Proof

The tests run every function on `testLayer` with `web-sessions` standing in: the steps and the sentence each function sends (Save marked `commits`, every step before it that acts marked `prepares`, the preview right before Save naming what is published and who sees it), each read made only of `go` and `read`, every save refused without the person's allow and saved on it (once, and only for exactly that call), with approval-gate's receipts standing in (`person-approval/testing`), the describe lines, how each failure comes back, and a `MaybeDone` settled by reading the profile back. They run again through `web-sessions`' own run, register and sign-in, with its records in a stand-in for iii's secrets worker, against a stand-in on `127.0.0.1` whose forms are shaped like LinkedIn's edit pages, with its security check and captcha, and whose switches and fields keep a live state apart from the attributes they were sent with. There:

- each change is previewed with the profile left as it was, then saved on the person's allow;
- a new role is added with the stand-in's share switch turned off, as no share was asked for, and a new school asked to be shared is added with it left on;
- a save is refused with `NeedsPersonApproval` and nothing saved when approval-gate holds the call, when a rule or a grant lets it through, in mode `full`, with no allow, and when it is made outside the harness's session;
- a form that changes between the preview and the save is `NotAsAgreed`, with nothing saved, and an allow for one headline does not save another;
- each form's hidden CSRF token and the page's CSRF meta tag read `[withheld]` while saves still post the token;
- Connect signs the account in from the vault, while a login from the linkedin worker is `NotAllowed`, as is a run from a second engine named for another worker, and one that names no worker.

On `testLayer` they also prove that turning Open to work off and featuring an uploaded file refuse with `NeedsAnotherRoute`, opening no page and spending no approval, as does every refusing send, each marked and described; that an add sets the share switch off unless asked and on only when asked, saying which in the sentence and in approval-gate's line; that every refusing function fails with `NeedsAnotherRoute` naming its route and why, and asks nothing of `web-sessions`; that every function that opens a page (every read, preview and change: each served function but the refusals and the describe functions) fails with `ExitNodeRequired`, sending nothing, when no route is named and the engine's address is not allowed (a save the person allowed spends the allow first, since it asks before anything else), carries `require_egress` on every run when a route is named, and carries none when only the engine's address is allowed; that a route name that is not one, or an allow other than `1`, is `ExitNodeRequired`; and that the worker sets `III_DISABLE_TRACE_PAYLOADS` to `1` whatever its environment says.

No test touches LinkedIn.

### The live proof

`live/prove.ts` runs the same path on a real engine, against the stand-in only: `live/stand-in.ts` serves the tests' stand-in pages (`tests/stand-in/site.ts`) on a loopback port, and `live/gate.ts` stands in for approval-gate with receipts (person-approval's `GateStandIn`, in a process named `approval-gate`), since stock approval-gate keeps none. From the repository's root, with the pinned iii:

```sh
pnpm engine --with browser --with cron
node workers/linkedin/live/stand-in.ts 4731
# connect, web-sessions and linkedin, each from its folder, with the worker's dev command minus --watch:
#   web-sessions: WEB_SESSIONS_MANAGERS=connect,linkedin-proof WEB_SESSIONS_ALLOW_LOOPBACK=1
#   linkedin:     LINKEDIN_SITE_ORIGIN=http://127.0.0.1:4731 LINKEDIN_ALLOW_ENGINE_ADDRESS=1
cd workers/linkedin && LINKEDIN_SITE_ORIGIN=http://127.0.0.1:4731 \
  III_HTTP_URL=<the http worker's address, which pnpm engine prints> \
  III_URL=<.env's III_URL> node live/prove.ts
pnpm engine stop
```

It prints each check with what it saw, and `ALL PASS`:

- (a) Connect lists `linkedin` as a web service in a suite of its own, and web-sessions refuses a registration of the site from another worker (`NotAllowed`);
- (b) the account `personal` is made by pressing **Connect** on Connect's own page (`/connect/start?service=linkedin&account=personal`, same-origin, through iii's http worker) and signed in from the vault with the stand-in's login, as an account manager does; web-sessions and Connect both say `connected`;
- (c) `linkedin::profile::set-headline::preview` fills the stand-in's form, says who sees the headline (everyone who can see the profile), and the stand-in records no write;
- (d) the save through the harness is `NeedsPersonApproval` with no gate on the engine (`no_gate`), and with the gate but no allow (`not_allowed`), the stand-in recording no write;
- (e) on the person's allow of exactly that call, the save posts the headline approved to the stand-in's edit form once; the same call again is `NeedsPersonApproval` (`allow_used`) and posts nothing;
- (f) a removal of a role, previewed and allowed, whose role is renamed on the page before the save, is `NotAsAgreed` at the preview right before Save, and nothing is removed.

Nothing in it reaches LinkedIn: every value is the stand-in's own.

The paths and selectors in [src/pages.ts](https://github.com/JustYannicc/iii-workers/blob/main/workers/linkedin/src/pages.ts) are what LinkedIn's pages are known to use. They are unverified against LinkedIn's live pages; [The first account](#the-first-account) says how to check them.

## The first account

The first time a LinkedIn account is connected, check the description against what LinkedIn shows that account:

1. Start `browser`, `connect`, `web-sessions` and `linkedin`, with the operator's choice of egress in `linkedin`'s environment (see [Configuration](#configuration)). `linkedin` registers LinkedIn with `web-sessions`, and its `web_session` service `linkedin` with Connect, as it starts.
2. Add the account on Connect's page (**Accounts** in iii's console, or `<public_url>/connect`): **Connect** beside LinkedIn, under a name such as `personal`. Connect makes the account and asks `web-sessions` to sign it in; `web-sessions` takes a sign-in only from LinkedIn's own worker or an account manager (Connect), so `iii call` names no worker and is refused. A login from the vault is likely to meet LinkedIn's security check, so the person signs in in the private tab that opens in iii's Browser app, and presses Continue there. `web-sessions::accounts::list` and Connect's Accounts page then say `connected`. The live proof (see [Proof](#the-live-proof)) adds an account the same way against the stand-in.

3. Run discovery (`web-sessions::discover`, then `web-sessions::discoveries::get`, which take the same callers as a sign-in) while the person edits one thing by hand (their headline, set back afterwards), and presses Continue. While they edit, note the addresses the tab shows for the profile, the edit dialog and its Save.

4. Check the declared pages against what discovery and the tab showed:
   - every address the person passed through matches one of `pages` in [src/site.ts](https://github.com/JustYannicc/iii-workers/blob/main/workers/linkedin/src/site.ts) (`/in/<profile>/edit/intro/` and the like); discovery lists only what the pages called for data, never a page, so these come from the tab;
   - discovery shows the edit was saved by LinkedIn's own call (a `POST` under `/voyager/api/`), which confirms the form route works for this account; nothing of it goes into `endpoints`, which stay empty;
   - the add-a-role and add-a-school forms show the share switch at `SHARE` in [src/pages.ts](https://github.com/JustYannicc/iii-workers/blob/main/workers/linkedin/src/pages.ts), and it starts on; correct the selector, and this README, if not;
   - `iii call linkedin::profile::get account=personal` returns the person's name, headline and lists with ids; a field that comes back `null`, or a `PageChanged`, names the selector in [src/pages.ts](https://github.com/JustYannicc/iii-workers/blob/main/workers/linkedin/src/pages.ts) to correct.
5. Preview one real change the person wants and show it to them. Saving it needs an approval-gate with receipts (above); where the engine has none, the person makes the change on LinkedIn, and `linkedin::profile::get` reads it back.
