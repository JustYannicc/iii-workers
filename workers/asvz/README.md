# asvz

[ASVZ](https://www.asvz.ch), the university sports association, as functions on the engine. It covers the timetable anyone can read, and a member's enrolments, memberships and course registrations. It enrols and withdraws when it is asked to, one attempt at a time, and raises events when a followed lesson's enrolment is about to open, a place comes free, or the lesson is cancelled or moved. These are building blocks for automations; the worker never enrols, withdraws or retries by itself.

It makes only the requests ASVZ's own pages make: the search behind the timetable page on www.asvz.ch, and the calls ASVZ's member app at schalter.asvz.ch makes for a lesson, an enrolment button, or a member's lists. Every request leaves through an exit-node route of iii's `tailscale` worker: a userspace `tailscaled` whose exit node is fixed, so traffic leaves there or not at all. No request goes out unless, when its turn comes, the route says it is up and has proved within the last minute (`tailscale::egress::verify`: a check page fetched through it) that its traffic leaves at its exit node. No request may go direct, public timetable reads included. Without the route, or with it down, nothing is sent, and redirects are never followed. The public requests go out through the worker's own HTTP client because stock `web::fetch` cannot send through an egress route. The stock function that replaces the client is `web::fetch` with a route (`via: { route }`, the change in [the upstream ledger](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#web-fetch-through-an-egress-route)). The worker never sends more than one request a second, whoever calls it.

**ASVZ's terms restrict automated booking.** Its house rules also count every enrolment that is not attended: a member who enrols and does not come gets a reminder, then a warning, then an eight-day suspension from all of ASVZ's sport. These functions act in the member's name, and whoever runs them is responsible for how they are used.

## Install

```sh
iii call compose::add worker=asvz
iii call compose::add worker=web-sessions
iii call compose::add worker=connect
```

It needs iii's `tailscale` worker with egress routes (`tailscale::egress::status` and `::verify`), and a route whose exit node is fixed, named in the worker's environment (`ASVZ_EGRESS_ROUTE`, below). Egress routes are not in the stock `tailscale` worker: they are a change offered upstream, recorded in [the upstream ledger](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#tailscale-egress-routes-through-an-exit-node). With the stock worker every function that reaches ASVZ fails with `ExitNodeDown`, and nothing is sent. Signed-in functions go through [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions), and the member's account is kept by [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). ASVZ is registered with web-sessions requiring the exit-node route for every account, so its sign-in, web-sessions' own checks and every call are refused before anything is sent unless the account leaves by that route. web-sessions has no egress route yet, so today every ASVZ account is refused there and nothing signed in is sent (see [Signing in](#signing-in)).

## Quickstart

With `ASVZ_EGRESS_ROUTE=home` in the worker's environment:

```sh
iii call asvz::lessons::search text=yoga free_only=true limit=3
# { "lessons": [ { "id": 800001, "title": "…", "starts": "2026-12-15T08:00:00+01:00",
#   "places": { "free": 48, "max": 60, "taken": 12 }, "enrolment": { "opens": "…", "closes": "…" }, … } ],
#   "total": 212, "next_offset": 3 }

iii call asvz::lessons::get lesson_id=800001
iii call asvz::follows::add lesson_id=800001 whole_class=true
```

## Configuration

Where ASVZ traffic leaves is not a setting. It is the machine operator's choice, made in the worker's environment, which no caller of `configuration::set` can change:

| Variable | What it does |
| --- | --- |
| `ASVZ_EGRESS_ROUTE` | The `tailscale` worker's egress route every request to ASVZ goes through, such as `home`, signed-in ones included. Changing it changes where ASVZ sees the member. Its `tailscale::egress::status` gives the proxy (SOCKS5, host names resolved at the exit), and `tailscale::egress::verify` proves where traffic leaves, before any request whose last proof is over a minute old. Unset or empty, every call fails with `ExitNodeRequired`. When the route is down, can't say, or can't prove it, a call fails with `ExitNodeDown`. When its proxy can't be reached, a call fails with `AsvzUnavailable`. Nothing ever goes out directly |

The rest is entry `asvz` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `leadSeconds` | `120` | How long before enrolment opens `asvz::on-enrolment-opening` is raised for a followed lesson (60 to 86 400). Followed lessons are looked at once a minute, so it comes up to a minute later than this |
| `checkEveryMinutes` | `10` | How often each followed lesson is looked at again |
| `lookAheadDays` | `14` | How far ahead a followed class's lessons are looked for |

The pace is code, not a setting: one request to ASVZ at a time, at least a second apart, counted from both the start and the end of the last, whoever calls. Enrolling is one attempt, made when `asvz::enrolments::create` is called: before enrolment opens it answers `NotOpenYet` with when it opens, and it never waits or tries again by itself. An answer of 5xx, 408 or 429, or none at all, may have been taken, or may still be, so the place is read back: held, the call returns it; otherwise it says `EnrolmentUnknown`, never `EnrolmentRefused`. A signed-in change that gets no answer says the same: it may have happened.

## Signing in

ASVZ signs members in on its own pages, through SWITCH edu-ID, with its app's own client. There's no OAuth app a third party can register and no address ASVZ would send a sign-in back to, so Connect's OAuth flow can't carry it. Signed-in calls go through [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions) instead: the worker hands it each request (`src/session.ts`), against a description of ASVZ's member app (`src/site.ts`). The session, and the token ASVZ's app keeps, stay with web-sessions, which adds the token to each call: the worker sees neither.

- **The description.** The member app is at `https://schalter.asvz.ch`, with ASVZ's identity provider (`https://idp.asvz.ch`) and SWITCH edu-ID (`https://login.eduid.ch`) as its other origins, since the app renews its token silently against their cookies. The app keeps its access token in the browser's storage and sends it as `Authorization: Bearer …`; the description says where under `apis[].auth`, and web-sessions derives it. The endpoints are exactly the signed-in calls in the table below, and none takes a header from the caller. The pages are `/tn` and a lesson's page, which change nothing by being loaded; the worker itself loads none. An account is signed in when `GET /tn-api/api/MemberPerson` succeeds.
- **The exit node.** The worker registers the description at start with `require_egress` set to `ASVZ_EGRESS_ROUTE` (web-sessions' contract 2). web-sessions then refuses every tab, request and file for an ASVZ account, sign-in and its hourly check included, unless the account is set to exactly `{ "runs_on": "engine", "egress": "<route>" }` in its `routes`; an account with no entry is refused, never run from the engine's own network. Each read requires the route again. With no route named, the site is not registered at all, and a signed-in call fails with `SessionRefused` saying so. The route is checked first as for every request (`ExitNodeRequired`, `ExitNodeDown`).
- **The account.** Connect lists ASVZ as unavailable. With no exit node configured the worker cannot register the site. Even with a matching route, `web-sessions` refuses sign-in because iii's browser cannot use a separate proxy for that tab. Setting `ASVZ_EGRESS_ROUTE` alone does not enable sign-in.
- **What comes back.** The worker reports `NeedsPerson` as `SignInRequired` and explains why the browser cannot use the required exit node. A call web-sessions turned away before sending (ASVZ unknown to it, not allowed, the route not the account's) is `SessionRefused`. `TooFast` is web-sessions' own pace or ASVZ's 429, and doesn't say which, so it is `AsvzUnavailable`: the request may have reached ASVZ, and an enrolment is read back. An answer that wasn't JSON, or none in time, is `AsvzUnavailable` too, and for a change it says the change may have happened: web-sessions waits for the account's turn before it sends, so a write can still go out after the worker stopped waiting.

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

Beyond the site, the worker follows lessons and raises events for an automation to start from:

| Function | Does |
| --- | --- |
| `asvz::follows::add`, `::list`, `::remove` | Follow a lesson, or every coming lesson of its class |
| `asvz::follows::check` | Look at followed lessons; it runs every minute, at second 30, and `{}` runs it now |
| `asvz::on-enrolment-opening` | Event: a followed lesson's enrolment opens within `leadSeconds`, or opened under a minute ago |
| `asvz::on-place-freed` | Event: a full followed lesson has a free place while enrolment is open |
| `asvz::on-lesson-cancelled` | Event: ASVZ cancelled a followed lesson |
| `asvz::on-lesson-moved` | Event: a followed lesson's time, facility or room changed |

The site's own calls behind each function, all under `https://schalter.asvz.ch/tn-api/api` unless they say otherwise: the timetable search is `GET https://www.asvz.ch/asvz_api/event_search`; a lesson is `GET Lessons/{id}`; enrolling and withdrawing are `POST` and `DELETE Lessons/{id}/Enrollment` with `{}`; one's own are `GET Enrollments`, `Lessons/{id}/MyEnrollment`, `memberships/my`, `Registrations`, `Registrations/Status/WaitList`, `MemberPerson` and `Lessons/{id}/livestream`; leaving a waitlist is `PUT Registrations/{id}/Deleted`; a profile change is `PUT MemberPerson` with the whole profile; the insurer confirmation is `POST Memberships/{id}/HealthInsuranceSummary/Request` with `{includeDetails}`.

## Writes, and who decides

**Enrolling and withdrawing run only on the person's approval of exactly that call, once.** An enrolment takes a place others compete for; a withdrawal gives one up, cannot be taken back, and late it can count against the member. So both are marked `onBehalf: "sends"` ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)): put `asvz::enrolments::create` and `asvz::enrolments::delete` in the deployment's approval-gate `always_ask`. Each takes, beside the lesson's id, the lesson's title, start and place as `asvz::lessons::get` gives them (a withdrawal its `cancel_until` too), and its approval line reads them back: "Enrol ASVZ account personal in Strength Basics, Tue 15 Dec 2026, 08:00, Sport Centre East (lesson 800001); not attending counts toward a suspension", and for a withdrawal whether it falls inside ASVZ's withdrawal window, or that ASVZ does not say and it may count. The handler asks for the approval before anything else, then reads the lesson again: if any of those facts moved, it fails with `LessonChanged` and sends nothing. Otherwise it sends one request, built by web-sessions' `approvedJson` from the approval: the lesson in its path is bound to the lesson the person approved, the body is the page's own `{}`, and web-sessions sends that request once. A second call with the same approval is refused, and so is any call without one (`NeedsPersonApproval`), with nothing sent.

Changing the profile, leaving a waitlist and asking for the insurer confirmation change something at ASVZ in the member's name, spend nothing (lessons carry no price) and send nothing to another person. Each is marked as a write for iii's rules, with the account it acts for, and names a describe function (`<id>::describe`) that gives the approval card one line: the deployment's rules decide whether a call is held for a person. `iii-permissions.yaml` records the posture the worker is written for, which leaves them to approval.

What would spend money (a paid course, a membership renewal, a lesson that is really a course) refuses and sends nothing, whatever any rule or mode allows: the worker has no way to pay.

What the worker guarantees whatever the policy says is the pace, one attempt per enrolment call, and the exit node above.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `ExitNodeRequired` | No `ASVZ_EGRESS_ROUTE` is set; nothing was sent | Whoever runs the machine sets it in the worker's environment |
| `ExitNodeDown` | The exit-node route is down, couldn't say, or couldn't prove its traffic leaves at its exit node; nothing was sent | Check `tailscale::egress::status`; try later |
| `AsvzUnavailable` | No usable answer from ASVZ: it, the exit node or web-sessions could not be reached or did not answer in time, or a write's answer was a gateway's 5xx, 408 or 429. For a write it says the write may have happened | Check before trying again (`asvz::enrolments::get` for an enrolment); try later |
| `SignInRequired` | The member's session is missing or lapsed | Sign-in needs browser support for the required exit node. See [Signing in](#signing-in) |
| `NeedsPersonApproval` | Enrolling or withdrawing without the person's approval of exactly this call, or with one already used; nothing was sent | Ask the person in a way they can approve: the call goes in approval-gate's `always_ask` |
| `LessonChanged` | The lesson's title, start, place (or withdrawal deadline) moved since the person approved it; nothing was sent | Read it again with `asvz::lessons::get` and ask again |
| `SessionRefused` | Nothing signed in was sent: web-sessions turned the call away (ASVZ not registered with it, not allowed, the account not set to leave by the exit-node route) | Read its `reason`; don't retry in a loop |
| `AsvzRefused` | ASVZ answered with an error | Read its `reason` |
| `UnexpectedAnswer` | ASVZ answered with something this worker can't read; its pages may have changed | Look before sending a change again |
| `NoSuchLesson` | No lesson has that id | Search again |
| `NotOpenYet` | Enrolment has not opened yet; nothing was sent | Call again once it opens, at `opens` |
| `EnrolmentClosed`, `LessonCancelled`, `NotEnrollable` | The lesson takes no enrolment now, or never here (its page shows no enrolment button: open to all, enrolment switched off, a course, or booked elsewhere); nothing was sent | Pick another lesson |
| `EnrolmentRefused` | ASVZ refused the attempt, such as for a full lesson | Follow the lesson: `asvz::on-place-freed` says when a place comes free |
| `EnrolmentUnknown` | The attempt's answer was lost (none, 5xx, 408, 429) and the place is not shown as held, or ASVZ took the attempt but then showed no enrolment: the member may or may not be enrolled, now or shortly | Check `asvz::enrolments::get` before trying again |
| `NotOnWaitlist` | The id is not an entry of the member's course waitlist; nothing was sent | Take an id from `asvz::registrations::waitlist` |
| `UnknownProfileField` | A profile change named a field the profile does not have, nested ones by their dotted path; nothing was changed | Use the names `asvz::profile::get` gives |
| `ConfirmationRefused` | ASVZ would not issue the insurer confirmation, with its reason (the membership, too few lessons, too many requests) | Read its `reason` |
| `WithdrawalRefused` | ASVZ refused, such as after the withdraw deadline. A gateway's 5xx, 408 or 429 is `AsvzUnavailable` instead: the withdrawal may have happened | — |

## Permissions

Reads, follows and the job are open to agents. The writes above, and the functions that refuse because they would write or spend money through another route (`asvz::profile::picture`, `asvz::registrations::create`, `asvz::memberships::renew`), are left off that list in `iii-permissions.yaml`, which records the posture the worker is written for: the approval policy decides whether a person confirms them. Agents may not call the events or the settings hook.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts`, `src/contracts/`, `src/shapes.ts`, `src/failures.ts` | The functions' contracts by area, the shapes callers get, the failures |
| `src/egress.ts` | The exit-node route: its proxy when each request's turn comes, and its proof at most a minute old |
| `src/http.ts`, `src/pace.ts` | The two doors to ASVZ (public, through the route's proxy; signed in, through the session), and the pace every request waits for |
| `src/site.ts`, `src/session.ts`, `src/service.ts` | ASVZ's member app described for web-sessions with its route, the signed-in door through web-sessions, and the `web_session` service registered with connect |
| `src/contracts/describe.ts`, `src/describe.ts` | The one line the approval card shows for each write |
| `src/raw.ts` | ASVZ's own answers, and how each becomes this worker's shape |
| `src/timetable.ts`, `src/member.ts`, `src/account.ts`, `src/follows.ts`, `src/refused.ts` | The handlers |
| `src/watch.ts` | The job that looks at followed lessons and raises the events |
| `tests/` | The functions against a stand-in for ASVZ written from its pages' requests, stand-ins for web-sessions and the route, and SOCKS5 and HTTP proxies on loopback |
| `live/` | The proof on a scratch engine (`pnpm engine`): the worker with its public origins moved to a closed loopback port, against stand-ins for the route, approval-gate with receipts and web-sessions; how to run it is at the top of `live/prove.ts` |
