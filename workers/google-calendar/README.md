# google-calendar

A person's Google Calendar as functions on the engine, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): the agenda and when they are busy across every connected account at once; events read, listed with their recurrence and occurrences, created (repeating, with a Meet link, a colour, attachments), changed, moved, copied, imported from and exported to .ics, answered and deleted, asking the person first where it reaches others; out of office, focus time and working location; calendars with their working hours and labels, the calendar list, sharing, colours and settings. What Google's API does not offer has a function too, which refuses and names the route planned for it.

iii ships no calendar worker yet, so there is no layer for Google Calendar to plug into: this worker is Google Calendar's own, under `google-calendar::`, so it never takes the name of a stock `calendar` worker iii may ship. Its contracts are written the way such a layer would offer them (an agenda, the calendars, busy times, an event read, created and answered), so it can become that layer's Google backend; the proposal is in [docs/upstream.md](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md#layers-for-a-persons-own-data).

Calendar is a service of the Google suite. One Google sign-in serves Calendar, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Google Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Install

```sh
iii call compose::add worker=google-calendar worker=connect
```

## Quickstart

With a Google account connected (see Configuration):

```sh
iii call google-calendar::agenda days=2
# { "events": [ { "account": "work", "calendar_id": "ada@example.com", "id": "…", "summary": "Plants", "status": "confirmed",
#   "when": { "all_day": false, "start": "2026-12-09T10:00:00+01:00", "end": "2026-12-09T10:30:00+01:00", … },
#   "my_response": "accepted", "meet_link": "…", … } ], "missed": [], "missed_calendars": [], "truncated": false }

iii call google-calendar::events::update id=e1 start=2026-12-10T10:00 end=2026-12-10T10:30
# { "id": "e1", "summary": "Plants", "when": { "all_day": false, "start": "2026-12-10T10:00:00+01:00", … },
#   "before": { "start": "2026-12-09T10:00:00+01:00", "end": "2026-12-09T10:30:00+01:00", … }, … }

iii call google-calendar::events::delete id=e1
# { "deleted": "e1" }
```

## Configuration

Changed in iii while the worker runs (`pnpm call configuration::set '{"id":"default-google-calendar","value":{…}}'`).

| Setting | Default | For |
| --- | --- | --- |
| `agendaDays` | 7 | How many days `google-calendar::agenda` and `google-calendar::free-busy` look ahead without `to` or `days` |
| `mostEvents` | 250 | The most events the agenda reads from one calendar; more and it says `truncated` |
| `concurrency` | 4 | How many accounts are asked at once, and how many calendars of one account |
| `pollSeconds` | 60 | Seconds between two questions to Calendar while something observes `google-calendar::on-event-changed` (10 to 3600) |
| `eventAttempts` | 5 | Looks a calendar change may stay due (its call timed out, or it was sent and its record not saved) before it is passed over with `gave_up` on the poll's wide event (1 to 100) |
| `dueLimit` | 1000 | How many calendar changes may wait to be sent before a look is held: the token stays and the poll's wide event says `due_full` until they go out (1 to 100000) |
| `watchAccount` | `""` | The one account whose calendars the event watches; empty for the default account. A change in any other connected account raises nothing |
| `watchCalendars` | `[{ "calendar": "primary", "label": "primary" }]` | The calendars the event watches, each a `calendar` (its id, from `google-calendar::calendars::list`) and a `label` (the person's own name for it, which the event carries instead of the id); each has its own record and lock, and a change takes effect at the next look. Give each its own label: of two with the same one, only the first is watched. A new label starts from now, so earlier changes are not reported |

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)), with the **Google Calendar API** enabled in its Google Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Calendar is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-calendar","account":"work"}'   # the link to open
```

Calendar asks Google for one scope, `https://www.googleapis.com/auth/calendar`. It covers all of Calendar: events, busy times, the account's list of calendars, the calendars themselves, who they are shared with, and the settings. An account connected before with the six narrower scopes keeps working as it is.

## Google's own tools

