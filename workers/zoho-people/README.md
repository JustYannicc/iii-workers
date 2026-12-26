# zoho-people

Zoho People's attendance, time tracker, timers, timesheets, leave and holidays as functions on the engine, for any Zoho account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). What Zoho's API leaves out, the worker does on Zoho People's own pages through iii's [`browser`](https://github.com/iii-hq/workers/tree/main/browser) worker, or refuses with the route that will do it named.

## Install

```sh
iii call compose::add worker=zoho-people worker=connect worker=browser
```

`browser` is needed only for the web-app functions (`pages::*`, and check-in where Zoho refuses the person's role).

## Quickstart

With an existing Zoho connection:

```sh
iii call zoho-people::attendance::get date=2026-03-05
# { "date": "2026-03-05", "status": "Present", "first_in": "2026-03-05T08:15:00", "hours": 8.25, "punches": [ … ] }

iii call zoho-people::time-logs::list from=2026-03-01 to=2026-03-07
# { "time_logs": [ { "date": "2026-03-05", "hours": 3.75, "job": { "id": "…", "name": "Release" }, … } ], "more": false }

iii call zoho-people::leave::balance
# { "balances": [ { "type": { "name": "Vacation", "unit": "days", … }, "available": 24, "booked": 1 } ] }
```

## Configuration

Entry `default-zoho-people` in the default Compose namespace (`zoho-people` when started directly); a change applies on the next call, without a restart.

| Setting | Default | What it changes |
| --- | --- | --- |
| `date_format` | `dd-MMM-yyyy` | The organisation's date format, as in Zoho People's Settings > Company. Zoho takes and gives many dates in it |
| `date_formats` | `{}` | Another format for one account, by its name: `{"work":"dd/MM/yyyy"}` |
| `page_wait_seconds` | `20` | How long a page of the web app may take to open, and then to finish loading |
| `sign_in_minutes` | `10` | How long `pages::sign-in` waits for the person |

### Connecting Zoho People

Zoho People takes OAuth only: its [API guide](https://www.zoho.com/people/api/oauth-steps.html) offers no API key. Whoever runs the engine makes one app at Zoho, once:

1. Open the [Zoho API Console](https://api-console.zoho.com/) and press **Add Client** (**Get Started** when there is none yet), then **Server-based Applications**.
2. Give it any name and homepage. Under **Authorized Redirect URIs**, paste the redirect address the **Zoho People** row in **Connections** shows.
3. Press **Create**. The **Client Secret** tab shows the client ID and the client secret.
4. On the row, press **Set up the app** and give both, with the [data centre](https://help.zoho.com/portal/en/kb/accounts/manage-your-zoho-account/articles/data-center-for-zoho-account): the end of the address Zoho is used at, such as `zoho.eu`, which selects `accounts.zoho.eu` and `people.zoho.eu`. Then sign in at Zoho and press **Accept**.

A [Self Client](https://www.zoho.com/accounts/protocol/oauth/self-client/authorization-code-flow.html) needs no redirect address, but a code to generate and paste within minutes for each account, so this worker does not use one.

Connect reads [Zoho’s OpenID Connect ID token](https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html) directly from the token endpoint. The stable `sub` claim identifies the account. The worker uses `email` to find the employee record. The account shows as connected once Zoho People itself has answered: Connect reads [the form views](https://www.zoho.com/people/api/default-custom-views.html) the person can see, right after the sign-in and on its schedule. That needs `ZOHOPEOPLE.forms.READ` and changes nothing.

Access tokens last one hour and are renewed by Connect. [Refresh tokens](https://www.zoho.com/people/api/oauth-tokenvalidity.html) have no fixed expiry and can be revoked. Zoho [keeps up to 20 per user per client](https://www.zoho.com/accounts/protocol/oauth/token-limits.html) and invalidates the oldest when another is issued.

The sign-in asks for everything Zoho People’s API can do that this worker’s sources name, so no function added later needs another sign-in:

| Scope | For |
| --- | --- |
| `openid`, `email` | Whose account it is, and the email address used for employee lookups |
| `ZOHOPEOPLE.attendance.ALL` | Attendance, entries, check-in and out, regularization |
| `ZOHOPEOPLE.timetracker.CREATE`, `.READ`, `.UPDATE`, `.DELETE` | Time logs, timers, jobs, projects, clients, timesheets |
| `ZOHOPEOPLE.leave.ALL` | Leave requests, balances, holidays |
| `ZOHOPEOPLE.forms.CREATE`, `.READ`, `.UPDATE` | The employee record, for a balance and `employees::get`; other forms, for later functions |
| `ZOHOPEOPLE.employee.ALL`, `ZOHOPEOPLE.payroll.ALL` | For later functions |

Zoho’s [scope list](https://www.zoho.com/people/api/scopes.html) also names `dashboard` and `automation`. They are not asked for: no function of the API reference this worker follows uses them, and one scope Zoho does not take would refuse the whole sign-in.

What a person may do still depends on their role in Zoho People: a scope never grants more than the web app would.

### Sign in the browser, for the web app

The browser worker's profile needs a Zoho sign-in of its own, made once by the person: `iii call zoho-people::pages::sign-in` opens Zoho People in a tab of the browser worker, which the iii console shows, and waits until the person has signed in there and pressed “I'm signed in”. The worker never sees a password. The browser worker has one profile, so at each data centre it is signed in as one person: the sign-in is recorded against the connect account it was made for (in iii's `state` worker, scope `zoho-people.web`), and the web-app functions refuse any other account with `WebSignInRequired`. That record is the person's word when they press Continue; the page itself is not checked for who is signed in.

## What a person can do in Zoho People, and how

Of the 28 things below, 21 go through Zoho's API, 7 through another route (2 built, 5 that refuse with `NeedsAnotherRoute` naming the route until it is built), and none is impossible.

| In Zoho People's web app | Through the API | Through another route | Not possible |
| --- | --- | --- | --- |
| See a day's attendance | `attendance::get` |  |  |
| See attendance over a period, with overtime and shift | `attendance::list` |  |  |
| See attendance entries | `attendance-entries::list` |  |  |
| Check in or out | `attendance::check-in`, `::check-out` |  |  |
| Add, change or delete entries | `attendance-entries::create`, `::update`, `::delete` |  |  |
| Regularize a past day | `attendance::regularize` |  |  |
| Log, change or delete time | `time-logs::list`, `::create`, `::update`, `::delete`; another employee's: `::create-for`, `::update-for` |  |  |
| Run a timer: start, pause, resume, see it | `timers::start`, `::pause`, `::resume`, `::get` |  |  |
| See jobs, projects and clients | `jobs::list`, `projects::list`, `clients::list` |  |  |
| Create a timesheet and send it for approval | `timesheets::list`, `::create` |  |  |
| Approve or reject a timesheet | `timesheets::decide` |  |  |
| Delete a timesheet | `timesheets::delete` |  |  |
| Apply for leave, cancel it, see requests | `leave::create`, `::cancel`, `::list` |  |  |
| See leave balances | `leave::balance` |  |  |
| See holidays | `holidays::list` |  |  |
| Ask to work from home, see and cancel such requests | `remote-work::create`, `::list`, `::cancel` |  |  |
| Ask to be on duty away from the office, see and cancel such requests | `duty-requests::types`, `::create`, `::list`, `::cancel` |  |  |
| Apply for an hourly permission, see and cancel such requests | `permissions::types`, `::create`, `::list`, `::cancel` |  |  |
| Ask for compensatory off for a day worked, see and cancel such requests | `comp-off::create`, `::list`, `::cancel` |  |  |
| Ask for a leave grant, see and cancel such requests | `leave-grants::create`, `::list`, `::cancel` |  |  |
| See an employee's record | `employees::get` |  |  |
| Check in or out where Zoho refuses the role through its API |  | `attendance::check-in`, `::check-out` press the home page's button (built) |  |
| See any page: approvals inbox, audit history, reports, team views, settings |  | `pages::read` (built) |  |
| Start or end a break |  | `attendance::break-start`, `::break-end`: the home page's Break button (refuses until built) |  |
| Approve or reject leave, regularization, permission, comp-off or leave grants |  | `approvals::decide`: the Approvals page, or Zoho Flow's Approve record (refuses until built) |  |
| Withdraw a submitted timesheet |  | `timesheets::withdraw`: the timesheet's Withdraw action (refuses until built) |  |
| Cancel some days of a leave |  | `leave::cancel-days`: the request's partial cancellation (refuses until built) |  |
| Change the organisation's settings (admin) |  | `admin-settings::update`: the Settings pages (refuses until built) |  |

## Functions

Every function takes `account`; most take `employee`, another employee's email, and are about the person the account signed in as without it. Reads are marked read-only and open to agents. The person's own time and timers run without asking; every other write runs only once the person approved exactly that call, but for `pages::sign-in` ([Permissions](#permissions)).

| Function | Does |
| --- | --- |
| `zoho-people::attendance::get` | One day: status, first in, last out, hours, breaks, every punch |
| `zoho-people::attendance::list` | Day by day over a range, with overtime, shortfall and shift |
| `zoho-people::attendance-entries::list` | Entries over a range, with their ids |
| `zoho-people::attendance-entries::create` | Add a punch pair for any day (attendance admins) |
| `zoho-people::attendance-entries::update`, `::delete` | Change one entry, handing back the times it had in `before`, or remove one for good, handing back the same. A time left out is sent again as it was, to the minute: [Zoho's page](https://www.zoho.com/people/api/v3/attendance/entries/get-specific.html) shows no seconds. It gives no note back, so an old note may be lost with any change: give it again to keep it |
| `zoho-people::attendance::check-in`, `::check-out` | Punch now; through the web app's button when the API refuses the role (permission denied), once the browser is signed in; that button takes no note, and `note_left_out` says when one was not sent |
| `zoho-people::attendance::regularize` | Ask for a past day to be corrected |
| `zoho-people::attendance::break-start`, `::break-end` | Start or end a break (refuses until its route is built) |
| `zoho-people::time-logs::list` | Time logged over at most 31 days |
| `zoho-people::time-logs::create` | Log the person's own time, on a day in no timesheet that is waiting for approval or approved (`AlreadySubmitted`) |
| `zoho-people::time-logs::update`, `::delete` | Change a time log of the person's own, handing back what it was in `before`; whether it is billable, its words and its length are sent again as they were where the call leaves them out. Hours take the place of a range. Zoho gives back no location or comments of it and does not say whether those stay, so they may be lost. Or remove some for good, handing back the same, but not when a timer ran (two or three at a time: the person reads each one's day, job and hours). Whether Zoho refuses the id of somebody else's log is not documented, so the worker reads whose each one is first and refuses any other with `NotTheirTime`. Both refuse one that is waiting for approval or approved with `AlreadySubmitted`; to delete such a one its timesheet goes first (`timesheets::delete`). `::update` also refuses a move onto a day in such a timesheet, and leaves the day and length of one a timer made alone. Hours go to Zoho to the minute, so what `before` says sets them back exactly |
| `zoho-people::time-logs::create-for`, `::update-for` | Log or change another employee's time, where the account may; each call runs only once the person approved exactly it, and `::update-for` only on a time log that is that employee's, keeping what `::update` keeps; its line says that a location or comments may be lost. The person's own time that is already submitted is changed here too, with their own address as `employee` |
| `zoho-people::timers::get`, `::start`, `::pause`, `::resume` | The running timer, and running one; Zoho's stop is a pause. `::pause` and `::resume` read whose the timer is first and refuse any but the person's own with `NotTheirTime`, and one whose time is waiting for approval or approved with `AlreadySubmitted`; `::resume` runs only one that is not running. `::start` reads the person's timesheets around the day first and refuses one in a submitted or approved timesheet the same way |
| `zoho-people::jobs::list`, `zoho-people::projects::list`, `zoho-people::clients::list` | What time is logged against |
| `zoho-people::timesheets::list`, `::create` | Timesheets, and sending a period for approval |
| `zoho-people::timesheets::decide` | Approve or reject a timesheet, whole or per time log |
| `zoho-people::timesheets::delete` | Delete one timesheet for good, the person's own or, where Zoho lets the account, another employee's, submitted and approved ones too; once the person approved exactly that, its status and hours among what they read. Zoho's page does not say whether the time in it stays, so the line says that it may go too and `before` hands back every time log it held, but not when a timer ran. Nor does it say whether the approver gets a notice |
| `zoho-people::timesheets::withdraw` | Take a timesheet back from approval (refuses until its route is built) |
| `zoho-people::leave::list`, `::balance` | Leave requests, and what is left of each type |
| `zoho-people::leave::create`, `::cancel` | Apply for leave, cancel a request |
| `zoho-people::leave::cancel-days` | Cancel some days of a leave (refuses until its route is built) |
| `zoho-people::approvals::decide` | Approve or reject a leave, regularization, permission, comp-off or grant request (refuses until its route is built) |
| `zoho-people::holidays::list` | The organisation's holidays |
| `zoho-people::remote-work::list`, `::create`, `::cancel` | Work-from-home requests |
| `zoho-people::duty-requests::types`, `::list`, `::create`, `::cancel` | On-duty requests (On Duty in Zoho People): time working away from the office |
| `zoho-people::permissions::types`, `::list`, `::create`, `::cancel` | Hourly permissions: short absences within a day |
| `zoho-people::comp-off::list`, `::create`, `::cancel` | Compensatory off for days worked |
| `zoho-people::leave-grants::list`, `::create`, `::cancel` | Leave grants: extra leave of a grant type |
| `zoho-people::employees::get` | An employee's record |
| `zoho-people::admin-settings::update` | Change an organisation setting (refuses until its route is built) |
| `zoho-people::pages::read` | A page of the web app as text, by its address after `zp#` |
| `zoho-people::pages::sign-in` | Wait for the person to sign in in the browser worker |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Zoho account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | Zoho refused the sign-in, or the person removed the app | A person signs in again at its `sign_in_url` |
| `ServiceUnavailable` | Zoho or connect could not be reached | Try again later |
| `ServiceRefused` | Zoho refused: no permission, a rule (future day, holiday, over the attendance hours), or its rate limit. Zoho's own words are not passed on: its `status`, and as `code` a permission code (7037 to 7040, 9000) or `other` | Ask the person what Zoho's page says; Zoho locks an endpoint for 2 to 10 minutes after its per-minute limit |
| `UnexpectedAnswer` | Zoho answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `NeedsPersonApproval` | The person has not approved exactly this call | Ask through the approval gate; do not retry it unasked |
| `NotWhatWasApproved` | What the call names reads otherwise in Zoho People, is somebody else's, or was not found (`what`, `reason`); nothing was changed | List it again, and ask with what it says now |
| `AlreadySubmitted` | The time log, or the timesheet over the day time would go on, is waiting for approval or approved, or Zoho did not say (`approval`); nothing was changed | Ask the person, and use `time-logs::update-for`, or `::create-for` for a new log, with their own address as `employee`: each runs once they approve the call, and Zoho may still refuse it. To delete submitted time, delete its timesheet first (`timesheets::delete`), and see with `time-logs::list` whether the time is still there. A timer's is paused or resumed once the timesheet is withdrawn in Zoho People or deleted |
| `NotTheirTime` | The time log is under another address than the account's (or than the employee's named), was not made by a timer or runs already (`timers::pause`, `::resume`), was made by one (a new day or length), or Zoho did not say whose it is or not all of what it was (`why`); nothing was changed | Take the id from `time-logs::list` or `timers::get`; another employee's log is changed with `time-logs::update-for`. `unreadable`: change it in Zoho People |
| `NeedsAnotherRoute` | Zoho's API cannot do this; its route is named and not built yet | The person does it in Zoho People's web app |
| `BrowserUnavailable` | The browser worker is not running or could not open the page | Start `browser`; try again |
| `WebSignInRequired` | The browser worker is not signed in to Zoho as this account | The person runs `pages::sign-in` once |

## Permissions

Reads are open to agents without approval. `time-logs::create`, `time-logs::update`, `timers::start`, `::pause` and `::resume` touch only the person's own time, refuse anybody else's, and run without asking. Each also refuses time that is submitted or approved, and to put time on a day in a timesheet that is. `pages::sign-in` runs without asking too: only the person can finish it.

Every other write goes to an approver or a colleague, or changes the employer's record, so the worker holds it to the person's approval of exactly that call (`person-approval`) and refuses with `NeedsPersonApproval` otherwise. A write refuses a call with a field it does not take, names the field and changes nothing. The person reads one line, for example:

> Cancel your leave in Zoho People: "Vacation" (900000000000000017), 2026-03-05 to 2026-03-06, reason "Plans changed". If it was approved, the approver may have to agree first. As account "work"

The line names every field the call sends, with its value, but for an attendance entry's or a time log's number where there is no room, and what the caller wrote stands in quotes in it. It also says [what follows](#what-follows-from-a-call). A long text is cut where that shows, with its length; people, jobs, projects, leave types and accounts never are. A call that does not fit in the 256 characters the gate shows is refused, and so is a field the function does not take. An id says nothing to a person, so a call also carries what it stands for: the leave type's name, the request's days, the job's name, and `employee_name` when a request is another employee's. The worker reads those from Zoho after the approval and fails with `NotWhatWasApproved`, changing nothing, when Zoho has it otherwise or does not say.

### What follows from a call

As Zoho's own pages say it. A line without room for all of it leaves some of it out, never whom the call reaches; what is left out then, or never in the line, is marked below.

| Call | What follows |
| --- | --- |
| Any request (`leave::create`, `remote-work::create`, `duty-requests::create`, `permissions::create`, `comp-off::create`, `leave-grants::create`, `attendance::regularize`) | It goes to the approver, or may count at once where the organisation set none: Zoho says so of [a corrected day and an hourly permission](https://help.zoho.com/portal/en/kb/people/zoho-people-4-0/employee-handbook-zoho-people-4-0/employee-attendance/articles/zoho-people-employee-attendance) and of [leave and leave grants](https://help.zoho.com/portal/en/kb/people/employee-guide/employee-leave/articles/zoho-people-employee-leave). A short line says "to the approver, if any" alone |
| Any `::cancel` | [Cancelling something approved](https://help.zoho.com/portal/en/kb/people/administrator-guide/common-settings/articles/approvals-overview-use-cases) may wait for the approver to agree, as the organisation set; it is then not cancelled yet. A short line leaves out that this is of something approved |
| `leave::create` | [What exceeds the balance](https://help.zoho.com/portal/en/kb/people/administrator-guide/leave/settings/articles/setting-up-leave-policies-in-zoho-people) is unpaid, or taken off later credits, and a type of leave may be unpaid as a whole (the line says only that all or part may go unpaid, a short one that it may). Colleagues on the team can see who is on leave. Weekends and holidays in or beside the leave may count as leave, as the type is set (never in the line) |
| `attendance::regularize` | The times are [added as an entry of their own, or replace the day's first check-in and last check-out](https://help.zoho.com/portal/en/kb/people/administrator-guide/attendance-management/settings/articles/attendance-regularization-zp), as the organisation set (a short line says only that it adds to or replaces the day's entries) |
| `attendance-entries::create` | The times are in `time_zone`. Without it they are in the person's own time zone in Zoho, and another employee's entry is refused: Zoho [says only "User timezone"](https://www.zoho.com/people/api/v3/attendance/entries-bulk-add.html), not whose |
| `attendance-entries::create`, `::update`, `::delete` | Payroll may read the hours. [Managers or others may be notified](https://help.zoho.com/portal/en/kb/people/administrator-guide/attendance-management/settings/articles/check-in-and-check-out-preferences), as the organisation set |
| `attendance::check-in`, `::check-out` | Through the web page, Zoho may record a location, from the browser or its network address. The organisation may have managers alerted to a late or early one |
| `time-logs::create-for` without `billable` | Billable or not [as the organisation set](https://help.zoho.com/portal/en/kb/people/administrator-guide/timesheets/settings/articles/time-logs-settings) |
| `comp-off::create` without `expires` | It expires [as the organisation set](https://help.zoho.com/portal/en/kb/people/administrator-guide/leave/settings/articles/compensatory-off-management) |
| `timesheets::create` | It takes [only time not submitted yet](https://help.zoho.com/portal/en/kb/people/employee-handbook-5-0/timesheet/articles/timesheet-service-for-employees) (left out of a short line). With `submit` it is sent for approval, to an approver only where the organisation set one |
| `timesheets::decide` | An approval is [that of the person's own level](https://www.zoho.com/people/api/timesheet/approve-timesheets.html): later approvers still decide. [Pay may depend on it](https://help.zoho.com/portal/en/kb/people/administrator-guide/timesheets/settings/articles/timesheets-settings) of either decision (left out of a short line). A rejected timesheet, or a time log rejected on its own, has to be sent again |

`time-logs::delete` and `attendance-entries::delete` cannot be undone, and the employer reads both records: their lines say FOR GOOD. `admin-settings::update` would change the rules for everybody in the organisation, which no approval of one call bounds: it is never offered to agents, and refuses. `zoho-people::on-config-change` re-reads the settings when the configuration worker reports a change; agents may not call it.

## Observability

Each invocation is one wide event in the engine's logs (`engine::logs::list` with the call's trace id), with the account, the date format, Zoho's status and, for lists, how many rows could not be read; never a token.

## Proving it without a Zoho account

`live/` has a fake Zoho data centre: the accounts server (sign-in, tokens, who is signed in) and the part of the People API the proof uses, over HTTPS with made-up ids. The fake returns an ID token with its own Accounts host as issuer. It cannot confirm the claims returned by a real account. On the scratch engine with `cron` added:

```sh
pnpm engine --with cron     # state, secrets, storage, http and configuration come with it
# check-public: allow-next-line a reserved test name, nobody's machine
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 2 -subj /CN=zoho.test -addext "subjectAltName=DNS:accounts.zoho.test,DNS:people.zoho.test"
node workers/zoho-people/live/fake-zoho.ts cert.pem key.pem &
NODE_EXTRA_CA_CERTS=cert.pem node --env-file=.env --import ./scripts/engine-check.ts --import ./workers/zoho-people/live/hosts.ts workers/connect/src/index.ts &
pnpm --filter zoho-people dev &
# On the scratch engine console's Accounts page, Zoho's Set up the app: site zoho.test,
# client ID 1000.FAKECLIENT, secret fake-client-secret (connect::clients::set answers that page
# alone).
pnpm call connect::accounts::sign-in '{"service":"zoho-people","account":"work","site":"zoho.test"}'   # open the link
pnpm call zoho-people::attendance::get '{"date":"2026-03-05"}'
pnpm engine stop
```

`live/hosts.ts`, loaded only into the proof's connect, makes names under `zoho.test` reach the fake on this machine and its port. The fake's consent page agrees at once.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Zoho People as a product of the Zoho suite |
| `src/contracts/` | The functions' contracts, by area |
| `src/attendance.ts`, `src/time.ts`, `src/timers.ts`, `src/leave.ts`, `src/requests.ts` | The reads on Zoho's API, and the person's own time |
| `src/attendance-changes.ts`, `src/leave-changes.ts`, `src/request-changes.ts`, `src/timesheets.ts` | The writes that wait for the person's approval |
| `src/held.ts` | What an id in an approved call has to name, read from Zoho before anything changes |
| `src/contracts/asking.ts`, `src/words.ts`, `src/describing.ts` | A contract that asks, its line, and the lines served |
| `src/pages.ts`, `src/web/browser.ts` | The handlers on the web app, through iii's browser worker |
| `src/routes.ts` | The functions that wait for another route |
| `src/owner.ts` | Whose a time log is, and whether it or its day was submitted, read before one is changed |
| `src/employees.ts` | An employee by email, and their leave types |
| `src/people.ts`, `src/answers.ts`, `src/dates.ts` | One request, Zoho's answers with their 18-digit ids kept exact, dates both ways |
| `src/settings.ts` | The settings |
| `tests/` | Every handler against a stand-in for connect, Zoho and the browser |
| `live/` | A fake Zoho data centre for proving it on an engine |
