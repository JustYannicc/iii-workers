# asvz

[ASVZ](https://www.asvz.ch), the university sports association, as functions on the engine. It covers the timetable anyone can read, and a member's enrolments, memberships and course registrations. It enrols and withdraws when it is asked to, one attempt at a time, and raises events when a followed lesson's enrolment is about to open, a place comes free, or the lesson is cancelled or moved. These are building blocks for automations; the worker never enrols, withdraws or retries by itself.

The worker uses [web-sessions](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) for every request. The timetable and individual lessons use its guest session even when a member is signed in. Member requests use the selected account. The worker makes at most one request a second across both.

**ASVZ's terms forbid booking by bots or scripts, and allow a suspension for it.** Its house rules also count every enrolment that is not attended: a member who enrols and does not come gets a reminder, then a warning, then an eight-day suspension from all of ASVZ's sport. These functions act in the member's name, and whoever runs them is responsible for how they are used.

## Install

```sh
iii call compose::add worker=asvz
iii call compose::add worker=web-sessions
iii call compose::add worker=connect
```

For member sign-in, also install iii's browser worker. The timetable needs no account.

## Quickstart

```sh
iii call asvz::lessons::search text=yoga free_only=true limit=3
# { "lessons": [ { "id": 800001, "title": "…", "starts": "2026-12-15T08:00:00+01:00",
#   "places": { "free": 48, "max": 60, "taken": 12 }, "enrolment": { "opens": "…", "closes": "…" }, … } ],
#   "total": 212, "next_offset": 3 }

iii call asvz::lessons::get lesson_id=800001
iii call asvz::follows::add lesson_id=800001 whole_class=true
```

## Configuration

The browser and network route belong to `web-sessions`. By default requests leave from the engine's address. For a required exit route, set `routes.asvz` in web-sessions to `{ "runs_on": "engine", "egress": "<route name>", "on_down": "fail" }`. This covers guests and members unless an account overrides it.

If the route fails, check its exit node in Tailscale settings. Return to Connections when the route is verified. Keep existing accounts.

Watch and follow settings are in entry `default-asvz` in the default Compose namespace (`asvz` when started directly). Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `leadSeconds` | `120` | How long before enrolment opens `asvz::on-enrolment-opening` is raised for a followed lesson (60 to 86 400). Followed lessons are looked at once a minute, so it comes up to a minute later than this |
| `checkEveryMinutes` | `10` | How often to check each watched or followed lesson (2 to 120 minutes) |
| `lookAheadDays` | `14` | How far ahead a followed class's lessons are looked for |

The pace is code, not a setting: requests to ASVZ go at least a second apart, whoever calls, and one at a time for each member and for the public timetable, the next a second after the last has ended. Enrolling is one attempt, made when `asvz::enrolments::create` is called: before enrolment opens it answers `NotOpenYet` with when it opens, and it never waits or tries again by itself. An answer of 5xx, 408 or 429, or none at all, may have been taken, or may still be, so the place is read back: held, the call returns it; otherwise it says `EnrolmentUnknown`, never `EnrolmentRefused`. A signed-in change that gets no answer says the same: it may have happened.

## Signing in

ASVZ signs members in on its own pages, through SWITCH edu-ID, with its app's own client. There's no OAuth app a third party can register and no address ASVZ would send a sign-in back to, so Connect's OAuth flow can't carry it. Signed-in calls go through [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) instead: the worker hands it each request (`src/session.ts`), against a description of ASVZ's member app (`src/site.ts`). The session, and the token ASVZ's app keeps, stay with web-sessions, which adds the token to each call: the worker sees neither.

Upgrade web-sessions before starting ASVZ because an older worker refuses contract 4 and the kit does not retry that refusal. One that takes contract 4 and does not know `signed_out_may_pass` or `renew_before_end_minutes` leaves them out, so start ASVZ again after upgrading web-sessions.

- **The description.** The member app at `https://schalter.asvz.ch` can keep using an expired token for about ten minutes after the API starts refusing it. The app does not renew in the background. Without a usable token it sends the tab through its identity provider (`https://idp.asvz.ch`) and login page (`https://id.asvz.ch`). It can take several seconds to write a new token after the tab comes back.
- **Renewal before the end.** A sign-in lasts twelve hours: the login at ASVZ's login page and the app's token end in the same second, so a renewal after the refusal finds no login. The description sets `renew_before_end_minutes` to 120, and web-sessions has the app fetch a new token in the last two hours, while the login lasts. Whether ASVZ then also extends the login decides how long one sign-in can last: if it doesn't, a sign-in ends at most twelve hours after that last renewal.
- **Renewal.** On a refusal, web-sessions checks whether the app already replaced the token. If the refused token is still there, web-sessions clears it in the private tab, revisits home and waits for a replacement before checking again. It confirms sign-out only when the login choice stays visible for a second on each of two visits. The checks and the app snapshot share 30 seconds, excluding waits for the account's turn. An inconclusive check leaves the session unchanged.
- **Tries after a sign-out.** ASVZ can say for a while that a member is signed out when the saved session still works. So the description sets `signed_out_may_pass`: web-sessions opens the saved session again, four times over a day by default, and only looks. A yes connects the account again. Until then the account needs its person, who can sign in again at any time.
- **Login cookies.** Of the login hosts, web-sessions opens only the login API’s `https://api.id.asvz.ch/api/sso/status` and then the provider’s `/robots.txt` to collect cookies. A check ends at the first that doesn't load, so the one a renewal needs comes first. The provider's root redirects to its admin console. Its cookie page sees cookies scoped to `/`. The API page sees cookies scoped to `/`, `/api` or `/api/sso`, where the login page checks for a login it already holds. It also answers whether the browser holds one (`hasSession`). When it says no right after a sign-in, the account works until the app’s token runs out, and Connections says when that is. SWITCH edu-ID isn't listed: a renewal never asks it, and its session opens far more than ASVZ. From the first sign-in started until every account is forgotten, web-sessions refuses to add or remove a host, so a change to the list means forgetting every account and signing in again. The app keeps its access token in the browser's storage and sends it as `Authorization: Bearer …`; the description says where under `apis[].auth`, and web-sessions derives it. The endpoints are exactly the signed-in calls in the table below, and none takes a header from the caller. The pages are `/tn` and a lesson's page, which change nothing by being loaded; the worker itself loads none. An account is signed in when `GET /tn-api/api/MemberPerson` succeeds.
- **The account.** The worker registers an `asvz` service of kind `web_session` with connect (`src/service.ts`), so the person starts in Connections and finishes in iii's Browser app. Each account gets a name of its own from connect: `main`, then `main-2`. With several accounts, pass `account` to `asvz::profile::get` and other member calls. Ambiguous reads stop locally.
- **Signing out.** Removing the account in Connections deletes the session kept here. It doesn't sign the member out at ASVZ.
- **What comes back.** One request per member runs at a time, so that member's other calls wait while a slow renewal runs. The timetable and other members don't. web-sessions' `NeedsPerson` is `SignInRequired`, with its fix for the person. A call web-sessions turned away before sending (ASVZ unknown to it, not allowed, a selected route unavailable) is `SessionRefused`. `TooFast` is web-sessions' own pace or ASVZ's 429, and doesn't say which, so it is `AsvzUnavailable`: the request may have reached ASVZ, and an enrolment is read back. Reads and changes sent through the plain call wait up to 118 seconds. Approved enrolments and withdrawals wait up to 30 seconds for the write. A timeout or a reply that isn't JSON gives `AsvzUnavailable`. After a write times out the outcome is uncertain. The request may still go out after this worker stops waiting for web-sessions.

## What a member can do in ASVZ, and how

Of the 19 things below, 15 go through the calls ASVZ's own site and member app make, 3 need another route (each has a function that refuses with `NotOffered`, naming the route), and 1 is not possible for an agent. The member app's staff pages (facility settings, scanners, tournaments) are not a member's and are left out.

| In ASVZ's site and member app | Through the site's own calls | Through another route | Not possible |
| --- | --- | --- | --- |
| Search the timetable by sport, facility, instructor, weekday, words, free places | `asvz::lessons::search` |  |  |
| See the sports, facilities and instructors to search by | `asvz::filters::list` |  |  |
| See a lesson: times, places, instructors, free places, enrolment window, withdraw deadline | `asvz::lessons::get` |  |  |
| Find the same class in coming weeks | `asvz::lessons::next` |  |  |
| See one's enrolments, coming or past, or one lesson's | `asvz::enrolments::list`, `::get` |  |  |
| Enrol in a lesson | `asvz::enrolments::create` |  |  |
| Withdraw from a lesson | `asvz::enrolments::delete` |  |  |
| Watch a lesson's live stream | `asvz::lessons::livestream` |  |  |
| See one's memberships | `asvz::memberships::list` |  |  |
| Ask for the confirmation health insurers take | `asvz::memberships::insurance-confirmation` |  |  |
| See one's course registrations | `asvz::registrations::list` |  |  |
| See one's course waitlist | `asvz::registrations::waitlist` |  |  |
| Leave a course waitlist | `asvz::registrations::leave-waitlist` |  |  |
| See one's profile | `asvz::profile::get` |  |  |
| Change one's profile | `asvz::profile::update` |  |  |
| Change the profile picture |  | `asvz::profile::picture`: a form upload of an image, through the signed-in pages |  |
| Register for a paid course |  | `asvz::registrations::create`: the payment page, through the signed-in pages, with the payment held for the person |  |
| Renew, extend or apply for a membership |  | `asvz::memberships::renew`: the same payment page |  |
| Show the membership card at the entrance |  |  | `asvz::card::show`: it is shown in ASVZ's phone app at the door |

## Events

### One lesson for one chat

For “tell me when a place frees up in this lesson”, use a watch. It reads the public timetable without an account. It never books a place.

1. Choose a unique `watch_id` and observe `asvz::lessons::on-event` filtered on `input.watch_id`. Wait until the observer is active.
2. Call `asvz::lessons::watch` with that `watch_id`, `thing: { lesson_id: 800001 }` and a future `expires_at` with its UTC offset, at most 30 days ahead. Read the initial `snapshot` for places already free. An unknown lesson fails with `WatchUnreadable`.
3. Handle each item in `items` once by its own `event_id`. A `place_freed` means the last known count showed a full lesson and a later look found a free place with enrolment open. Missing counts stay `null` in `free`. Only a change from `not_yet` to `open` raises `enrolment_opened`. A change in time, facility or room raises `moved`. The lesson ends the watch when it is `cancelled`, `over` or `gone` (ASVZ no longer has it).
4. Unless `final_event` is true, observe again before the turn ends. Call `asvz::lessons::watch-status` with the same `watch_id` for the last snapshot, any `untold` items and why the watch ended. This reads stored state. Stop early with `asvz::lessons::unwatch`.

News waits while nobody observes. A place that frees up and goes between two looks is missed. News found just before the chat left can arrive as it was found, even if the place has since gone. **Always read `asvz::lessons::get` before telling someone a place is free.**

After an hour without an observer the watch stops. Its record goes a week after it ends. Calling `watch` again with the same id counts the returned `untold` items as heard and restarts a stopped watch if the lesson is still on.

### A whole class or advance notice

Use `asvz::follows::add` with `whole_class=true` for a recurring class. For notice just before enrolment opens, follow the lesson or class and observe `asvz::on-enrolment-opening`. The watch reports an opening only at a look after it opens. These follow events go to whoever is listening at the time.

| Function | Does |
| --- | --- |
| `asvz::follows::add`, `::list`, `::remove` | Follow a lesson, or every coming lesson of its class |
| `asvz::follows::check` | Look at followed lessons; it runs every minute, at second 30, and `{}` runs it now |
| `asvz::on-enrolment-opening` | Event: a followed lesson's enrolment opens within `leadSeconds`, or opened under a minute ago |
| `asvz::on-place-freed` | Event: a full followed lesson has a free place while enrolment is open |
| `asvz::on-lesson-cancelled` | Event: ASVZ cancelled a followed lesson |
| `asvz::on-lesson-moved` | Event: a followed lesson's time, facility or room changed |

A follow event whose raise failed is raised again at every run, each minute, while it still holds as ASVZ was last read (an opening until a minute after enrolment opened). A raise that failed by timing out may have arrived all the same, so an event can come more than once: compare the lesson's id and what happened to it.

The site's own calls behind each function, all under `https://schalter.asvz.ch/tn-api/api` unless they say otherwise: the timetable search is `GET https://www.asvz.ch/asvz_api/event_search`; a lesson is `GET Lessons/{id}`; enrolling and withdrawing are `POST` and `DELETE Lessons/{id}/Enrollment` with `{}`; one's own are `GET Enrollments`, `Lessons/{id}/MyEnrollment`, `memberships/my`, `Registrations`, `Registrations/Status/WaitList`, `MemberPerson` and `Lessons/{id}/livestream`; leaving a waitlist is `PUT Registrations/{id}/Deleted`; a profile change is `PUT MemberPerson` with the whole profile; the insurer confirmation is `POST Memberships/{id}/HealthInsuranceSummary/Request` with `{includeDetails}`.

## Writes, and who decides

Each write starts with a signed-in read so web-sessions can renew before the change is sent. Enrolment reads the member's place, leaving a waitlist reads the list, and profile changes, withdrawals and insurance confirmations read the profile. If the read fails the worker stops before sending the change. A write that has been sent is never retried automatically.

**Enrolling and withdrawing run only on the person's approval of exactly that call, once.** An enrolment takes a place others compete for; a withdrawal gives one up, cannot be taken back, and late it can count against the member. So both are marked `onBehalf: "sends"` ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)): put `asvz::enrolments::create` and `asvz::enrolments::delete` in the deployment's approval-gate `always_ask`. Each takes, beside the lesson's id, the lesson's title, start and place as `asvz::lessons::get` gives them (a withdrawal its `cancel_until` too), and its approval line reads them back: `Enrol in the ASVZ lesson "Strength Basics", "Tue 15 Dec 2026, 08:00", at "Sport Centre East". Not attending counts toward a suspension. ASVZ forbids booking by bots and can suspend for it. As account "personal" (800001)`, and for a withdrawal until when ASVZ takes or took one, or that ASVZ does not say and it may count. The handler asks for the approval before anything else. It then reads the approved account, which may take a renewal, and the lesson again right before sending: if any of those facts moved, it fails with `LessonChanged` and sends nothing. Otherwise it sends one request, built by web-sessions' `approvedJson` from the approval: the lesson in its path is bound to the lesson the person approved, the body is the page's own `{}`, and web-sessions sends that request once. A second call with the same approval is refused, and so is any call without one (`NeedsPersonApproval`), with nothing sent.

**So do changing the profile and leaving a waitlist.** A profile change says for each field what it holds now and what it is to hold, and the line shows both; a field that holds something else by then is not changed (`ProfileChanged`). ASVZ writes to the address in the profile, and tells nobody who left a waiting list when a place is free, while this worker cannot put them on it again, so both are marked `onBehalf: "sends"` too: put `asvz::profile::update` and `asvz::registrations::leave-waitlist` in `always_ask`. web-sessions sends an approved request only when a text the person read is in it, so a call that only sets a yes or no, a number or an empty field also gives `kept`: a text field that stays, such as the email. The line then says whose profile it is, and nothing changes when the field holds something else. Asking for the insurer confirmation needs no approval: it costs nothing and ASVZ sends it to the member alone. ASVZ refuses when too many were requested already, and does not say how many it allows.

What would spend money (a paid course, a membership renewal, a lesson that is really a course) refuses and sends nothing, whatever any rule or mode allows: the worker has no way to pay.

The worker makes one attempt per enrolment call, at the same pace as other requests.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AsvzUnavailable` | No usable answer from ASVZ: it or web-sessions could not be reached or did not answer in time, or a write's answer was a redirect or a gateway's 5xx, 408 or 429. For a write it says the write may have happened, and where to look | Look there before trying again (`asvz::enrolments::get` for an enrolment); try later |
| `SignInRequired` | The member's session is missing or lapsed | The member signs in again through Connect, as its `reason` says |
| `NeedsPersonApproval` | Enrolling, withdrawing, changing the profile or leaving a waitlist without the person's approval of exactly this call, or with one already used; nothing was sent | Ask the person in a way they can approve: the call goes in approval-gate's `always_ask` |
| `LessonChanged` | The lesson's title, start, place (or withdrawal deadline) moved since the person approved it; nothing was sent | Read it again with `asvz::lessons::get` and ask again |
| `SessionRefused` | Web-sessions refused the guest or member request before sending it (ASVZ not registered with it, not allowed, the selected route unavailable) | Read its `reason`; don't retry in a loop |
| `AsvzRefused` | ASVZ answered with an error | Read its `reason` |
| `UnexpectedAnswer` | ASVZ answered with something this worker can't read; its pages may have changed | Look before sending a change again |
| `NoSuchLesson` | No lesson has that id | Search again |
| `NotOpenYet` | Enrolment has not opened yet; nothing was sent | Call again once it opens, at `opens` |
| `EnrolmentClosed`, `LessonCancelled`, `NotEnrollable` | The lesson takes no enrolment now, or never here (its page shows no enrolment button: open to all, enrolment switched off, a course, or booked elsewhere); nothing was sent | Pick another lesson |
| `EnrolmentRefused` | ASVZ refused the attempt, such as for a full lesson | Follow the lesson: `asvz::on-place-freed` says when a place comes free |
| `EnrolmentUnknown` | The attempt's answer was lost (none, a redirect, 5xx, 408, 429) and the place is not shown as held, or ASVZ took the attempt but then showed no enrolment: the member may or may not be enrolled, now or shortly | Check `asvz::enrolments::get` before trying again |
| `NotOnWaitlist` | No entry of the member's course waitlist has that id, title and start; nothing was sent | Take them from `asvz::registrations::waitlist` |
| `ProfileChanged` | A field holds something else than the call said; nothing was changed | Read it again with `asvz::profile::get` and ask again |
| `UnknownProfileField` | A profile change named a field the profile does not have, nested ones by their dotted path; nothing was changed | Use the names `asvz::profile::get` gives |
| `ConfirmationRefused` | ASVZ would not issue the insurer confirmation, with its reason (the membership, too few lessons, too many requests) | Read its `reason` |
| `WithdrawalRefused` | ASVZ refused, such as after the withdraw deadline. A redirect or a gateway's 5xx, 408 or 429 is `AsvzUnavailable` instead: the withdrawal may have happened | — |

## Permissions

The watch and unwatch calls change only the worker’s own record and use the gate’s default. The worker runs `asvz::lessons::watch-look` internally. Reads, follows, the job and the insurer confirmation are open to agents. The other writes above, and the functions that refuse because they would write or spend money through another route (`asvz::profile::picture`, `asvz::registrations::create`, `asvz::memberships::renew`), are left off that list in `iii-permissions.yaml`, which records the posture the worker is written for: the approval policy decides whether a person confirms them. Agents may not call the events or the settings hook.
