---
name: asvz
description: >-
  ASVZ, the university sports association: search its timetable, read a lesson's free places and enrolment window, list a member's enrolments, and enrol or withdraw, one attempt per call. Use it when someone asks about ASVZ classes or their ASVZ bookings, or wants to hear when a place frees up.
---

# asvz

This worker turns ASVZ into functions. The timetable functions read what anyone can see on asvz.ch. The member functions act as a signed-in member, through web-sessions; pass the name from Connections as `account`. Omit it only when there is one account. Every request goes through web-sessions at no more than one a second, so a search across many weeks takes seconds.

ASVZ's terms forbid booking by bots or scripts and allow a suspension for it, and a member who enrols and doesn't come gets a reminder, then a warning, then an eight-day suspension. Enrol only when the person asked for that lesson; the events tell a person, who decides. The worker never enrols by itself. Enrolling automatically on an event is the operator's own decision, and not what this skill shows.

## When to Use

- Finding a class: `asvz::lessons::search` with `text`, or with ids from `asvz::filters::list`. Then `asvz::lessons::get` for the details, and `asvz::lessons::next` for the same class in coming weeks.
- What the person is booked into: `asvz::enrolments::list`, or `asvz::enrolments::get` for one lesson.
- Booking a lesson: `asvz::enrolments::create` with the lesson's `title`, `starts` and `place` as `asvz::lessons::get` gives them (place: its facilities' names, joined by ", "). The person approves exactly that call; then it makes one attempt, now. Before enrolment opens it fails with `NotOpenYet` and sends nothing; call again at `opens`. Withdrawing (`asvz::enrolments::delete`) takes the same facts and `cancel_until`, and the same approval.
- “Tell me when a place frees up in this lesson” or other changes to one lesson for this chat — use `asvz::lessons::watch`. No account needed.
- For a whole class (`whole_class=true`) or notice just before enrolment opens, observe the relevant follow events below and call `asvz::follows::add`.
- A `SignInRequired` failure: the person signs in to ASVZ again through Connect. Never ask for their password.

## Boundaries

- It never pays: paid courses and membership renewal refuse with `NotOffered`. It can't show the membership card at the door either (`NotPossible`).
- `NeedsPersonApproval` means the person has not approved exactly this enrolment or withdrawal, or the approval is used: ask them in a way they can approve, never retry on your own. `LessonChanged` means the lesson moved since they approved it: read it again and ask again.
- `EnrolmentRefused` means ASVZ said no, usually because the lesson is full. Don't call again in a loop: watch the lesson to be told when a place frees.
- `EnrolmentUnknown` means the outcome can't be told: the answer was lost and the place isn't shown as held, or ASVZ took the attempt but then showed no enrolment. Check `asvz::enrolments::get` before anything else; the member may already hold the place.
- `SessionRefused` means web-sessions turned the guest or member request away before sending it (ASVZ not registered with it, or its selected route unavailable). Follow its `reason`. If a route is down, wait for it to recover. Signing in again won't repair the route.
- The `id` of a search row is the lesson id; times are in ASVZ's own time zone.

## Functions

