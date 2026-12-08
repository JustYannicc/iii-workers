---
name: google-admin
description: >-
  Administers the Google Workspace an administrator runs: users, groups and members, org units, domains, admin roles, devices, printers, rooms, the audit log, usage reports and data transfers. Use it when a person who administers a Workspace asks who has an account, wants someone added, suspended, signed out or removed, a group changed, a device wiped, a room booked into the directory, or what happened in the audit log.
---

# google-admin

This worker administers a Google Workspace through Google's Admin SDK (Directory, Reports and Data Transfer APIs), as a Google account that administers it. The account is one a person connected by signing in through `signalbox-connect`, with Google Admin turned on for it; the worker holds no token. Google refuses all of it to anyone but an administrator, and each call also needs the admin privilege for what it touches.

It needs `signalbox-connect` running on the same engine. It is off by default: it runs only where someone added it, and only the administrator's account turns it on.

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
- Watching for changes is not here: Google delivers a watch to a public HTTPS address the engine does not have. Read again instead.
- Licences, group access settings, domain verification, billing, recovery settings, support cases, Chrome policies and browsers, endpoint devices, alerts, organization export, data migration, Vault, security and app settings, SSO, third-party app access, SAML apps and access levels are not built yet. Their functions exist and fail with `NotOffered`, which names the planned route; tell the person, and that the Admin console does it meanwhile.

## Functions

