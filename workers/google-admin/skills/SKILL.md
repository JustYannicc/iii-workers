---
name: google-admin
description: >-
  Administers the Google Workspace an administrator runs: users, groups and members, org units, domains, admin roles, devices, printers, rooms, the audit log, usage reports and data transfers. Use it when a person who administers a Workspace asks who has an account, wants someone added, suspended, signed out or removed, a group changed, a device blocked or restarted, a room added to the directory, or what happened in the audit log.
---

# google-admin

This worker administers a Google Workspace through Google's Admin SDK (Directory, Reports and Data Transfer APIs), as a Google account that administers it. The account is one a person connected by signing in through `connect`, with Google Admin turned on for it; the worker holds no token. Google answers 403 to an account without an admin role, and each call also needs the admin privilege for what it touches.

It needs `connect` running on the same engine. It is off by default: it runs only where someone added it, and only the administrator's account turns it on.

## When to Use

- Looking someone up: `google-admin::users::list` with a Directory search (`name:Ada`, `isSuspended=true`, `isAdmin=true`), or `google-admin::users::get` by address.
- Onboarding: `google-admin::users::create`, then `google-admin::members::add` to groups and `google-admin::users::update` with `orgUnitPath`.
- Offboarding: `google-admin::users::sign-out`, `google-admin::users::update` with `suspended`, then `google-admin::users::delete` (restorable for 20 days with `google-admin::users::undelete`, given the id from `google-admin::users::list` with `show_deleted`). Handing their files to someone comes before that, and an administrator does it in the Admin console.
- A lost phone: `google-admin::mobile-devices::act` with `block`, and `google-admin::users::sign-out`. Wiping it, a new password and turning off two-step verification are for an administrator in the Admin console.
- Who did what: `google-admin::reports::activities` with an `application` such as `login`, `admin` or `drive`.
- A function fails with `ServiceRefused` and 403: the account does not administer the Workspace, or lacks that privilege. Say so; signing in again does not help.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It acts on the administrator's own Workspace, never another customer's.
- No write runs by itself. Each asks the person, who reads every field in one line, so change few things per call. It takes what the thing is called now (`name_now`, `admin_now`, `role_now`, `serial_number_now` and so on): read it first, and name users and groups by address, never by id. `NotWhatWasApproved` means it is otherwise by then: read it again.
- What opens somebody's account or data, gives or takes admin power, or reaches people nobody can list is never done here: it fails with `NotPossible`, whose `instead` says where in the Admin console an administrator does it. Tell the person that; do not look for another way.
- `GroupHoldsRole`: the group gives its members an admin role, or Google does not say. An administrator changes its members.
- An update answers `before`, which undoes it. Deleting a user is permanent after 20 days, deleting anything else at once.
- Users, groups and members come back in this worker's own field names; everything else, and every `changes` given, uses Google's field names from its reference.
- Lists come in pages: pass `next_page_token` back as `page_token` until it is null.
- A user's password never goes in a call: the person gives a new user's on the Connections page under the account, `google-admin::users::create` sends it, and connect forgets it after that request. A `RequestRefused` saying it is not given: ask the person to give it there. Nobody else's password is changed here.
- `google-admin::verification-codes::list` answers a user's backup codes, which sign them in: agents are denied it. An administrator helps a locked-out user in the Admin console.
- Watching for changes is not here: Google delivers a watch to a public HTTPS address the engine does not have. Read again instead.
- Licences, group access settings, billing, support cases, Chrome browsers, endpoint devices, alerts, Vault, seeing security and app settings, SSO, SAML apps and access levels are not built yet. Their functions exist and fail with `NotOffered`, which names the planned route; tell the person, and that the Admin console does it meanwhile.

## Functions

Every function takes `account` (the default account without it); lists take `limit` and `page_token`. _Asks_: runs only once the person approved that call. _Never_: refuses every call.