- `asvz::lessons::search` — the timetable from a day and time on, by sport, facility, instructor, weekday, words or free places
- `asvz::filters::list` — sports, facilities, instructors, levels, kinds and weekdays, with the ids a search takes
- `asvz::lessons::get` — one lesson: when, where, who, free places, enrolment window, withdraw deadline, cancelled, its class
- `asvz::lessons::next` — the same class's coming lessons, week by week
- `asvz::enrolments::list` — the member's enrolments, coming or past, with state and place number
- `asvz::enrolments::get` — whether the member is enrolled in one lesson
- `asvz::enrolments::create` — enrol in a lesson, one attempt, only on the person's approval of exactly that call
- `asvz::enrolments::delete` — withdraw from a lesson before its `cancel_until`, only on the person's approval of exactly that call
- `asvz::memberships::list` — the member's memberships and their validity
- `asvz::registrations::list` — the member's course registrations
- `asvz::registrations::waitlist` — the courses the member waits on, with places free now
- `asvz::registrations::leave-waitlist` — leave a course's waitlist, which this worker cannot join again, by the id, title and start `asvz::registrations::waitlist` gives (any other is `NotOnWaitlist`), only on the person's approval of exactly that call
- `asvz::profile::get` — the member's profile as ASVZ keeps it
- `asvz::profile::update` — change fields of the profile, each with what it holds now and after, and `kept` (a text field that stays, such as email) when none of them gets a text; unknown fields are refused, and so is a field that holds something else now (`ProfileChanged`); only on the person's approval of exactly that call
- `asvz::profile::picture` — the profile picture; refuses with `NotOffered`, naming the route it needs
- `asvz::lessons::livestream` — whether a lesson's live stream is live, with what ASVZ answered
- `asvz::memberships::insurance-confirmation` — ask for the confirmation health insurers take, which ASVZ sends to the member; ASVZ allows only so many, so ask only when the person wants one
- `asvz::registrations::create` — register for a paid course; refuses with `NotOffered`, naming the route it needs
- `asvz::memberships::renew` — renew, extend or apply for a membership; refuses with `NotOffered`, naming the route it needs
- `asvz::card::show` — show the card at the entrance; always `NotPossible`
- `asvz::lessons::watch` — watch one lesson for this chat until it is cancelled, over or gone
- `asvz::lessons::watch-status` — read the last snapshot, untold news and why the watch ended
- `asvz::lessons::unwatch` — stop the watch without a final event
- `asvz::lessons::on-event` — changes to the watched lesson or the end of its watch
- `asvz::follows::add` — follow a lesson, or with `whole_class` every coming lesson of its class
- `asvz::follows::list` — what is followed
- `asvz::follows::remove` — stop following, and get back what was followed
- `asvz::follows::check` — look at followed lessons now; it also runs every minute
- `asvz::on-enrolment-opening` — event: a followed lesson's enrolment opens soon
- `asvz::on-place-freed` — event: a full followed lesson has a free place
- `asvz::on-lesson-cancelled` — event: a followed lesson was cancelled
- `asvz::on-lesson-moved` — event: a followed lesson's time, facility or room changed

## Observing events

For one lesson in this chat, use a watch. News waits while nobody observes. After an hour without an observer the watch stops, and its record goes a week later. A place that frees up and goes between looks is missed.

1. Choose a unique `watch_id`. Observe `asvz::lessons::on-event` filtered on `input.watch_id` for that id. Wait for the observer to be active.
2. Call `asvz::lessons::watch` with that id, `thing` containing the `lesson_id`, and a future `expires_at` with offset (up to 30 days). Check the initial snapshot for places already free. Remove the observer if starting fails or the lesson is already done.
3. Handle each entry in `items` once by its `event_id`. News found just before the chat left can arrive as it was found. A place may already be gone. **Always read `asvz::lessons::get` before telling the person a place is free.** The watch reports `place_freed`, `enrolment_opened`, `moved`, `cancelled`, `over` and `gone` (ASVZ no longer has the lesson).
4. Unless `final_event` is true, observe again before ending your turn and call `asvz::lessons::watch-status`. Check `untold` if it ended. After `no_observer` restart with the same id. Calling `watch` again with that id counts the returned `untold` items as heard. Skip items already handled.

Follow events reach current observers only. Each carries the followed `lesson` (as `asvz::lessons::get` returns it) and `whole_class`.

- `asvz::on-enrolment-opening`: enrolment opens within `leadSeconds`, or opened less than a minute ago; `opens` says when. Tell the person the window opens; `asvz::enrolments::create` runs when they ask. A lesson whose enrolment opened earlier raises none.
- `asvz::on-place-freed`: a full lesson has `free` places while enrolment is open.
- `asvz::on-lesson-cancelled`: ASVZ cancelled it, with ASVZ's `reason`.
- `asvz::on-lesson-moved`: time, facility or room changed; `before` says what it was.

```ts
worker.registerFunction("myapp::place-freed", async ({ input }) => {
  const { title, starts, places, url } = input.lesson;
  await notify(`${places.free} place(s) free in ${title} at ${starts}: ${url}`);
  return null;
});
worker.observe({ function_id: "asvz::on-place-freed" }, "myapp::place-freed");
```
