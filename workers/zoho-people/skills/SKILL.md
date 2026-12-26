---
name: zoho-people
description: >-
  A person's attendance, time logs against jobs and projects, timesheets, leave and holidays in Zoho People, read and written as them through a Zoho account connected with the connect worker. Use it to reconstruct or correct a workday, log time, check or apply for leave, or read a Zoho People page the API does not cover.
---

# zoho-people

This worker turns Zoho People into functions. Each one acts as one Zoho account that a person connected through `connect` by signing in at their own Zoho data centre (zoho.com, zoho.eu, zoho.in and the others); the worker holds no token. Accounts can have names such as `work`; every function takes that name as `account` and uses the default account without it. Unless `employee` names someone else by email, everything is about the person the account signed in as.

Days are always ISO dates (2026-03-05), times of day HH:MM, and times YYYY-MM-DDTHH:MM in the person's own time zone in Zoho; hours are decimals (7.75). Zoho itself speaks the organisation's date format; the worker converts, and its `date_format` setting must match the organisation's (dd-MMM-yyyy unless an admin changed it).

For what Zoho's API does not show, the worker reads Zoho People's own web pages through iii's browser worker, in a profile the person signed in to once. It needs `connect` and, for pages, `browser` on the same engine.

## When to Use

- Reconstructing a workday: `zoho-people::attendance::get` for the day's punches and hours, `zoho-people::time-logs::list` for what was logged, `zoho-people::leave::list` and `zoho-people::holidays::list` for why a day is empty.
- Checking a period: `zoho-people::attendance::list` gives each day's status, hours, overtime and shortfall.
- Correcting attendance: `zoho-people::attendance::regularize` for a past day (it goes to the approver, or may count at once where the organisation set none); `zoho-people::attendance-entries::create`, `::update` and `::delete` where the person's role may edit entries (attendance admins). An entry added for another employee needs `time_zone`, the one its times are in: ask when nobody said it.
- Logging time: `zoho-people::jobs::list` for the job id, then `zoho-people::time-logs::create`, or `zoho-people::timers::start` to run a timer and `zoho-people::timers::pause` to stop it; `zoho-people::timesheets::create` with `submit` to send a period for approval.
- A manager's timesheet decision: `zoho-people::timesheets::decide`.
- Leave: `zoho-people::leave::balance` for what is left and each type's id, then `zoho-people::leave::create`; `zoho-people::leave::cancel` to withdraw. Any cancelled request may first wait for the approver to agree: look at its status after.
- Other requests, which go to the approver or may count at once where the organisation set none: working from home (`zoho-people::remote-work::create`), on duty away (`zoho-people::duty-requests::create`), an hourly permission (`zoho-people::permissions::create`), compensatory off for a day worked (`zoho-people::comp-off::create`), a leave grant (`zoho-people::leave-grants::create`). On-duty and permission requests are cancelled with the `form_id` their list gives.
- Something the API does not give (approvals inbox, audit history, reports, team views): `zoho-people::pages::read` with the page's address after `zp#`.
- For `AccountNotFound`, direct the person to Connections → Zoho People to sign in at their own data centre. For `SignInRequired`, direct the person to their existing account in Connections. For `WebSignInRequired`, ask them to sign in once through `zoho-people::pages::sign-in`.

## Boundaries

