# google-admin

A Google Workspace's administration as functions on the engine, for the Google account that administers it, connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): users, groups and members, org units, domains, admin roles, custom user fields, sign-in security, the Workspace account itself, ChromeOS and mobile devices, printers, rooms and buildings, the audit log and usage reports, and data transfers. Every function goes through Google's Admin SDK (Directory, Reports and Data Transfer APIs).

Google Admin is a service of the Google suite, and it is **off by default**: the worker runs only where someone adds it, and the Connections page leaves **Google Admin** unticked (`opt_in`), so a Google sign-in asks for its scopes only when a person ticks it. Google gives those scopes only to a Workspace administrator, so tick it for that one account. The worker holds no token and has no settings.

iii has no layer for a Workspace directory (no stock worker manages users or groups), so this is a service of its own.

## Install

```sh
iii call compose::add worker=google-admin worker=connect
```

## Quickstart

With the Workspace administrator's Google account connected and Google Admin turned on for it (see Configuration):

```sh
iii call google-admin::users::list query='name:Ada' limit=10
# { "users": [ { "id": "…", "email": "ada@example.com", "name": "Ada Lovelace", "is_admin": false, "suspended": false,
#   "org_unit": "/Sales", "created_at": "…", "last_login_at": "…" } ], "next_page_token": null }

iii call google-admin::members::add group=sales@example.com member=ada@example.com
# { "id": "…", "email": "ada@example.com", "role": "MEMBER", "type": "USER", "status": "ACTIVE", "delivery_settings": "ALL_MAIL" }
```

## Configuration

No settings.

### Connect an account

Whoever runs the engine has set up the Google OAuth app ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) with the **Admin SDK API** enabled; it carries the Directory, Reports and Data Transfer APIs. Then the administrator opens the Connections page in iii's console and, on their Google account, presses **Turn on Google Admin**, or:

```sh
pnpm call connect::accounts::sign-in '{"service":"google-admin","account":"<the admin account>"}'
```

Scopes it asks for, each the narrowest Google lists for that resource's reads and writes. An account that turned Admin on before this list grew signs in again.

| Scope (`https://www.googleapis.com/auth/…`) | For |
| --- | --- |
| `admin.directory.user` | users, their aliases and photos |
| `admin.directory.user.security` | signing users out, app access (tokens), app-specific passwords, backup codes, two-step verification |
| `admin.directory.group` | groups, their aliases and members |
| `admin.directory.orgunit` | org units |
| `admin.directory.domain` | domains and domain aliases |
| `admin.directory.rolemanagement` | admin roles, role assignments, privileges |
| `admin.directory.userschema` | custom user fields |
| `admin.directory.customer` | the Workspace account; the printer functions read its id first, so an admin who manages printers also needs to read the account |
| `admin.directory.device.chromeos` | ChromeOS devices and their commands |
| `admin.directory.device.mobile` | mobile devices (`device.mobile.action` would not cover removing one) |
| `admin.chrome.printers` | printers, print servers, printer models |
| `admin.directory.resource.calendar` | buildings, rooms and other bookable resources, their features |
| `admin.reports.audit.readonly` | the audit log |
| `admin.reports.usage.readonly` | usage reports |
| `admin.datatransfer` | data transfers |

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. Its own parameters are snake_case (`page_token`, `org_unit_id`). Users, groups and members come back in this worker's own shape (`email`, `is_admin`, `last_login_at`), as do photos (base64 `data`), aliases and backup codes (plain lists), privileges (flattened, each with its `parent`) and the few answers Google gives no shape of its own. Everything else comes back in Google's field names, as its reference documents them, and a `changes`, `user`, `printer` or other resource object a caller gives uses Google's field names too. A list hands back `next_page_token` when there is another page.