When an account uses [Google's Calendar tools](https://developers.google.com/workspace/calendar/api/reference/mcp), the following reads use that account's tools through connect. A refusal or an unreadable answer ends that read. A call across accounts still reports accounts it missed in `missed`. A question from Google reaches the caller even when another calendar answered. Identify a calendar by its address or, where supported, by `primary`.

- `google-calendar::events::get` reads one event. Leave out `calendar_id` or give `primary` for the account's own calendar.
- `google-calendar::events::list` needs both `from` and `to` and `single_events: true`. The tool has a limited time window and no switch for returning a series once. It cannot take `updated_since`, a sync token, `ical_uid` or `show_deleted: true`. A page holds at most 250 events, even with a larger `limit`. Continue with `next_page_token` on the same account and route.
- `google-calendar::agenda` without `calendar_ids` reads up to 25 listed calendars across accounts using the tools, in account and list order. Each calendar costs at least one event request against the daily quota of 5,000 calls. `ticks_unknown: true` means Google did not say which calendars the person ticked, so the agenda may include events they have hidden. If others remain, `more_calendars` and `truncated` are true. Give `calendar_ids` to choose calendars directly, for example `["primary"]` for the account's own. With neither `from` nor `to`, the tool offers seven days from now. For another number of days, give `from` so the range stays the same if Google asks a question. The agenda sets `truncated` if more pages remain after `mostEvents` or ten pages of one calendar.
- Both lists ask for all event kinds unless filtered. Google matches all the words in `query` verbatim, ignoring case. A bound that happens twice in a named `time_zone` is refused because the tool takes a local clock there. Use `UTC` for that range. Timed events keep their original `when.time_zone` when given. A list displays the instants in the requested zone or the calendar's zone when supplied. All-day dates keep their exclusive end. The agenda needs a zone to sort them. A series returned in place of occurrences fails the read.
- `google-calendar::calendars::list` reads up to ten pages per account. It sets `truncated: true` if Google offers another page. `google-calendar::calendar-list::get` looks for one calendar by address in the same list. Both return the calendar's id and time zone, and Google's title as `calendar_name` and `summary` when given. Google does not give the person's name override. Missing titles and zones are null.
- The tools leave `primary`, `selected`, `hidden`, `access_role`, `color`, `default_reminders` and `email_notifications` unknown. These fields are null. An unknown role grants no permission. Neither the calendar's position in the list nor its address establishes that it is primary.
- `google-calendar::calendars::get` needs the calendar's address, even for the primary calendar. It looks through up to ten pages of calendars the account owns or subscribes to. Google gives no `data_owner`, `location` or `working_hours` here, so they are null. It gives no labels, so `labels_known` is false and `event_labels` is empty. The public and embed addresses still come from the calendar id.

On all three event reads, `ical_uid` and each attachment's `mime_type` are null. Google gives no `attendees_omitted` flag, so false means no omission was reported. The worker uses the same defaults for guest permissions and auto-decline as on the API. The `version` covers Google's tool answer, which can differ from the API's version of the same event. Read again on the route used for a change.

The following reads refuse on these accounts before asking Google.

- `google-calendar::events::instances` needs a search limited to one series. Google offers no such filter.
- `google-calendar::free-busy` needs exact busy intervals without reading titles. Google suggests free slots and can leave people out of the calculation.

## Functions

Every function takes `account`, the name of a connected Google account. `google-calendar::agenda`, `google-calendar::calendars::list` and `google-calendar::free-busy` ask every account with Calendar on when it is left out, and list the ones they could not ask in `missed`, with a sign-in link where a person has to act; the others use the default account.

### What asks the person first

A change that reaches someone, shows others what they could not see, takes something from them or gives or takes rights is a send (`onBehalf: "sends"`, marked **asks** below). So is `google-calendar::calendar-list::remove` marked, which may take a calendar from the person for good (`onBehalf: "deletes_for_good"`). They run only after the person approves exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), and otherwise fail with `NeedsPersonApproval` and change nothing. Put these functions in approval-gate's `always_ask`.

Every other write runs without asking. Where one function would sometimes do the one and sometimes the other there are two: the one that runs looks first and fails with `AsksFirst`, naming the one that asks, before anything is changed.

| Runs | Leaves to | When |
| --- | --- | --- |
| `google-calendar::events::create` | `google-calendar::events::create-any` | Guests; `visibility` `public`; somebody else's primary calendar; a public calendar |
| `google-calendar::events::update` | `google-calendar::events::update-any` | Guests given or on the event, or one another calendar organizes; somebody else's primary calendar; details shown to more people, or to fewer where somebody else has access to the calendar; a public calendar; new times or dates for a repeating event with dates changed one by one, or for an event that declines invitations; an out of office or working location event, which tells others where the person is; who sees one date of a series, which Google changes for all of it |
| `google-calendar::events::delete` | `google-calendar::events::delete-any` | Guests, or an event another calendar organizes; somebody else's primary calendar; a repeating event with dates changed one by one; an out of office or working location, which others see; an event Google made from a mail or a contact |
| `google-calendar::events::move` | `google-calendar::events::move-any` | As above for guests and changed dates; a calendar somebody else has access to, whether the event leaves it or goes there |
| `google-calendar::events::duplicate` | `google-calendar::events::duplicate-any` | Guests; details everyone who sees the calendar reads; a copy in somebody else's primary calendar, a public one, or another somebody else has access to |
| `google-calendar::focus-time::create` | `google-calendar::focus-time::create-declining` | Declining invitations; a public calendar |
| `google-calendar::calendars::update` | `google-calendar::calendars::update-any` | Leaving out a label, or any labels when Google does not say which it has; working hours; somebody else's primary calendar; a public calendar |

