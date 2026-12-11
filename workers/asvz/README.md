# asvz

[ASVZ](https://www.asvz.ch), the university sports association, as functions on the engine. It covers the timetable anyone can read, and a member's enrolments, memberships and course registrations. It enrols and withdraws when it is asked to, one attempt at a time, and raises events when a followed lesson's enrolment is about to open, a place comes free, or the lesson is cancelled or moved. These are building blocks for automations; the worker never enrols, withdraws or retries by itself.

It makes only the requests ASVZ's own pages make: the search behind the timetable page on www.asvz.ch, and the calls ASVZ's member app at schalter.asvz.ch makes for a lesson, an enrolment button, or a member's lists. Every request leaves through an exit-node route of iii's `tailscale` worker: a userspace `tailscaled` whose exit node is fixed, so traffic leaves there or not at all. No request goes out unless, when its turn comes, the route says it is up and has proved within the last minute (`tailscale::egress::verify`: a check page fetched through it) that its traffic leaves at its exit node. No request may go direct, public timetable reads included. Without the route, or with it down, nothing is sent, and redirects are never followed. The public requests go out through the worker's own HTTP client only because stock `web::fetch` cannot send through an egress route yet. Once `web::fetch` takes one (`via: { route }`, the change in [the upstream ledger](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#web-fetch-through-an-egress-route)), the public requests go through `web::fetch` and the client goes. The worker never sends more than one request a second, whoever calls it.

**ASVZ's terms restrict automated booking.** Its house rules also count every enrolment that is not attended: a member who enrols and does not come gets a reminder, then a warning, then an eight-day suspension from all of ASVZ's sport. These functions act in the member's name, and whoever runs them is responsible for how they are used.

## Install

```sh
iii call compose::add worker=asvz
```

It needs iii's `tailscale` worker with egress routes (`tailscale::egress::status` and `::verify`), and a route whose exit node is fixed (see `egressRoute` below). Egress routes are not in the stock `tailscale` worker yet: they are a change offered upstream, recorded in [the upstream ledger](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#tailscale-egress-routes-through-an-exit-node). With the stock worker every function that reaches ASVZ fails with `ExitNodeDown`, and nothing is sent. Signed-in functions need the member's ASVZ session, which comes from Connect's signed-in web sessions (see [Signing in](#signing-in)).

## Quickstart

```sh
iii call configuration::set '{"id":"asvz","value":{"egressRoute":"home"}}'

iii call asvz::lessons::search text=yoga free_only=true limit=3
# { "lessons": [ { "id": 800001, "title": "…", "starts": "2026-12-15T08:00:00+01:00",
#   "places": { "free": 48, "max": 60, "taken": 12 }, "enrolment": { "opens": "…", "closes": "…" }, … } ],
#   "total": 212, "next_offset": 3 }

iii call asvz::lessons::get lesson_id=800001
iii call asvz::follows::add lesson_id=800001 whole_class=true
```

## Configuration

Entry `asvz` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `egressRoute` | empty | The `tailscale` worker's egress route every request to ASVZ goes through, such as `home`: its `tailscale::egress::status` gives the proxy (SOCKS5, host names resolved at the exit), and `tailscale::egress::verify` proves where traffic leaves, before any request whose last proof is over a minute old. When it's empty, every call fails with `ExitNodeRequired`. When the route is down, can't say, or can't prove it, a call fails with `ExitNodeDown`. When its proxy can't be reached, a call fails with `AsvzUnavailable`. Nothing ever goes out directly |
| `leadSeconds` | `120` | How long before enrolment opens `asvz::on-enrolment-opening` is raised for a followed lesson (60 to 86 400). Followed lessons are looked at once a minute, so it comes up to a minute later than this |
| `checkEveryMinutes` | `10` | How often each followed lesson is looked at again |
| `lookAheadDays` | `14` | How far ahead a followed class's lessons are looked for |

The pace is code, not a setting: one request to ASVZ at a time, at least a second apart, counted from both the start and the end of the last, whoever calls. Enrolling is one attempt, made when `asvz::enrolments::create` is called: before enrolment opens it answers `NotOpenYet` with when it opens, and it never waits or tries again by itself. An answer of 5xx, 408 or 429, or none at all, may have been taken, or may still be, so the place is read back: held, the call returns it; otherwise it says `EnrolmentUnknown`, never `EnrolmentRefused`. A signed-in change that gets no answer says the same: it may have happened.

## Signing in

ASVZ signs members in on its own pages, through SWITCH edu-ID, with its app's own client. There's no OAuth app a third party can register and no address ASVZ would send a sign-in back to, so Connect's OAuth flow can't carry it. The signed-in functions are to hand each request to Connect's signed-in web sessions instead: the session and the token ASVZ's app holds stay there, and the worker sees neither. Until then they go through an interface of the worker's own (`Session` in `src/http.ts`), which says what the worker needs from the session: the exit-node route's proxy, and a deadline after which nothing is sent. It refuses with `SignInRequired` and sends nothing signed in; `asvz::enrolments::create` still reads the public lesson first. A signed-in call also needs the exit-node route, and is refused with `ExitNodeRequired` or `ExitNodeDown` without it, before it reaches the session; the session is handed the route's proxy.

What web-sessions needs to know about ASVZ's member app (read from its bundle):

- Sign-in happens at `https://idp.asvz.ch`, which hands off to SWITCH edu-ID. edu-ID asks for the email, then the password, then any second factor. Keep the IdP's cookies with the session: renewal runs on them, because the app asks for no refresh token.
- The app keeps its access token in `localStorage` under the key `access_token`, as a plain string, not JSON. Beside it, `expires_at` holds the expiry in milliseconds. The app sends the token as `Authorization: Bearer …` to `https://schalter.asvz.ch/tn-api/api/…`.
- A page is signed in when `GET /tn-api/api/MemberPerson` succeeds.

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

Enrolling, withdrawing, changing the profile, leaving a waitlist and asking for the insurer confirmation change something at ASVZ in the member's name. Each is marked as a write for iii's rules, with the account it acts for, so the approval policy decides whether a person confirms it; `iii-permissions.yaml` records the posture the worker is written for, which leaves them to approval. None of them costs money: lessons carry no price. An enrolment still has a cost of its own, because ASVZ counts one that is not attended (above).

What would spend money (a paid course, a membership renewal, a lesson that is really a course) refuses and sends nothing, whatever any rule or mode allows: the worker has no way to pay, and paying would need the person's recorded allow for exactly that payment, which iii's approval gate does not record yet.

What the worker guarantees whatever the policy says is the pace, one attempt per enrolment call, and the exit node above.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `ExitNodeRequired` | No `egressRoute` is set; nothing was sent | Whoever runs the engine sets it |
| `ExitNodeDown` | The exit-node route is down, couldn't say, or couldn't prove its traffic leaves at its exit node; nothing was sent | Check `tailscale::egress::status`; try later |
| `AsvzUnavailable` | ASVZ, or the exit node in front of it, could not be reached; or a write's answer was a gateway's 5xx, 408 or 429, so it may have happened | Try later; check the exit node |
| `SignInRequired` | The member's session is missing or lapsed | The member signs in again through Connect |
| `AsvzRefused` | ASVZ answered with an error | Read its `reason` |
| `UnexpectedAnswer` | ASVZ answered with something this worker can't read; its pages may have changed | Look before sending a change again |
| `NoSuchLesson` | No lesson has that id | Search again |
| `NotOpenYet` | Enrolment has not opened yet; nothing was sent | Call again once it opens, at `opens` |
| `EnrolmentClosed`, `LessonCancelled`, `NotEnrollable` | The lesson takes no enrolment now, or never here | Pick another lesson |
| `EnrolmentRefused` | ASVZ refused the attempt, such as for a full lesson | Follow the lesson: `asvz::on-place-freed` says when a place comes free |
| `EnrolmentUnknown` | The attempt's answer was lost (none, 5xx, 408, 429) and the place is not shown as held, or ASVZ took the attempt but then showed no enrolment: the member may or may not be enrolled, now or shortly | Check `asvz::enrolments::get` before trying again |
| `NotOnWaitlist` | The id is not an entry of the member's course waitlist; nothing was sent | Take an id from `asvz::registrations::waitlist` |
| `UnknownProfileField` | A profile change named a field the profile does not have, nested ones by their dotted path; nothing was changed | Use the names `asvz::profile::get` gives |
| `ConfirmationRefused` | ASVZ would not issue the insurer confirmation, with its reason (the membership, too few lessons, too many requests) | Read its `reason` |
| `WithdrawalRefused` | ASVZ refused, such as after the withdraw deadline. A gateway's 5xx, 408 or 429 is `AsvzUnavailable` instead: the withdrawal may have happened | — |

## Permissions

Reads, follows and the job are open to agents. The writes above, and the functions that refuse today but will write or spend money once their route lands (`asvz::profile::picture`, `asvz::registrations::create`, `asvz::memberships::renew`), are left off that list in `iii-permissions.yaml`, which records the posture the worker is written for: the approval policy decides whether a person confirms them. Agents may not call the events or the settings hook.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts`, `src/contracts/`, `src/shapes.ts`, `src/failures.ts` | The functions' contracts by area, the shapes callers get, the failures |
| `src/egress.ts` | The exit-node route: its proxy when each request's turn comes, and its proof at most a minute old |
| `src/http.ts`, `src/pace.ts` | The two doors to ASVZ (public, through the route's proxy; signed in, through the session), and the pace every request waits for |
| `src/raw.ts` | ASVZ's own answers, and how each becomes this worker's shape |
| `src/timetable.ts`, `src/member.ts`, `src/account.ts`, `src/follows.ts`, `src/refused.ts` | The handlers |
| `src/watch.ts` | The job that looks at followed lessons and raises the events |
| `tests/` | The functions against a stand-in for ASVZ written from its pages' requests, and SOCKS5 and HTTP proxies on loopback |