| Function | Reads or writes | Does |
| --- | --- | --- |
| `google-admin::users::aliases::add` | writes | Adds an alias to a user: another address that delivers to them. |
| `google-admin::users::create-guest` | writes | Creates a guest user for someone outside the Workspace, by their own email address. |
| `google-admin::users::create` | writes | Creates a user in the Workspace the account administers, with a first password: the one the person gives on connect's Connections page under the account (8 to 100 characters), which connect puts in this request and forgets after it. Until it is given it fails with RequestRefused saying so. |
| `google-admin::users::photos::delete` | writes | Removes a user's photo. |
| `google-admin::users::delete` | writes | Deletes a user. For 20 days users::undelete can bring them back; after that it is permanent. |
| `google-admin::users::photos::get` | reads | Reads a user's photo, as Google keeps it (96x96). |
| `google-admin::users::get` | reads | Reads one user of the Workspace the account administers, by id or email address. |
| `google-admin::users::aliases::list` | reads | Lists a user's aliases: other addresses that deliver to them. |
| `google-admin::users::list` | reads | Lists the users of the Workspace the account administers, by first name, optionally matching a Directory search such as name:Ada or isSuspended=true. |
| `google-admin::users::make-admin` | writes | Makes a user a super administrator of the Workspace, or takes that away. |
| `google-admin::users::aliases::remove` | writes | Removes an alias from a user; mail to it stops arriving. |
| `google-admin::users::photos::set` | writes | Sets a user's photo from a JPEG, PNG, GIF, BMP or TIFF image given as base64. |
| `google-admin::users::sign-out` | writes | Signs a user out of every web and device session and resets their sign-in cookies. |
| `google-admin::users::undelete` | writes | Restores a user deleted in the last 20 days, by the id users::list with show_deleted gives. |
| `google-admin::users::update` | writes | Changes a user: name, primary address, password, org unit, suspension, recovery details or custom fields. Fields left out stay as they are. A new password is the one the person gives on connect's Connections page under the account, sent with set_password and forgotten after. |
| `google-admin::groups::aliases::add` | writes | Adds an alias to a group: another address that delivers to it. |
| `google-admin::groups::create` | writes | Creates a group with its own email address. |
| `google-admin::groups::delete` | writes | Deletes a group. Its members stay; the group's address stops. |
| `google-admin::groups::get` | reads | Reads one group of the Workspace the account administers, by id or email address. |
| `google-admin::groups::aliases::list` | reads | Lists a group's aliases: other addresses that deliver to it. |
| `google-admin::groups::list` | reads | Lists the groups of the Workspace the account administers, or the groups one user belongs to. |
| `google-admin::groups::aliases::remove` | writes | Removes an alias from a group; mail to it stops arriving. |
| `google-admin::groups::update` | writes | Changes a group's address, name or description. Fields left out stay as they are. |
| `google-admin::members::add` | writes | Adds a user or a group to a group, as member unless given. |
| `google-admin::members::get` | reads | Reads one direct member of a group: their role and status. |
| `google-admin::members::has` | reads | Says whether a user is in a group, directly or through a group inside it. |
| `google-admin::members::list` | reads | Lists the members of one group: who, their role in it, and whether they are a user or a group. |
| `google-admin::members::remove` | writes | Removes a member from a group. |
| `google-admin::members::update` | writes | Changes a member's role in a group, or how they receive its mail. |
| `google-admin::org-units::create` | writes | Creates an org unit under a parent. |
| `google-admin::org-units::delete` | writes | Deletes an empty org unit. Google refuses while users or devices are in it. |
| `google-admin::org-units::get` | reads | Reads one org unit by path or id. |
| `google-admin::org-units::list` | reads | Lists the org units of the Workspace: under one unit, or all of them. |
| `google-admin::org-units::update` | writes | Renames an org unit, changes its description, or moves it under another parent. |
| `google-admin::domains::create` | writes | Adds a secondary domain to the Workspace; it works once its owner verifies it. |
| `google-admin::domains::delete` | writes | Removes a secondary domain from the Workspace. |
| `google-admin::domains::get` | reads | Reads one domain: verified or not, primary or not, its aliases. |
| `google-admin::domains::list` | reads | Lists the Workspace's domains, primary and secondary. |
| `google-admin::domain-aliases::create` | writes | Adds a domain alias: another domain whose addresses deliver to the parent domain's users. |
| `google-admin::domain-aliases::delete` | writes | Removes a domain alias. |
| `google-admin::domain-aliases::get` | reads | Reads one domain alias. |
| `google-admin::domain-aliases::list` | reads | Lists the Workspace's domain aliases, or one domain's. |
| `google-admin::roles::create` | writes | Creates a custom admin role from privileges. |
| `google-admin::roles::delete` | writes | Deletes a custom admin role. |
| `google-admin::roles::get` | reads | Reads one admin role and its privileges. |
| `google-admin::roles::list` | reads | Lists the Workspace's admin roles, built-in and custom. |
| `google-admin::roles::update` | writes | Changes a custom role's name, description or privileges (privileges given replace the old). |
| `google-admin::role-assignments::create` | writes | Gives a user or group an admin role, across the Workspace or in one org unit. |
| `google-admin::role-assignments::delete` | writes | Takes an admin role away: deletes the assignment. |
| `google-admin::role-assignments::get` | reads | Reads one role assignment. |
| `google-admin::role-assignments::list` | reads | Lists who holds which admin role: all assignments, one user's, or one role's. |
| `google-admin::privileges::list` | reads | Lists every privilege an admin role can be built from. |
| `google-admin::schemas::create` | writes | Creates a custom user schema: fields every user can then carry. |
| `google-admin::schemas::delete` | writes | Deletes a custom user schema and the values users had in it. |
| `google-admin::schemas::get` | reads | Reads one custom user schema. |
| `google-admin::schemas::list` | reads | Lists the Workspace's custom user schemas and their fields. |
| `google-admin::schemas::update` | writes | Changes a custom user schema's display name or fields (fields given replace the old). |
| `google-admin::tokens::delete` | writes | Revokes one app's access to a user's account. |
| `google-admin::tokens::get` | reads | Reads one app's access to a user's account. |
| `google-admin::tokens::list` | reads | Lists the apps a user has let into their account, with the scopes each holds. |
| `google-admin::asps::delete` | writes | Revokes one of a user's app-specific passwords. |
| `google-admin::asps::get` | reads | Reads one of a user's app-specific passwords. |
| `google-admin::asps::list` | reads | Lists a user's app-specific passwords (not the passwords themselves). |
| `google-admin::verification-codes::generate` | writes | Makes a new set of backup verification codes for a user; the old ones stop working. |
| `google-admin::verification-codes::invalidate` | writes | Makes every backup verification code of a user stop working. |
| `google-admin::verification-codes::list` | reads | Lists a user's unused backup verification codes: each signs them in once in place of a second step. The codes are credentials: this is for an administrator handing them to a user who is locked out, never for an agent, and agent-guard denies it to agents. |
| `google-admin::two-step-verification::turn-off` | writes | Turns off two-step verification for a user, such as one who lost their phone. |
| `google-admin::customer::get` | reads | Reads the Workspace account the account administers: its id, primary domain, contact details and address. |
| `google-admin::customer::update` | writes | Changes the Workspace account's secondary contact address, language, phone number or postal address. Fields left out stay as they are. |
| `google-admin::chromeos::change-status` | writes | Disables, re-enables or deprovisions up to 50 ChromeOS devices. A deprovisioned device must be wiped before it enrolls again. |
| `google-admin::chromeos::count` | reads | Counts the ChromeOS devices matching a device search, or under one org unit. |
| `google-admin::chromeos::get` | reads | Reads one ChromeOS device. |
| `google-admin::chromeos::commands::get` | reads | Reads a command sent to a ChromeOS device: its state and result. |
| `google-admin::chromeos::issue-command` | writes | Sends a ChromeOS device a command: reboot, screenshot, set volume, wipe users, powerwash, remote desktop, logs. Read its outcome with chromeos::commands::get. |
| `google-admin::chromeos::list` | reads | Lists the Workspace's ChromeOS devices, optionally matching a device search or under one org unit. |
| `google-admin::chromeos::move` | writes | Moves up to 50 ChromeOS devices into one org unit. |
| `google-admin::chromeos::update` | writes | Changes a ChromeOS device's annotations (user, location, asset id, notes) or moves it to an org unit. |
| `google-admin::mobile-devices::act` | writes | Approves or blocks a mobile device, wipes the work account from it or wipes it whole, or cancels a wipe. |
| `google-admin::mobile-devices::delete` | writes | Removes a mobile device from the Workspace's list; it syncs again unless blocked. |
| `google-admin::mobile-devices::get` | reads | Reads one mobile device. |
| `google-admin::mobile-devices::list` | reads | Lists the mobile devices syncing with the Workspace, optionally matching a device search. |
| `google-admin::printers::create` | writes | Adds a printer for ChromeOS devices and users. |
| `google-admin::printers::create-many` | writes | Adds up to 50 printers at once; each that fails is listed with why. |
| `google-admin::printers::delete` | writes | Removes a printer. |
| `google-admin::printers::delete-many` | writes | Removes up to 100 printers at once; each that fails is listed with why. |
| `google-admin::printers::get` | reads | Reads one printer's configuration. |
| `google-admin::printers::models` | reads | Lists the printer models ChromeOS can be set up with. |
| `google-admin::printers::list` | reads | Lists the Workspace's printers, optionally of one org unit or matching a filter. |
| `google-admin::printers::update` | writes | Changes a printer's name, description, address or model. Fields left out stay as they are. |
| `google-admin::print-servers::create` | writes | Adds a print server. |
| `google-admin::print-servers::create-many` | writes | Adds up to 50 print servers at once; each that fails is listed with why. |
| `google-admin::print-servers::delete` | writes | Removes a print server. |
| `google-admin::print-servers::delete-many` | writes | Removes up to 100 print servers at once; each that fails is listed with why. |
| `google-admin::print-servers::get` | reads | Reads one print server's configuration. |
| `google-admin::print-servers::list` | reads | Lists the Workspace's print servers, optionally of one org unit or matching a filter. |
| `google-admin::print-servers::update` | writes | Changes a print server's name, description or address. Fields left out stay as they are. |
| `google-admin::buildings::create` | writes | Adds a building, with its floors, address or coordinates. |
| `google-admin::buildings::delete` | writes | Removes a building. |
| `google-admin::buildings::get` | reads | Reads one building: its name, floors, address and coordinates. |
| `google-admin::buildings::list` | reads | Lists the Workspace's buildings. |
| `google-admin::buildings::update` | writes | Changes a building's name, description, floors, address or coordinates. Fields left out stay as they are. |
| `google-admin::calendar-resources::create` | writes | Adds a room or other bookable resource. |
| `google-admin::calendar-resources::delete` | writes | Removes a room or other bookable resource. |
| `google-admin::calendar-resources::get` | reads | Reads one room or other bookable resource, with its calendar address. |
| `google-admin::calendar-resources::list` | reads | Lists the Workspace's rooms and other bookable resources, optionally matching a search. |
| `google-admin::calendar-resources::update` | writes | Changes a bookable resource's name, building, floor, capacity, features or descriptions. Fields left out stay as they are. |
| `google-admin::features::create` | writes | Adds a feature rooms can have. |
| `google-admin::features::delete` | writes | Removes a room feature. |
| `google-admin::features::get` | reads | Reads one room feature. |
| `google-admin::features::list` | reads | Lists the features rooms can have. |
| `google-admin::features::rename` | writes | Renames a room feature; the rooms that have it keep it. |
| `google-admin::reports::customer-usage` | reads | Reads the Workspace's usage figures for one day, across its applications. |
| `google-admin::reports::entity-usage` | reads | Reads usage figures of entities other than users, such as communities, for one day. |
| `google-admin::reports::activities` | reads | Reads the audit log of one application (admin, login, drive, gmail, groups, token and more): who did what, when, from where. |
| `google-admin::reports::user-usage` | reads | Reads usage figures per user for one day, such as mail sent or Drive files made. |
| `google-admin::transfers::create` | writes | Transfers ownership of one user's data in the applications given (such as Drive files and calendars) to another user, such as before deleting the first. |
| `google-admin::transfers::applications::get` | reads | Reads one application whose data can be transferred, with its choices. |
| `google-admin::transfers::get` | reads | Reads one data transfer and how far it got. |
| `google-admin::transfers::applications::list` | reads | Lists the applications whose data can be transferred between users, with the choices each takes. |
| `google-admin::transfers::list` | reads | Lists data transfers, optionally from or to one user or by status. |