- **Guests see every change**, also with `send_updates` `none`: that only decides whom Google [emails](https://developers.google.com/workspace/calendar/api/concepts/reminders). Without `send_updates`, Google emails guests who are not on Google Calendar.
- **What guests do not see runs on any event**: its colour or label outside somebody else's primary calendar, and everywhere the account's own reminders, which Google keeps for [each account by itself](https://developers.google.com/workspace/calendar/api/concepts/reminders).
- **Somebody else's primary calendar is their day**: every write there asks, but for the account's own reminders and its own list of calendars. `google-calendar::events::import`, `google-calendar::events::import-ics` and `google-calendar::birthdays::create`, which nothing does there, fail with `SomebodyElsesPrimary`. `primary`, the account's own address and a calendar made beside people's own (its id ends in `@group.calendar.google.com`) are not one. Such a made calendar belongs to somebody too, a team's as well, so it counts as any calendar others see. A room's calendar and any other address count as somebody's primary one, since nobody can tell.
- **A calendar others see is no reason to ask** for an event without guests there: it can be deleted again, and a deleted one restored. Moving one out of or into it asks, since others would lose sight of it or see it for the first time. Google emails someone about it only when they [switched that on](https://support.google.com/calendar/answer/37242) for that calendar. A calendar everyone on the internet can see, if only its busy times, is one. So is one whose sharing the account may not read, since nobody can tell then.
- **Who has access** is what `google-calendar::acl::list` says. It does not name a group's members, the holders of the calendar's secret address, or a Workspace's administrators, who can see every calendar of their organization.
- **An update hands back what it replaced** as `before`: give it back to undo the change. Its `time_zone` and `end_time_zone` are null where the event had none, which takes one away that the change added. A label added to a calendar is taken off by `google-calendar::calendars::update-any`, which asks: it takes a label that stays by its `id` alone and says only how many do, and one that changes with `name_now`. So of the labels in `before` give back the ids alone, but for a label the call changed. Showing an event's details to more people again asks. A Meet link it added is not in `before`, and nothing here takes one off: the person [removes it in Google Calendar](https://support.google.com/calendar/answer/9896550). An answer that is lost loses `before` too, so read the thing first when it matters.
- **Deleted events** stay in Google Calendar's [bin](https://support.google.com/calendar/answer/37113) for 30 days, where the person restores them. Google does not say whether dates of a series changed one by one come back as they were, so deleting such a series asks. Guests of an event it gives back have to answer again, and an invitation may not be in the bin at all.
- **What Google leaves out is never read as none**: sharing rules, a series' dates, a calendar's labels, whether a focus time declines. The write asks or refuses then.
- **A field a write does not take is refused**, never left out in silence: by its name (`FieldNotTaken`) in a write that asks nobody, by its place (`attachments[0].name`) as the call comes in when it asks, and the line the person would read says so.
- **A change is held to the version that was read.** `google-calendar::events::get`, and whatever else answers events, gives each one's `version`: a fingerprint this worker makes of all Google answers of the event. A call that asks carries it, so an event somebody changed while the person decided is left alone: the call fails with `ChangedMeanwhile` and nothing was done. `google-calendar::events::update`, `google-calendar::events::delete` and `google-calendar::events::move`, which ask nobody, take it when the caller has it; without it they see only a change after their own first look.
- **What moves by itself is no other version**: guests' answers, their comments and how many they bring along, the account's own reminders, Google's counters (`etag`, `sequence`, `updated`, the signature of a conference), the address of the event's page, and how far Google is with making a Meet link (the link itself counts once it is there). So a guest who answers while the person decides costs no second approval. A time counts as the moment it is, whatever zone a list was asked for, and beside it the zone the event was written in. Everything else counts, also a field Google adds one day that this worker does not know.
- **The last thing before a change is another look** at the event, held to the same version. Guests are sent back with the answers of that look. For the instant that is left, a deletion and a change carry Google's own version of it in [`If-Match`](https://developers.google.com/workspace/calendar/api/guides/version-resources), which not even an answer passes; when Google does not say that version they are refused (`CannotTellVersion`). Google documents that guard for updating and deleting, and shows it with a full update. Not proven is whether it holds for the kind of change this worker sends (`PATCH`, which leaves alone what it does not know), and whether Google takes it for a single date of a series that was never changed by itself. For moving an event Google documents none. A single date of a series is an event of its own, with a version of its own: a change of one is not seen from the series.
- **New times may cost the guests' answers.** Google does not say whether it keeps them; the line of such a change says that guests may have to answer again.
- **Guests a change lost** come back as `lost` from `google-calendar::events::update-any` when it changes guests: Google takes the whole list, so its answer is held against who was to stay, and whoever is missing or has to answer again is named. A guest added, or an answer given, in that last instant would be overwritten without being named.
- **What follows from a call is in its line**, as Google's own help says it. Every guest reads the note of an answer; guests may invite others unless told not to; whoever may change an event may do that and see who is on it too, whatever is set for those two; without mails some guests may never learn of an event; an out of office may show in Gmail to whoever writes; taking somebody's access away leaves what another rule, a group or a public calendar gives them; a calendar's one owner alone can delete it. All of it stands in every length of a line, said shorter where room is short. What gives way is the length of titles and notes, the hour an event had when its copy gets one in the same offset (its day stays), and the role a sharing rule gave until now; the call holds both (`start_now`, `role_now`). A lower role then reads "may now only", where that fits. A call that has no room even so is refused; where one lowers a role, the refusal names `google-calendar::acl::delete`, whose line says less. Each has its page beside it in the code.
- **Two calendars of one name**: `google-calendar::calendars::delete` and `google-calendar::calendars::transfer` are refused (`same_name`) unless `called_so_now` says how many calendars of the account's list are called that, names the person gave them there and hidden ones counted. The person then reads "one of 2 called that", with the end of its id.

A call that asks carries what the person knows the thing by: `calendar_name`, and for an event `summary_now`, `start_now`, `organizer_now`, `repeats_now`, `guests_now` and the `version` these were read from (and `has_label_now` to move it, `public_details` to copy it, `status_now` to delete it, `links_now` to invite somebody to it or to copy it with its guests, `whole_series` when one date's `visibility` changes them all, and `guests_can_invite_others_now` with `guests_can_modify_now` to invite guests, to change what guests may do, or to copy an event that has guests), as `google-calendar::events::get` gives them (`calendar_name` as `google-calendar::calendars::list` does). The person reads them in one line, and the worker checks each against Google before it changes anything; `NotWhatWasApproved` says which did not hold. Every field a call sends, and everything it loses, is in that line, but for the two above that give way. A local time has to come with its `time_zone`, and a calendar made beside people's own is named with the end of its id, since two may have one name; `google-calendar::calendars::clear` takes the account's address as `address_now`. The gate shows 256 characters of it, so a long title, place or description is shortened, with its length (`"Road trip…" (250 characters)`); names of people, calendars, labels and accounts, and addresses of files, never are. Guests who stay as they are come by their number. A call that does not fit is refused, and its line says so, but for [many guests](#many-guests): change less at once, with the rest in another call. Ask for that second part only once the first is done, with the `version` the first one answered: asked for together, the second is refused, since the first made the event another version.

### Many guests

`google-calendar::events::create-any` and `google-calendar::events::update-any` take more guests than the line has room for. The person then reads how many there are and that there is more to read:

> 41 invited. 40 at example.com, 1 elsewhere. Create "Party", 2026-12-10 11:00 to 12:00 (America/Chicago), calendar "Team", guests may invite. Mails non-Google guests. More: open the whole call. Some of it: invited "eve@example.org". As account "work"

- **Both run only when the person was shown the whole call,** with every address, a call that names one guest or none too. That takes an approval-gate that signs its answers and says so, a place that shows calls whole, such as Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), and the gate's [receipt key](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts) in this worker. A call allowed anywhere else, or in a worker without the key, is refused with `not_shown_in_full`. Without such a gate the reason is `no_gate` or `gate_without_receipts`, and `receipt_unsigned` for an answer it did not sign.
- **Where they are from stands in every length.** Those a call names are counted at the domain most of them have, at the next as well where it has at least half as many, and elsewhere; all at one is `All at example.com`. When no domain has most of them, the line can say how many there are instead: `At 10 domains`. A call that does several things says it of each kind, held against the domain most of the invited have: `NOT at example.com: 3 TAKEN OFF, 1 invited`. A call does not say which domain is the person's own, so the line does not either. After `Some of it` those from elsewhere are named first, and those taken off before the invited; the line says the rest in fewer words where one of them then fits.
- **An address with letters of another alphabet, or a host that reads otherwise than it is written, says so in words** ([addresses](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#addresses)). Among many guests it is named before all others (`ODD: "…" (CYRILLIC …)`), and where the others are is said in fewer words for it. Where not even its host has room, the number says so: `40 invited (1 ODD)`.
- **Where the links of the description, the place and the files lead** is in the line: guests get the description as HTML, where the words of a link can name another place, and a file's title is the words of its link. In every length stand the places nobody could tell from their link, `LINKS TO other.example.net (SHOWN AS "login.example.com")`, and those with an odd address, one that opens an app and one nobody can read. Beside them the words "place" and "description" go first where room is short, then what the links show: how many names (`SHOWN AS 7 OTHER ADDRESSES`), `SHOWN AS ANOTHER`, or for several places at once `LINKS SHOWN AS OTHERS TO click.example.net, 2 HOSTS AT go.example.org`. An event with more such places than have room is refused. Of the others three are named, one where room is short, and then only how many there are. What is not seen is [the same as in Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail#what-asks-the-person-first). Whoever is added to an event, or invited to its copy, gets what it says already: the call then takes `links_now`, the `links` that `google-calendar::events::get` gives of its description, its place and its files, and the line says where those lead, but for a text or files the call replaces. A call without them is refused, and `NotWhatWasApproved` (`links`) says that the event leads elsewhere by now. Of a repeating event only its own texts count, not those of a date changed on its own. A copy without guests, or an event moved into a calendar others see, does not say these links, since nobody is invited to it.
- **Rooms are counted on their own** (`1 room`), not as guests from elsewhere.
- **An address named twice is refused**, in capitals or not.
- **Whom Google mails, what guests may do, who still reads a private event, that a calendar is public, that answers or changed dates may go: all of it stands in every length of these two lines.** Where room is short, what the call itself holds goes, and the line ends with `More: open the whole call`. A place, a description, files, a new title and how the event repeats are then only mentioned by those words, and last the event is called "an event", without the hour it had when it gets another in the same offset.
- **What else does not fit beside the numbers is refused**: put the rest in another call.

### All functions

| Function | Does |
| --- | --- |
| `google-calendar::agenda` | Events between two times from shown calendars or, when ticks are unknown, up to 25 listed calendars, sorted by start. Each carries its account and calendar, whether it is all-day, and the account's own answer |
| `google-calendar::free-busy` | Busy intervals between two times, merged across accounts, and each account's and calendar's own; no event titles |
| `google-calendar::calendars::list` | Each account's calendars with their id, name, time zone and any list settings Google reports |
| `google-calendar::events::get` | One event: when, title, place, description, guests and their answers, video link, recurrence |
| `google-calendar::events::list` | One calendar's events, a page at a time: repeating events once with their recurrence rules, or each occurrence on its own; by time, words, kind, UID or last change; deleted ones too |
| `google-calendar::events::instances` | The occurrences of one repeating event |
| `google-calendar::events::create` | Creates an event without guests: all-day, at a local time in the calendar's time zone, or at a moment with its offset; recurrence rules (RRULE, EXDATE…), a Google Meet link, reminders, colour or label, privacy, Drive attachments, its own id for a safe retry |
| `google-calendar::events::create-any` | The same with guests, optional ones too, what they may do and whom Google emails; or in somebody else's primary calendar or a public one (**asks**) |
| `google-calendar::events::update` | Changes the fields given of an event without guests: reschedule (all-day and timed either way), rename, recurrence, reminders, free or busy, colour, privacy, attachments, a Meet link where it has none |
| `google-calendar::events::update-any` | The same on any event, and adds guests, takes them off or makes them optional; those not named stay, with their answers (**asks**) |
| `google-calendar::events::respond` | Accepts, declines or tentatively accepts an invitation as the account, with an optional note; the other guests stay as they are (**asks**) |
| `google-calendar::events::move` | Moves an event without guests between two calendars nobody else was given access to |
| `google-calendar::events::move-any` | Moves any event to any calendar of the account (**asks**) |
| `google-calendar::events::delete` | Deletes an event without guests, or one occurrence |
| `google-calendar::events::delete-any` | Cancels an event with guests, or takes an invitation out of the calendar (**asks**) |
| `google-calendar::events::import` | Puts a copy of an event from elsewhere into a calendar by its iCalendar UID, without guests; a UID that is there already fails with `AlreadyThere`, one Google does not say this of with `CannotTellUid` |
| `google-calendar::events::quick-add` | Creates an event from a sentence, as Google's quick add reads it, guests included (**asks**) |
| `google-calendar::events::duplicate` | Copies an event without guests, as Google Calendar's Duplicate does, at its times or new ones |
| `google-calendar::events::duplicate-any` | Copies one with its guests, who are invited, or into a calendar others have access to (**asks**) |
| `google-calendar::events::import-ics` | Imports the events of an .ics file without their guests, each by its UID, private ones as private, one that is there already left as it is and named in `already_there`; Windows time zone names read as IANA ones; a changed occurrence (RECURRENCE-ID) or an unknown zone is named in `unreadable`, never guessed |
| `google-calendar::calendars::export` | A calendar as an .ics file: each series at its wall clock (TZID), deleted occurrences as EXDATE, changed ones with RECURRENCE-ID |
| `google-calendar::out-of-office::create` | Out of office between two times, declining invitations if asked (Workspace; **asks**) |
| `google-calendar::focus-time::create` | Focus time, muting Chat if asked (Workspace) |
| `google-calendar::focus-time::create-declining` | The same, declining invitations (**asks**) |
| `google-calendar::working-location::set` | Where the account works: home, an office, elsewhere; everyone with access to the calendar sees it (**asks**) |
| `google-calendar::birthdays::create` | A birthday: a private, yearly whole day |
| `google-calendar::calendars::get` | A calendar itself: name, description, place, time zone, owner, working hours, event labels, public iCal and embed addresses |
| `google-calendar::calendars::create` | Makes a secondary calendar |
| `google-calendar::calendars::update` | Renames a calendar or changes its description, place, time zone or event labels |
| `google-calendar::calendars::update-any` | The same, takes labels off, and sets working hours (**asks**) |
| `google-calendar::calendars::delete` | Deletes a secondary calendar and its events for good (**asks**) |
| `google-calendar::calendars::clear` | Deletes every event of the primary calendar for good (**asks**) |
| `google-calendar::calendars::transfer` | Gives a secondary calendar the account can read to another person of the same Workspace organization (administrators only; **asks**) |
| `google-calendar::calendar-list::get` | One calendar as the account's list has it |
| `google-calendar::calendar-list::add` | Adds a calendar the account may see already to its list; it asks nobody for access |
| `google-calendar::calendar-list::update` | Shows, hides, recolours or renames a calendar for the account; its default reminders and what Google emails about it |
| `google-calendar::calendar-list::remove` | Takes someone else's calendar off the account's list, by the name the list has for it (`name_now`) (**asks**). The account may not find it again unless its owner [shares it anew](https://support.google.com/calendar/answer/37188): `google-calendar::calendar-list::update` with `hidden` can be undone. `before` has how the list showed it, for `google-calendar::calendar-list::add`, which works only while the account may still see the calendar |
| `google-calendar::acl::list` | Who a calendar is shared with, and how |
| `google-calendar::acl::get` | One sharing rule |
| `google-calendar::acl::create` | Shares a calendar with a person, a group, a domain or everyone (**asks**) |
| `google-calendar::acl::update` | Changes a sharing rule's role (**asks**) |
| `google-calendar::acl::delete` | Stops sharing with whom a rule names (**asks**) |
| `google-calendar::colors::get` | The colours Google Calendar offers, by id |
| `google-calendar::settings::list` | The account's Calendar settings |
| `google-calendar::settings::get` | One setting by id |

### Not reachable yet: functions that refuse and name their route

Each of these is something a person does in Google Calendar that Google's API does not offer, or (the watches) that needs a public address this worker does not have yet. Its function exists already, with the output it will keep; today it fails with `NeedsAnotherRoute`, saying what is missing and the route planned for it, and sends nothing. Once its route is built, one that reaches others (restoring an event, proposing a time, changing an owner, emailing guests, a booking page, subscribing to an address) will ask the person first, and then takes what they know the thing by as well.

| Function | What a person does | Planned route |
| --- | --- | --- |
| `google-calendar::events::restore` | Restore a deleted event from the bin | A patch to status `confirmed` once proven on a real account; else browser: Settings, Bin |
| `google-calendar::events::propose-time` | Propose a new time to the organizer | Browser: the event's Propose a new time |
| `google-calendar::events::change-owner` | Give an event to another person to own | Browser: the event's Change owner |
| `google-calendar::events::email-guests` | Email an event's guests | A `gmail::send` still to be added to the `gmail` worker, or iii's `email::send` from an email-worker account for the same address, to the addresses `google-calendar::events::get` answers |
| `google-calendar::calendars::print` | Print calendars as a PDF | Browser: Print, saved with `browser::pdf`; the events themselves come from `google-calendar::agenda` |
| `google-calendar::appointment-schedules::create` | Make a booking page | Browser: Create, Appointment schedule |
| `google-calendar::settings::update` | Change a Calendar setting | Browser: Settings |
| `google-calendar::calendar-list::subscribe-url` | Subscribe to a calendar by its iCal address | Browser: Other calendars, From URL |
| `google-calendar::calendars::secret-address` | Read a calendar's secret iCal address | Browser: the calendar's Integrate calendar |
| `google-calendar::rooms::list` | Find a meeting room | `google-admin` with the Admin SDK's rooms, for administrators; browser for others |
| `google-calendar::tasks::list`, `google-calendar::tasks::create` | See and add tasks | A `google-tasks` worker on the Google Tasks API |
| `google-calendar::events::watch`, `google-calendar::acl::watch`, `google-calendar::calendar-list::watch`, `google-calendar::settings::watch` | Be told of changes as they happen | A public HTTPS address for Google's notices: a route of iii's `http` worker (`http::on-request` with `public_webhook`, its `webhook_listener` turned on) published by iii's `tunnel` worker (`tunnel::acquire`), checking each notice's token and raising it as a google-calendar event, and watching every channel again when the tunnel's address changes; or the same through connect. Until then, observe `google-calendar::on-event-changed` (Events above) for one calendar's events, or look again: events with `google-calendar::events::list` and `updated_since`; sharing, the calendar list and settings by listing them whole |
| `google-calendar::channels::stop` | Stop being told | `channels.stop`, once the watch functions are built |

A browser route drives Google Calendar's own page through iii's `browser` worker, in a browser profile where the account is signed in to Google. Signing in there is a person's step, once per account; nothing in this worker signs in.

```sh
pnpm --filter connect dev
pnpm --filter google-calendar dev
pnpm call google-calendar::agenda '{"days":2}'
pnpm call google-calendar::free-busy '{"from":"2026-12-09T08:00:00+01:00","to":"2026-12-09T18:00:00+01:00"}'
pnpm call google-calendar::events::create '{"summary":"Plants","start":"2026-12-09T10:00","end":"2026-12-09T10:30","meet":true}'
```

The agenda expands repeating events into their single occurrences and sorts them by the moment they start, whatever their calendars' time zones; an all-day event starts at midnight in its calendar's zone. An all-day event's `end_date` is the day after its last day, as Google counts it; a timed event's `start` and `end` carry their offset. An event its organizer deleted has `when: null` and status `cancelled`.

A Meet link is made by Google in the background: a new event may come back with `meet_link: null`, and `google-calendar::events::get` shows it once it is there.

## Events

Even when agents use Google's own tools, `google-calendar::event::watch` asks the Calendar API only for status, start, end, last update, recurrence, invitation replies and which reply is yours.

| Event | Reports |
| --- | --- |
| `google-calendar::on-event-changed` | An event created, changed or cancelled in a calendar `watchCalendars` names: `kind`, `calendar` (its label there, never the calendar's id, which for a shared calendar is often an email address), `calendar_event_id`, `recurring_event_id` (for an occurrence of a repeating event), `account`, `at` and `event_id`. Never its title, place, guests or description: read it with `google-calendar::events::get`. |
| `google-calendar::event::on-event` | An event one chat watches (`google-calendar::event::watch`) changed, or its watch ended: `watch_id`, `items`, `final_event`, `stopped_because`, `snapshot` and `event_id`. Each item has its own `event_id` and a `kind`: `moved`, `guest_accepted`, `guest_declined`, `guest_tentative`, `guests_changed` (one was added or removed), and at the end `cancelled` or `over`. Times and counts, never a title or a guest |

```ts
worker.registerFunction("planner::on-meeting-added", async ({ input }) => {
  await plan(input.calendar, input.calendar_event_id);
  return null;
});
worker.observe(
  {
    function_id: "google-calendar::on-event-changed",
    filters: { "input.kind": { $eq: "created" } },
    capture: ["input"],
  },
  "planner::on-meeting-added"
);
```

Google pushes changes only to a public HTTPS address (the watches below), and an engine kept off the internet has none, so the worker follows Calendar's [sync token](https://developers.google.com/workspace/calendar/api/guides/sync) instead: every `pollSeconds`, one page per tick, only while something observes the event. `google-calendar::on-event-changed::poll` is that tick; call it to look now. Its wide event names the event ids and kinds it found. A refusal (429, 5xx) doubles the wait, up to 30 minutes.

What a subscriber may rely on:

- **At least once.** The token in `state` (`changes` / `google-calendar::on-event-changed`) moves only after every change of a page was sent: act once per `event_id`. It is the account, the calendar's label, the event and Google's `updated` time (`…/cancelled/<time>` for a cancellation, so an event cancelled, restored and cancelled again is sent twice; `…/cancelled` alone when Google reports it with only the id), so it is the same in every copy of the worker and whichever token the change came after. An event Google answers without `updated` is not sent; the poll's wide event names it under `unreadable`.
- **Oldest first** by Google's `updated` within one page; a cancellation without a time comes first. Several changes to one event between two polls arrive as one.
- **While nothing observes, nothing is lost** while Google keeps the token; the first subscriber back gets what changed meanwhile. While others observe, one that is away misses what they got.
- **The first poll reads every event of the calendar** (2500 a page, a page a second) only to get a token, and reports none. So does a poll after `watchAccount` names another account (`account_changed` on the poll's wide event) or a label of `watchCalendars` another calendar (`settings_changed`), and one after Google dropped the token (410, `token_dropped`): what changed in between is not reported. The first poll after an update that changes what the watch asks Google for starts again too, once (`token_dropped`): what changed since the last look is not reported then, which is long when nothing observed for a while.
- **Bounded.** A change whose call the engine refused stays due until it goes out. One whose call timed out, or that was sent and whose record could not be saved, is sent again on at most `eventAttempts` looks, then passed over with `gave_up` on the poll's wide event. While `dueLimit` or more changes wait, the look is held: the token stays, the poll says `due_full`, and they go out from there once the engine takes them.
- **Gone with the account.** The records in `state` name the account they were read from. They hold Google's sync token, the account's and calendar's names and the ids of events still to be sent, and are deleted when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts); a rename or a new sign-in deletes nothing, though a look after a rename starts again from now (`account_changed`). What is kept of a watch goes the same way, after a last event (`stopped_because: "unreadable"`) to whoever still observes it.
- `kind` is `created` when Google created the event after the newest change of the previous poll, `cancelled` when it was deleted or cancelled, and otherwise `changed`. A repeating event's changed occurrence comes as its own `calendar_event_id`, with `recurring_event_id` naming the series.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Calendar is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept. For any write, the answer may have been lost after Google acted | Look before trying again; give a create its own `id` so a retry cannot make it twice |
| `ServiceRefused` | Google Calendar answered with an error, such as 404 for an unknown event | Read its `reason` |
| `UnexpectedAnswer` | Google Calendar answered with something this worker cannot read; a create or answer may have happened | Look with `google-calendar::events::get` or the agenda before trying again |
| `BadTimes` | The times cannot make a range or an event: an end not after the start, a day mixed with a time | Fix the times |
| `AsksFirst` | The change belongs to a function that asks; nothing was changed. `reason` says why, and `guests_now` how many are on the event | Call the function in `function_id`, which asks the person |
| `NeedsPersonApproval` | A function that asks was called without the person's approval of exactly that call; nothing was sent | Ask again in a way the person can approve |
| `NotWhatWasApproved` | The event, calendar or rule is not as the call says; nothing was changed. `reason` says what differs | Read it again and ask with what it says now |
| `AlreadyThere` | The calendar, or its bin, has an event with the UID to import | Change that one, or have the person restore it |
| `CannotTellUid` | Google did not say whether the calendar has the UID to import, which would then be replaced | Try again later, or make a new event |
| `SomebodyElsesPrimary` | An import or a birthday for somebody else's primary calendar | `google-calendar::events::create-any`, which asks the person |
| `OnOwnersList` | `google-calendar::calendar-list::remove` on the account's own calendar, or one Google does not say the owner of; [Google takes none off its owner's list](https://developers.google.com/workspace/calendar/api/concepts/events-calendars) | Hide it with the function in `function_id` |
| `FieldNotTaken` | The call names a field the function does not take; nothing was changed. A function that asks refuses such a call as it comes in (`invalid_input`), naming the field's place. `fields` says which | Leave it out, or use the function that takes it |
| `NotInvited` | `google-calendar::events::respond` on an event the account is not a guest of | Nothing to answer |
| `ChangedMeanwhile` | The event is another version than the call names, or than it was at the first look, or something changed in the last instant; nothing was done | Read the event again, then ask again |
| `CannotTellVersion` | Google did not say its own version of the event, which guards the last instant; nothing was done | The person does it in Google Calendar, or try again later |
| `EventCancelled` | The event was deleted, or its organizer cancelled it | Nothing to answer, change or delete |

A calendar of an account that fails while the account's others answer is in the agenda's `missed_calendars`, not a failure. A calendar `google-calendar::free-busy` cannot read is in its account's `calendars` with `errors`, is left out of the merged `busy`, and makes `complete` false. So does an account in `missed`.

## What is not here, and why

- **Several event kinds at once.** `google-calendar::events::list` filters by one kind (`event_type`); Google takes several as a repeated `eventTypes` key, which connect cannot send yet. The agenda gives every kind.
- **Free slots.** `google-calendar::free-busy` answers busy intervals; finding a free hour within working hours is the caller's.
- **Uploading an attachment.** An event takes Drive files by link (`attachments`); putting a file into Drive is the Drive worker's.
- **A proven guard for a change.** `If-Match` is sent, but Google does not say that it holds for `PATCH` (see [What asks the person first](#what-asks-the-person-first)). `google-calendar::events::respond` sends only the account's own guest entry, so another guest's answer is never overwritten.

## Permissions

`google-calendar::free-busy` and `google-calendar::colors::get` may run without approval: one shows when a person is busy, not what they do, the other only Google's palette. Every other read shows event titles, guests, calendar names, who a calendar is shared with or the account's settings, so it needs approval until a rule decides what an agent may read unattended, as with Gmail. The writes marked **asks** refuse without the person's approval of exactly that call. The others do not ask by themselves, so whether an agent's call of one waits is the deployment's gate to say ([`iii-permissions.yaml`](iii-permissions.yaml)). The functions that refuse with `NeedsAnotherRoute` do nothing.