- It cannot connect an account or sign in for anyone. The browser tab that `zoho-people::pages::sign-in` opens is only for an existing connection. Never ask for a password or token in a chat.
- The person's own time runs without asking: `zoho-people::time-logs::create` and `::update`, and the timers. `zoho-people::pages::sign-in` does too, since only the person can finish it. Every other write goes to an approver, a colleague or the employer's record, and runs only once the person approved exactly that call; without it, it fails with `NeedsPersonApproval`.
- What the person approves is read out by name, so those calls take the names and days that go with an id (`type_name`, `job_name`, `from`, `to`, `employee_name` when it is not the person's own), as the lists give them; a permission's `type_name` comes from `zoho-people::permissions::types`, by the `type_id` in the list. When Zoho has it otherwise they fail with `NotWhatWasApproved` and change nothing: list again and ask anew. A call too long for the 256 characters the person is shown is refused: name less at once.
- Zoho applies its own rules: future days, weekends, holidays, more than the attendance hours, a role without the right to edit entries. Its refusal comes back as `ServiceRefused` with its status and code, not Zoho's words; do not retry it unchanged.
- Time logs are read at most 31 days at a time.
- Changing or deleting time logs, and pausing or resuming a timer, act only on the person's own: another's id fails with `NotTheirTime` and changes nothing. `::update` keeps the day, job, length, billing, work item and description where the call leaves them out, and hands back what they were in `before`; a location or comments on the log may be lost, with `::update-for` too. Time that is waiting for approval or approved is left alone by `::update`, `::delete` and the timers (`AlreadySubmitted`), and none is logged, moved or started on a day in such a timesheet. To delete submitted time, `zoho-people::timesheets::delete` takes its timesheet away first, once the person approves; then list whether the time is still there. A time log a timer made keeps its day and length. To change submitted time, and for another employee's time, use `zoho-people::time-logs::update-for` and `::create-for`, which the person approves; for the person's own, give their address as `employee`.
- Some things Zoho's API cannot do have functions that fail with `NeedsAnotherRoute`, naming the route that will do them: breaks, approving leave or regularization, withdrawing a timesheet, cancelling some days of a leave, organisation settings. On that failure, tell the person to do it in Zoho People's web app; `zoho-people::pages::read` shows what waits on the approvals page.
- A write refuses a call with a field it does not take ("it takes no field …") and changes nothing: correct the name and call again.
- Only Zoho People: other Zoho products (Mail, CRM, Projects) are not reached by it.

## Functions

- `zoho-people::attendance::get` — one day: status, first in, last out, hours, breaks and every check-in and check-out.
- `zoho-people::attendance::list` — day by day over a range, with overtime, shortfall and shift.
- `zoho-people::attendance-entries::list` — the entries over a range, with the ids the entry functions take.
- `zoho-people::attendance-entries::create` — add a punch pair for any day, past days included (attendance admins).
- `zoho-people::attendance-entries::update` — change one entry's check-in, check-out or notes; a time left out stays, but an old note may be lost: ask the person for it and give it again.
- `zoho-people::attendance-entries::delete` — remove one entry, for good; give its times as the list has them.
- `zoho-people::attendance::check-in`, `zoho-people::attendance::check-out` — punch now; through the web app's button when Zoho refuses the person's role through its API.
- `zoho-people::attendance::regularize` — ask for a past day to be corrected to given times.
- `zoho-people::attendance::break-start` — start a break now (refuses until its route is built).
- `zoho-people::attendance::break-end` — end the running break (refuses until its route is built).
- `zoho-people::time-logs::list` — time logged against jobs, at most 31 days at a time.
- `zoho-people::time-logs::create` — log time against a job, as hours or a range of the day.
- `zoho-people::time-logs::update` — change a time log of the person's own that is not submitted.
- `zoho-people::time-logs::create-for`, `zoho-people::time-logs::update-for` — the same for another employee, or for submitted time, once the person approves the call.
- `zoho-people::time-logs::delete` — remove the person's own time logs that are not submitted, for good, two or three at a time; give each one's day, job name and hours.
- `zoho-people::timers::get` — the timer running now, if any.
- `zoho-people::timers::start` — start a timer on a job.
- `zoho-people::timers::pause` — pause a running timer, which is how Zoho stops one.
- `zoho-people::timers::resume` — run a paused timer again.
- `zoho-people::jobs::list`, `zoho-people::projects::list`, `zoho-people::clients::list` — what time is logged against.
- `zoho-people::timesheets::list`, `zoho-people::timesheets::create` — logged time put together for approval.
- `zoho-people::timesheets::decide` — approve or reject a timesheet sent to the person.
- `zoho-people::timesheets::delete` — delete a timesheet for good, a submitted or approved one too.
- `zoho-people::timesheets::withdraw` — take a timesheet back from approval (refuses until its route is built).
- `zoho-people::leave::list`, `zoho-people::leave::balance` — leave requests over a range, and what is left of each type.
- `zoho-people::leave::create`, `zoho-people::leave::cancel` — apply for leave, cancel a request.
- `zoho-people::leave::cancel-days` — cancel some days of a leave (refuses until its route is built).
- `zoho-people::approvals::decide` — approve or reject a leave, regularization, permission, comp-off or grant request (refuses until its route is built).
- `zoho-people::holidays::list` — the organisation's holidays over a range.
- `zoho-people::remote-work::list` — work-from-home requests over at most 31 days.
- `zoho-people::remote-work::create` — ask to work from home over a range.
- `zoho-people::remote-work::cancel` — cancel a work-from-home request.
- `zoho-people::duty-requests::types` — the organisation's on-duty types and how they may be taken.
- `zoho-people::duty-requests::list` — on-duty requests over a range, with the form id cancelling needs.
- `zoho-people::duty-requests::create` — ask to be on duty (On Duty in Zoho People) away from the office, by part of a day or by the hour.
- `zoho-people::duty-requests::cancel` — cancel an on-duty request.
- `zoho-people::permissions::types` — the hourly permissions the person may take.
- `zoho-people::permissions::list` — hourly-permission requests over a range.
- `zoho-people::permissions::create` — apply for an hourly permission within a day.
- `zoho-people::permissions::cancel` — cancel an hourly-permission request, by its day and times.
- `zoho-people::comp-off::list` — compensatory-off requests and what is left of each.
- `zoho-people::comp-off::create` — ask for compensatory off for a day worked.
- `zoho-people::comp-off::cancel` — cancel a compensatory-off request.
- `zoho-people::leave-grants::list` — leave-grant requests.
- `zoho-people::leave-grants::create` — ask for extra leave of a grant type.
- `zoho-people::leave-grants::cancel` — cancel a leave-grant request.
- `zoho-people::employees::get` — an employee's record: id, department, title, manager.
- `zoho-people::admin-settings::update` — change an organisation setting, for an administrator (refuses until its route is built).
- `zoho-people::pages::read` — a page of the web app as the person sees it, as text.
- `zoho-people::pages::sign-in` — open the web app in the browser worker and wait for the person to sign in there once.