```sh
pnpm --filter connect dev
pnpm --filter google-admin dev
pnpm call google-admin::users::list '{"query":"isSuspended=true"}'
pnpm call google-admin::members::add '{"group":"sales@example.com","member":"ada@example.com"}'
pnpm call google-admin::reports::activities '{"application":"login","event":"login_failure"}'
```

## What is not here

Signalbox's Google Admin app had 139 tools generated from these APIs. 120 are functions here. 14 are covered by one: Google's full-replace `update` twins of the `patch` methods (users, photos, groups, members, org units, roles, schemas, the customer, ChromeOS devices, buildings, calendar resources, features) are what the `update` functions do with fields left out kept, feature `patch` is `features::rename`, and ChromeOS `action`, which Google deprecated, is `chromeos::change-status`. Five are not here: watching users, a user's aliases or the audit log, and stopping such a watch on either API. Google delivers a watch by calling a public HTTPS address, which the engine does not have; read `reports::activities` or `users::list` instead.

Much of what the Admin console does has no place in these three APIs. Each such capability has its function already, under the name and with the input and output it will keep, so a caller's code does not change when its route lands; it fails with `NotOffered` (`capability`, `route`, `why: "not_in_api"`), naming what is missing and the route planned, and sends nothing, so the gap is never silent. Another Google API means a service of its own in connect, with its own scope (Chrome browsers only a scope added here), so the administrator signs in again when it lands. The `browser` route needs the administrator signed in to admin.google.com in the browser worker's profile; nothing here signs in to anything.