- Users, their aliases and photos — read: `google-admin::users::photos::get`, `google-admin::users::get`, `google-admin::users::aliases::list`, `google-admin::users::list`; asks: `google-admin::users::aliases::add`, `google-admin::users::create-guest`, `google-admin::users::create`, `google-admin::users::photos::delete`, `google-admin::users::delete`, `google-admin::users::aliases::remove`, `google-admin::users::photos::set`, `google-admin::users::sign-out`, `google-admin::users::undelete`, `google-admin::users::update`; never: `google-admin::users::make-admin`, `google-admin::users::set-sign-in`.
- A user's apps, app passwords, backup codes and two-step verification — read: `google-admin::asps::get`, `google-admin::tokens::get`, `google-admin::asps::list`, `google-admin::tokens::list`, `google-admin::verification-codes::list`; asks: `google-admin::asps::delete`, `google-admin::tokens::delete`; never: `google-admin::verification-codes::generate`, `google-admin::verification-codes::invalidate`, `google-admin::two-step-verification::turn-off`.
- Groups, their aliases and members (add by address; `has` also looks through nested groups) — read: `google-admin::groups::get`, `google-admin::members::get`, `google-admin::members::has`, `google-admin::groups::aliases::list`, `google-admin::groups::list`, `google-admin::members::list`; asks: `google-admin::groups::aliases::add`, `google-admin::members::add`, `google-admin::groups::create`, `google-admin::groups::delete`, `google-admin::groups::aliases::remove`, `google-admin::members::remove`, `google-admin::groups::update`, `google-admin::members::update`.
- Org units, by path such as /Sales — read: `google-admin::org-units::get`, `google-admin::org-units::list`; asks: `google-admin::org-units::create`, `google-admin::org-units::delete`, `google-admin::org-units::update`; never: `google-admin::org-units::move`.
- Domains and domain aliases — read: `google-admin::domains::get`, `google-admin::domain-aliases::get`, `google-admin::domain-aliases::list`, `google-admin::domains::list`; never: `google-admin::domains::create`, `google-admin::domain-aliases::create`, `google-admin::domains::delete`, `google-admin::domain-aliases::delete`, `google-admin::domains::verify`.
- Admin roles, who holds them, and the privileges they are built from — read: `google-admin::roles::get`, `google-admin::role-assignments::get`, `google-admin::privileges::list`, `google-admin::role-assignments::list`, `google-admin::roles::list`; never: `google-admin::roles::create`, `google-admin::role-assignments::create`, `google-admin::roles::delete`, `google-admin::role-assignments::delete`, `google-admin::roles::update`.
- Custom user fields, and the Workspace account itself — read: `google-admin::customer::get`, `google-admin::schemas::get`, `google-admin::schemas::list`; asks: `google-admin::schemas::create`; never: `google-admin::schemas::delete`, `google-admin::customer::update`, `google-admin::schemas::update`.
- ChromeOS devices and commands to them — read: `google-admin::chromeos::count`, `google-admin::chromeos::get`, `google-admin::chromeos::commands::get`, `google-admin::chromeos::list`; asks: `google-admin::chromeos::change-status`, `google-admin::chromeos::issue-command`, `google-admin::chromeos::move`, `google-admin::chromeos::update`; never: `google-admin::chromeos::deprovision`, `google-admin::chromeos::take-over`.
- Mobile devices — read: `google-admin::mobile-devices::get`, `google-admin::mobile-devices::list`; asks: `google-admin::mobile-devices::act`, `google-admin::mobile-devices::delete`; never: `google-admin::mobile-devices::wipe`.
- Printers, printer models and print servers — read: `google-admin::print-servers::get`, `google-admin::printers::get`, `google-admin::print-servers::list`, `google-admin::printers::models`, `google-admin::printers::list`; asks: `google-admin::print-servers::create`, `google-admin::print-servers::create-many`, `google-admin::printers::create`, `google-admin::printers::create-many`, `google-admin::print-servers::delete`, `google-admin::print-servers::delete-many`, `google-admin::printers::delete`, `google-admin::printers::delete-many`, `google-admin::print-servers::update`, `google-admin::printers::update`.
- Buildings, rooms and other bookable resources, room features — read: `google-admin::buildings::get`, `google-admin::calendar-resources::get`, `google-admin::features::get`, `google-admin::buildings::list`, `google-admin::calendar-resources::list`, `google-admin::features::list`; asks: `google-admin::buildings::create`, `google-admin::calendar-resources::create`, `google-admin::features::create`, `google-admin::buildings::delete`, `google-admin::calendar-resources::delete`, `google-admin::features::delete`, `google-admin::features::rename`, `google-admin::buildings::update`, `google-admin::calendar-resources::update`.
- The audit log per application, usage by day — read: `google-admin::reports::customer-usage`, `google-admin::reports::entity-usage`, `google-admin::reports::activities`, `google-admin::reports::user-usage`.
- Data transfers between users — read: `google-admin::transfers::applications::get`, `google-admin::transfers::get`, `google-admin::transfers::applications::list`, `google-admin::transfers::list`; never: `google-admin::transfers::create`.
- Settings, policies and moving data — never: `google-admin::data-export::start`, `google-admin::data-migration::start`, `google-admin::app-access::update`, `google-admin::chrome-policies::update`, `google-admin::recovery::update`, `google-admin::settings::update`.
- Not built yet, failing with `NotOffered` and its planned route: `google-admin::licenses::list`, `google-admin::groups::settings::update`, `google-admin::subscriptions::list`, `google-admin::support::create`, `google-admin::chrome-browsers::list`, `google-admin::endpoint-devices::list`, `google-admin::alerts::list`, `google-admin::vault::matters::list`, `google-admin::settings::list`, `google-admin::sso-profiles::list`, `google-admin::saml-apps::list`, `google-admin::access-levels::list`.
