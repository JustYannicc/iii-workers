---
name: google-admin
description: >-
  Administers the Google Workspace an administrator runs: users, groups and members, org units, domains, admin roles, devices, printers, rooms, the audit log, usage reports and data transfers. Use it when a person who administers a Workspace asks who has an account, wants someone added, suspended, signed out or removed, a group changed, a device wiped, a room booked into the directory, or what happened in the audit log.
---

# google-admin

This worker administers a Google Workspace through Google's Admin SDK (Directory, Reports and Data Transfer APIs), as a Google account that administers it. The account is one a person connected by signing in through `connect`, with Google Admin turned on for it; the worker holds no token. Google answers 403 to an account without an admin role, and each call also needs the admin privilege for what it touches.

It needs `connect` running on the same engine. It is off by default: it runs only where someone added it, and only the administrator's account turns it on.

## When to Use

- Looking someone up: `google-admin::users::list` with a Directory search (`name:Ada`, `isSuspended=true`, `isAdmin=true`), or `google-admin::users::get` by address.
- Onboarding: `google-admin::users::create`, then `google-admin::members::add` to groups and `google-admin::users::update` with `orgUnitPath`.
- Offboarding: `google-admin::users::sign-out`, `google-admin::users::update` with `suspended`, `google-admin::transfers::create` to hand their files to someone, then `google-admin::users::delete` (restorable for 20 days with `google-admin::users::undelete`, given the id from `google-admin::users::list` with `show_deleted`).
- A lost phone: `google-admin::mobile-devices::act` with `admin_account_wipe`, or `google-admin::two-step-verification::turn-off` for a user who lost their second step.
- Who did what: `google-admin::reports::activities` with an `application` such as `login`, `admin` or `drive`.
- A function fails with `ServiceRefused` and 403: the account does not administer the Workspace, or lacks that privilege. Say so; signing in again does not help.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries.

## Boundaries

- It acts on the administrator's own Workspace, never another customer's.
- Every write changes the Workspace for everyone in it; each needs a person's approval. Deleting a user is permanent after 20 days, deprovisioning a ChromeOS device needs a wipe before it enrolls again, and a remote wipe erases the phone.
- Users, groups and members come back in this worker's own field names; everything else, and every `changes` given, uses Google's field names from its reference.
- Lists come in pages: pass `next_page_token` back as `page_token` until it is null.
- A user's password never goes in a call: the person gives it on connect's Accounts page under the account, `google-admin::users::create` sends it, and `google-admin::users::update` sends it with `set_password`. Connect forgets it after that request. A `RequestRefused` saying it is not given: ask the person to give it there.
- `google-admin::verification-codes::list` answers a user's backup codes, which sign them in: agents are denied it. To help a locked-out user, `google-admin::verification-codes::generate` makes new codes, and an administrator reads them in the Admin console.
- Watching for changes is not here: Google delivers a watch to a public HTTPS address the engine does not have. Read again instead.
- Licences, group access settings, domain verification, billing, recovery settings, support cases, Chrome policies and browsers, endpoint devices, alerts, organization export, data migration, Vault, security and app settings, SSO, third-party app access, SAML apps and access levels are not built yet. Their functions exist and fail with `NotOffered`, which names the planned route; tell the person, and that the Admin console does it meanwhile.

## Functions

Every function takes `account` (the default account without it); lists take `limit` and `page_token`.