| Function | Reads or writes | Capability | Planned route |
| --- | --- | --- | --- |
| `google-admin::licenses::list` | reads | seeing which Workspace licences each user holds | Google's Enterprise License Manager API (licensing.googleapis.com, scope apps.licensing), as a service of its own in connect |
| `google-admin::groups::settings::update` | writes | a group's access settings: who can join, post and see members, and moderation | Google's Groups Settings API (www.googleapis.com/groups/v1, scope apps.groups.settings), as a service of its own in connect |
| `google-admin::domains::verify` | writes | verifying that the Workspace owns a domain | Google's Site Verification API (www.googleapis.com/siteVerification/v1, scope siteverification), as a service of its own in connect |
| `google-admin::subscriptions::list` | reads | the Workspace's subscriptions and billing (the Reseller API serves resellers only) | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::recovery::update` | writes | super admin account recovery settings | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::support::create` | writes | opening a support case with Google | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::chrome-policies::update` | writes | Chrome policies for users, browsers and devices in an org unit | Google's Chrome Policy API (chromepolicy.googleapis.com, scope chrome.management.policy), as a service of its own in connect |
| `google-admin::chrome-browsers::list` | reads | the Chrome browsers the Workspace manages, which only the Directory API's v1.1beta1 has | the Directory API's v1.1beta1 chromebrowsers on admin.googleapis.com, this service's own origin, once scope admin.directory.device.chromebrowsers.readonly is added here |
| `google-admin::endpoint-devices::list` | reads | company-owned devices, and Windows, Mac and Linux endpoints (Android and iOS: google-admin::mobile-devices::list) | Google's Cloud Identity Devices API (cloudidentity.googleapis.com, scope cloud-identity.devices.readonly), as a service of its own in connect |
| `google-admin::alerts::list` | reads | the security alert center's alerts | Google's Alert Center API (alertcenter.googleapis.com, scope apps.alerts), as a service of its own in connect |
| `google-admin::data-export::start` | writes | exporting the whole organization's data | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::data-migration::start` | writes | migrating mail, calendars and contacts in from another provider | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::vault::matters::list` | reads | Vault matters, holds and exports | Google's Vault API (vault.googleapis.com, scope ediscovery.readonly), as a service of its own in connect |
| `google-admin::settings::list` | reads | seeing security and app settings: two-step enforcement, password policy, Drive and Calendar sharing and more | Google's Cloud Identity Policy API (cloudidentity.googleapis.com, scope cloud-identity.policies.readonly), as a service of its own in connect |
| `google-admin::settings::update` | writes | changing security and app settings, and Gmail routing, compliance and spam settings | Google's Cloud Identity Policy API (cloudidentity.googleapis.com, scope cloud-identity.policies), as a service of its own in connect for the settings Google marks mutable (Drive and Docs sharing defaults, Meet, Chat, passkeys, DLP rules and more); iii's browser worker on admin.google.com, signed in to the administrator's account in its profile for the rest (Gmail, passwords, two-step verification, API controls) |
| `google-admin::sso-profiles::list` | reads | single sign-on profiles and which org units or groups use them | Google's Cloud Identity Inbound SSO API (cloudidentity.googleapis.com, scope cloud-identity.inboundsso.readonly), as a service of its own in connect |
| `google-admin::app-access::update` | writes | controlling which third-party apps may reach the Workspace's data through OAuth | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::saml-apps::list` | reads | the SAML apps the Workspace signs people in to | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::access-levels::list` | reads | context-aware access levels | Google's Access Context Manager API (accesscontextmanager.googleapis.com, scope cloud-platform), as a service of its own in connect |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Admin is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google refused, such as 403 for an account that does not administer a Workspace or lacks the privilege, or 404 for an unknown user | Read its `reason` |
| `UnexpectedAnswer` | Google answered with something this worker cannot read; a change may still have happened | Look before sending it again |
| `NotOffered` | The capability is not built yet: the Admin SDK does not offer it | Read its `route`; do it in the Admin console meanwhile |