- `google-admin::users::aliases::add` — Adds an alias to a user: another address that delivers to them.
- `google-admin::users::create-guest` — Creates a guest user for someone outside the Workspace, by their own email address.
- `google-admin::users::create` — Creates a user in the Workspace the account administers, with a first password.
- `google-admin::users::photos::delete` — Removes a user's photo.
- `google-admin::users::delete` — Deletes a user. For 20 days users::undelete can bring them back; after that it is permanent.
- `google-admin::users::photos::get` — Reads a user's photo, as Google keeps it (96x96).
- `google-admin::users::get` — Reads one user of the Workspace the account administers, by id or email address.
- `google-admin::users::aliases::list` — Lists a user's aliases: other addresses that deliver to them.
- `google-admin::users::list` — Lists the users of the Workspace the account administers, by first name, optionally matching a Directory search such as name:Ada or isSuspended=true.
- `google-admin::users::make-admin` — Makes a user a super administrator of the Workspace, or takes that away.
- `google-admin::users::aliases::remove` — Removes an alias from a user; mail to it stops arriving.
- `google-admin::users::photos::set` — Sets a user's photo from a JPEG, PNG, GIF, BMP or TIFF image given as base64.
- `google-admin::users::sign-out` — Signs a user out of every web and device session and resets their sign-in cookies.
- `google-admin::users::undelete` — Restores a user deleted in the last 20 days, by the id users::list with show_deleted gives.
- `google-admin::users::update` — Changes a user: name, primary address, password, org unit, suspension, recovery details or custom fields. Fields left out stay as they are.
- `google-admin::groups::aliases::add` — Adds an alias to a group: another address that delivers to it.
- `google-admin::groups::create` — Creates a group with its own email address.
- `google-admin::groups::delete` — Deletes a group. Its members stay; the group's address stops.
- `google-admin::groups::get` — Reads one group of the Workspace the account administers, by id or email address.
- `google-admin::groups::aliases::list` — Lists a group's aliases: other addresses that deliver to it.
- `google-admin::groups::list` — Lists the groups of the Workspace the account administers, or the groups one user belongs to.
- `google-admin::groups::aliases::remove` — Removes an alias from a group; mail to it stops arriving.
- `google-admin::groups::update` — Changes a group's address, name or description. Fields left out stay as they are.
- `google-admin::members::add` — Adds a user or a group to a group, as member unless given.
- `google-admin::members::get` — Reads one direct member of a group: their role and status.
- `google-admin::members::has` — Says whether a user is in a group, directly or through a group inside it.
- `google-admin::members::list` — Lists the members of one group: who, their role in it, and whether they are a user or a group.
- `google-admin::members::remove` — Removes a member from a group.
- `google-admin::members::update` — Changes a member's role in a group, or how they receive its mail.
- `google-admin::org-units::create` — Creates an org unit under a parent.
- `google-admin::org-units::delete` — Deletes an empty org unit. Google refuses while users or devices are in it.
- `google-admin::org-units::get` — Reads one org unit by path or id.
- `google-admin::org-units::list` — Lists the org units of the Workspace: under one unit, or all of them.
- `google-admin::org-units::update` — Renames an org unit, changes its description, or moves it under another parent.
- `google-admin::domains::create` — Adds a secondary domain to the Workspace; it works once its owner verifies it.
- `google-admin::domains::delete` — Removes a secondary domain from the Workspace.
- `google-admin::domains::get` — Reads one domain: verified or not, primary or not, its aliases.
- `google-admin::domains::list` — Lists the Workspace's domains, primary and secondary.
- `google-admin::domain-aliases::create` — Adds a domain alias: another domain whose addresses deliver to the parent domain's users.
- `google-admin::domain-aliases::delete` — Removes a domain alias.
- `google-admin::domain-aliases::get` — Reads one domain alias.
- `google-admin::domain-aliases::list` — Lists the Workspace's domain aliases, or one domain's.
- `google-admin::roles::create` — Creates a custom admin role from privileges.
- `google-admin::roles::delete` — Deletes a custom admin role.
- `google-admin::roles::get` — Reads one admin role and its privileges.
- `google-admin::roles::list` — Lists the Workspace's admin roles, built-in and custom.
- `google-admin::roles::update` — Changes a custom role's name, description or privileges (privileges given replace the old).
- `google-admin::role-assignments::create` — Gives a user or group an admin role, across the Workspace or in one org unit.
- `google-admin::role-assignments::delete` — Takes an admin role away: deletes the assignment.
- `google-admin::role-assignments::get` — Reads one role assignment.
- `google-admin::role-assignments::list` — Lists who holds which admin role: all assignments, one user's, or one role's.
- `google-admin::privileges::list` — Lists every privilege an admin role can be built from.
- `google-admin::schemas::create` — Creates a custom user schema: fields every user can then carry.
- `google-admin::schemas::delete` — Deletes a custom user schema and the values users had in it.
- `google-admin::schemas::get` — Reads one custom user schema.
- `google-admin::schemas::list` — Lists the Workspace's custom user schemas and their fields.
- `google-admin::schemas::update` — Changes a custom user schema's display name or fields (fields given replace the old).
- `google-admin::tokens::delete` — Revokes one app's access to a user's account.
- `google-admin::tokens::get` — Reads one app's access to a user's account.
- `google-admin::tokens::list` — Lists the apps a user has let into their account, with the scopes each holds.
- `google-admin::asps::delete` — Revokes one of a user's app-specific passwords.
- `google-admin::asps::get` — Reads one of a user's app-specific passwords.
- `google-admin::asps::list` — Lists a user's app-specific passwords (not the passwords themselves).
- `google-admin::verification-codes::generate` — Makes a new set of backup verification codes for a user; the old ones stop working.
- `google-admin::verification-codes::invalidate` — Makes every backup verification code of a user stop working.
- `google-admin::verification-codes::list` — Lists a user's unused backup verification codes: each signs them in once in place of a second step.
- `google-admin::two-step-verification::turn-off` — Turns off two-step verification for a user, such as one who lost their phone.
- `google-admin::customer::get` — Reads the Workspace account the account administers: its id, primary domain, contact details and address.
- `google-admin::customer::update` — Changes the Workspace account's secondary contact address, language, phone number or postal address. Fields left out stay as they are.
- `google-admin::chromeos::change-status` — Disables, re-enables or deprovisions up to 50 ChromeOS devices. A deprovisioned device must be wiped before it enrolls again.
- `google-admin::chromeos::count` — Counts the ChromeOS devices matching a device search, or under one org unit.
- `google-admin::chromeos::get` — Reads one ChromeOS device.
- `google-admin::chromeos::commands::get` — Reads a command sent to a ChromeOS device: its state and result.
- `google-admin::chromeos::issue-command` — Sends a ChromeOS device a command: reboot, screenshot, set volume, wipe users, powerwash, remote desktop, logs. Read its outcome with chromeos::commands::get.
- `google-admin::chromeos::list` — Lists the Workspace's ChromeOS devices, optionally matching a device search or under one org unit.
- `google-admin::chromeos::move` — Moves up to 50 ChromeOS devices into one org unit.
- `google-admin::chromeos::update` — Changes a ChromeOS device's annotations (user, location, asset id, notes) or moves it to an org unit.
- `google-admin::mobile-devices::act` — Approves or blocks a mobile device, wipes the work account from it or wipes it whole, or cancels a wipe.
- `google-admin::mobile-devices::delete` — Removes a mobile device from the Workspace's list; it syncs again unless blocked.
- `google-admin::mobile-devices::get` — Reads one mobile device.
- `google-admin::mobile-devices::list` — Lists the mobile devices syncing with the Workspace, optionally matching a device search.
- `google-admin::printers::create` — Adds a printer for ChromeOS devices and users.
- `google-admin::printers::create-many` — Adds up to 50 printers at once; each that fails is listed with why.
- `google-admin::printers::delete` — Removes a printer.
- `google-admin::printers::delete-many` — Removes up to 100 printers at once; each that fails is listed with why.
- `google-admin::printers::get` — Reads one printer's configuration.
- `google-admin::printers::models` — Lists the printer models ChromeOS can be set up with.
- `google-admin::printers::list` — Lists the Workspace's printers, optionally of one org unit or matching a filter.
- `google-admin::printers::update` — Changes a printer's name, description, address or model. Fields left out stay as they are.
- `google-admin::print-servers::create` — Adds a print server.
- `google-admin::print-servers::create-many` — Adds up to 50 print servers at once; each that fails is listed with why.
- `google-admin::print-servers::delete` — Removes a print server.
- `google-admin::print-servers::delete-many` — Removes up to 100 print servers at once; each that fails is listed with why.
- `google-admin::print-servers::get` — Reads one print server's configuration.
- `google-admin::print-servers::list` — Lists the Workspace's print servers, optionally of one org unit or matching a filter.
- `google-admin::print-servers::update` — Changes a print server's name, description or address. Fields left out stay as they are.
- `google-admin::buildings::create` — Adds a building, with its floors, address or coordinates.
- `google-admin::buildings::delete` — Removes a building.
- `google-admin::buildings::get` — Reads one building: its name, floors, address and coordinates.
- `google-admin::buildings::list` — Lists the Workspace's buildings.
- `google-admin::buildings::update` — Changes a building's name, description, floors, address or coordinates. Fields left out stay as they are.
- `google-admin::calendar-resources::create` — Adds a room or other bookable resource.
- `google-admin::calendar-resources::delete` — Removes a room or other bookable resource.
- `google-admin::calendar-resources::get` — Reads one room or other bookable resource, with its calendar address.
- `google-admin::calendar-resources::list` — Lists the Workspace's rooms and other bookable resources, optionally matching a search.
- `google-admin::calendar-resources::update` — Changes a bookable resource's name, building, floor, capacity, features or descriptions. Fields left out stay as they are.
- `google-admin::features::create` — Adds a feature rooms can have.
- `google-admin::features::delete` — Removes a room feature.
- `google-admin::features::get` — Reads one room feature.
- `google-admin::features::list` — Lists the features rooms can have.
- `google-admin::features::rename` — Renames a room feature; the rooms that have it keep it.
- `google-admin::reports::customer-usage` — Reads the Workspace's usage figures for one day, across its applications.
- `google-admin::reports::entity-usage` — Reads usage figures of entities other than users, such as communities, for one day.
- `google-admin::reports::activities` — Reads the audit log of one application (admin, login, drive, gmail, groups, token and more): who did what, when, from where.
- `google-admin::reports::user-usage` — Reads usage figures per user for one day, such as mail sent or Drive files made.
- `google-admin::transfers::create` — Transfers ownership of one user's data in the applications given (such as Drive files and calendars) to another user, such as before deleting the first.
- `google-admin::transfers::applications::get` — Reads one application whose data can be transferred, with its choices.
- `google-admin::transfers::get` — Reads one data transfer and how far it got.
- `google-admin::transfers::applications::list` — Lists the applications whose data can be transferred between users, with the choices each takes.
- `google-admin::transfers::list` — Lists data transfers, optionally from or to one user or by status.
- `google-admin::support::create` — Opens a support case with Google about the Workspace. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::access-levels::list` — Lists the context-aware access levels of an access policy. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::alerts::list` — Lists the security alert center's alerts, optionally matching a filter. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::chrome-browsers::list` — Lists the Chrome browsers the Workspace manages, optionally under one org unit or matching a search. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::endpoint-devices::list` — Lists company-owned devices and Windows, Mac and Linux endpoints, optionally matching a filter (Android and iOS: google-admin::mobile-devices::list). Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::licenses::list` — Lists the Workspace licences of one product, optionally one plan or one user. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::saml-apps::list` — Lists the SAML apps the Workspace signs people in to, and whether each is on. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::settings::list` — Lists security and app settings and where each applies: two-step enforcement, password policy, Drive and Calendar sharing and more. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::sso-profiles::list` — Lists single sign-on profiles and the identity provider each uses. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::subscriptions::list` — Lists the Workspace's subscriptions: plan, seats, renewal and billing state. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::vault::matters::list` — Lists Vault matters, the cases holds and exports belong to. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::data-export::start` — Starts an export of the whole organization's data; Google emails the super admins when it is ready. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::data-migration::start` — Starts migrating mail, calendars or contacts into Workspace users from another provider. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::app-access::update` — Sets whether a third-party app may reach the Workspace's data through OAuth: trusted, limited or blocked, for the Workspace or one org unit. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::chrome-policies::update` — Sets Chrome policies for the users, browsers or devices of one org unit. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::recovery::update` — Lets super admins recover their own account by email or phone, or stops it. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::settings::update` — Changes one security, app or Gmail setting for the Workspace, one org unit or one group. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::groups::settings::update` — Changes a group's access settings: who can join, post, see members and contact owners, outside members, moderation. Fields left out stay as they are. Not built yet: fails with NotOffered, which names the planned route.
- `google-admin::domains::verify` — Verifies that the Workspace owns a domain. Without a record in place yet, answers the token to put in DNS and leaves the domain unverified. Not built yet: fails with NotOffered, which names the planned route.