- Users: find, read, add, change (name, address, password, org unit, suspension), delete and restore, make admin, sign out, add a guest: `google-admin::users::list`, `google-admin::users::get`, `google-admin::users::create`, `google-admin::users::update`, `google-admin::users::delete`, `google-admin::users::undelete`, `google-admin::users::make-admin`, `google-admin::users::sign-out`, `google-admin::users::create-guest`.
- A user's aliases and photo (photo as base64): `google-admin::users::aliases::list`, `google-admin::users::aliases::add`, `google-admin::users::aliases::remove`, `google-admin::users::photos::get`, `google-admin::users::photos::set`, `google-admin::users::photos::delete`.
- A user's sign-in security: app access, app passwords, backup codes, two-step: `google-admin::tokens::list`, `google-admin::tokens::get`, `google-admin::tokens::delete`, `google-admin::asps::list`, `google-admin::asps::get`, `google-admin::asps::delete`, `google-admin::verification-codes::list`, `google-admin::verification-codes::generate`, `google-admin::verification-codes::invalidate`, `google-admin::two-step-verification::turn-off`.
- Groups and their aliases: `google-admin::groups::list`, `google-admin::groups::get`, `google-admin::groups::create`, `google-admin::groups::update`, `google-admin::groups::delete`, `google-admin::groups::aliases::list`, `google-admin::groups::aliases::add`, `google-admin::groups::aliases::remove`.
- Members: list, read, check (also through nested groups), add by address, change role or mail delivery, remove: `google-admin::members::list`, `google-admin::members::get`, `google-admin::members::has`, `google-admin::members::add`, `google-admin::members::update`, `google-admin::members::remove`.
- Org units, by path such as /Sales or id:…: `google-admin::org-units::list`, `google-admin::org-units::get`, `google-admin::org-units::create`, `google-admin::org-units::update`, `google-admin::org-units::delete`.
- Domains and domain aliases: `google-admin::domains::list`, `google-admin::domains::get`, `google-admin::domains::create`, `google-admin::domains::delete`, `google-admin::domain-aliases::list`, `google-admin::domain-aliases::get`, `google-admin::domain-aliases::create`, `google-admin::domain-aliases::delete`.
- Admin roles, who holds them, and the privileges they are built from: `google-admin::roles::list`, `google-admin::roles::get`, `google-admin::roles::create`, `google-admin::roles::update`, `google-admin::roles::delete`, `google-admin::role-assignments::list`, `google-admin::role-assignments::get`, `google-admin::role-assignments::create`, `google-admin::role-assignments::delete`, `google-admin::privileges::list`.
- Custom user fields, and the Workspace account itself: `google-admin::schemas::list`, `google-admin::schemas::get`, `google-admin::schemas::create`, `google-admin::schemas::update`, `google-admin::schemas::delete`, `google-admin::customer::get`, `google-admin::customer::update`.
- ChromeOS devices: find, annotate, move, disable or deprovision (needs `deprovision_reason`), count, send commands and read their outcome: `google-admin::chromeos::list`, `google-admin::chromeos::get`, `google-admin::chromeos::update`, `google-admin::chromeos::move`, `google-admin::chromeos::change-status`, `google-admin::chromeos::count`, `google-admin::chromeos::issue-command`, `google-admin::chromeos::commands::get`.
- Mobile devices: find, approve, block, wipe, remove: `google-admin::mobile-devices::list`, `google-admin::mobile-devices::get`, `google-admin::mobile-devices::act`, `google-admin::mobile-devices::delete`.
- Printers, printer models and print servers: `google-admin::printers::list`, `google-admin::printers::get`, `google-admin::printers::create`, `google-admin::printers::create-many`, `google-admin::printers::update`, `google-admin::printers::delete`, `google-admin::printers::delete-many`, `google-admin::printers::models`, `google-admin::print-servers::list`, `google-admin::print-servers::get`, `google-admin::print-servers::create`, `google-admin::print-servers::create-many`, `google-admin::print-servers::update`, `google-admin::print-servers::delete`, `google-admin::print-servers::delete-many`.
- Buildings, rooms and other bookable resources, room features: `google-admin::buildings::list`, `google-admin::buildings::get`, `google-admin::buildings::create`, `google-admin::buildings::update`, `google-admin::buildings::delete`, `google-admin::calendar-resources::list`, `google-admin::calendar-resources::get`, `google-admin::calendar-resources::create`, `google-admin::calendar-resources::update`, `google-admin::calendar-resources::delete`, `google-admin::features::list`, `google-admin::features::get`, `google-admin::features::create`, `google-admin::features::rename`, `google-admin::features::delete`.
- The audit log per application, usage by day: `google-admin::reports::activities`, `google-admin::reports::customer-usage`, `google-admin::reports::user-usage`, `google-admin::reports::entity-usage`.
- Data transfers between users: `google-admin::transfers::applications::list`, `google-admin::transfers::applications::get`, `google-admin::transfers::create`, `google-admin::transfers::list`, `google-admin::transfers::get`.
- Not built yet, failing with `NotOffered` and its planned route (inputs as they will be): `google-admin::licenses::list`, `google-admin::groups::settings::update`, `google-admin::domains::verify`, `google-admin::subscriptions::list`, `google-admin::recovery::update`, `google-admin::support::create`, `google-admin::chrome-policies::update`, `google-admin::chrome-browsers::list`, `google-admin::endpoint-devices::list`, `google-admin::alerts::list`, `google-admin::data-export::start`, `google-admin::data-migration::start`, `google-admin::vault::matters::list`, `google-admin::settings::list`, `google-admin::settings::update`, `google-admin::sso-profiles::list`, `google-admin::app-access::update`, `google-admin::saml-apps::list`, `google-admin::access-levels::list`.