A key a caller gives (an address, an id, a name) goes into the request path as one escaped segment; one made only of dots, or a name with a slash, is refused before anything is sent. This worker's wide event carries how many items a list returned, never who. Connect's own event for the same call records the request's path, which often holds the key it was given, such as an email address.

## Permissions

Every function needs approval: the writes change a whole Workspace, and the reads show its people, devices and audit log.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Google Admin in the Google suite: its address and scopes |
| `src/shared.ts` | Paths, keys, page sizes, and one request through connect |
| `src/<resource>.ts` | One resource's contracts and handlers: `users`, `aliases`, `photos`, `groups`, `members`, `org-units`, `domains`, `roles`, `role-assignments`, `schemas`, `security`, `customer`, `chromeos`, `chromeos-commands`, `mobile`, `printers`, `printer-models`, `print-servers`, `buildings`, `calendar-resources`, `features`, `reports`, `transfers` |
| `src/planned.ts`, `src/planned/` | The console capabilities not built yet: each contract with the input and output it will keep, and a handler refusing with `NotOffered` and its route |
| `src/contracts.ts` | Every contract, for workers that call this one (`google-admin/contracts`) |
| `src/served.ts` | Every handler, served together |
| `tests/` | Every function against a stand-in for connect, in Google's documented shapes (`tests/cases/`) |
| `live/fake.ts`, `live/calls.ts` | A fake Admin SDK answering those cases, and a script that calls every function once on a local engine (see [`google-suite`](https://github.com/JustYannicc/iii-workers/blob/main/packages/google-suite/README.md#proving-a-google-worker-without-a-google-account)) |
