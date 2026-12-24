# google-admin

A Google Workspace's administration as functions on the engine, for the Google account that administers it, connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): users, groups and members, org units, domains, admin roles, custom user fields, sign-in security, the Workspace account itself, ChromeOS and mobile devices, printers, rooms and buildings, the audit log and usage reports, and data transfers. Every function goes through Google's Admin SDK (Directory, Reports and Data Transfer APIs).

Google Admin works only for a Workspace administrator. The Connections page says so: untick it for an account without that role. A private Gmail account leaves it off by itself. An imported account turns it on only when the import names it (`opt_in`). The worker holds no token and has no settings.

iii has no layer for a Workspace directory (no stock worker manages users or groups), so this is a service of its own.

## Install

```sh
iii call compose::add worker=google-admin worker=connect
```

What asks the person ([below](#what-asks-and-what-is-never-done)) also needs iii's `approval-gate`, one that keeps receipts.

## Quickstart

With the Workspace administrator's Google account connected and Google Admin turned on for it (see Configuration):

```sh
iii call google-admin::users::list query='name:Ada' limit=10
# { "users": [ { "id": "…", "email": "ada@example.com", "name": "Ada Lovelace", "is_admin": false, "suspended": false,
#   "org_unit": "/Sales", "created_at": "…", "last_login_at": "…" } ], "next_page_token": null }

iii call google-admin::groups::get group=sales@example.com
# { "id": "…", "email": "sales@example.com", "name": "Sales", "description": null, "direct_members": 12 }
```

## Configuration

No settings.

### Connect an account

Whoever runs the engine has set up the Google OAuth app ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) with the **Admin SDK API** enabled; it carries the Directory, Reports and Data Transfer APIs. Then the administrator opens the Connections page in iii's console and, on their Google account, ticks **Google Admin** under **Choose services** in the account's menu, or:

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

| Function | Reads, asks or never | Does |
| --- | --- | --- |
| `google-admin::users::aliases::add` | asks | Adds an alias to a user: another address that delivers to them. |
| `google-admin::users::create-guest` | asks | Creates a guest user for someone outside the Workspace, by their own email address. Google invites them by email. |
| `google-admin::users::create` | asks (may cost money) | Creates a user in the Workspace the account administers, with a first password: the one the person gives on the Connections page under the account (8 to 100 characters), which connect puts in this request and forgets after it. Until it is given it fails with RequestRefused saying so. Without orgUnitPath Google puts them in the top org unit. It may cost a licence every month. |
| `google-admin::users::photos::delete` | asks | Removes a user's photo, for everyone. Google says it keeps earlier photos in the user's own account; google-admin::users::photos::set puts one back only from a copy, which google-admin::users::photos::get reads first. |
| `google-admin::users::delete` | asks | Deletes a user. For 20 days google-admin::users::undelete can bring them back; after that their mail, files and calendars, those they share with others too, are gone for good unless handed over before the deletion, or after bringing them back. Google says that data only Vault's rules keep can be purged at once, and does not come back with them. The account the call is made with is refused. |
| `google-admin::users::photos::get` | reads | Reads a user's photo, as Google keeps it (96x96). |
| `google-admin::users::get` | reads | Reads one user of the Workspace the account administers, by id or email address. With with_custom_fields it answers the values of the Workspace's own fields too, which can be personal. |
| `google-admin::users::aliases::list` | reads | Lists a user's aliases: other addresses that deliver to them. |
| `google-admin::users::list` | reads | Lists the users of the Workspace the account administers, by first name, optionally matching a Directory search such as name:Ada or isSuspended=true. |
| `google-admin::users::make-admin` | never | Makes a user a super administrator of the Workspace, or takes that away. |
| `google-admin::users::set-archived` | asks (may cost money) | Archives a user, or brings them back. An archived user cannot sign in and gets no new mail; what they have stays. Archiving takes an Archived User licence, which on a flexible plan is added by itself and costs money every month from then on. Bringing them back needs a free licence of their edition, which an administrator then assigns by hand in the Admin console and which may cost money too; they are as they were before, suspended if they were. What it replaces comes back as before; null for what Google did not have. The account the call is made with cannot be archived. |
| `google-admin::users::set-sign-in` | never | Gives a user another password, or another recovery address or phone. |
| `google-admin::users::aliases::remove` | asks | Removes an alias from a user; mail to it stops arriving. |
| `google-admin::users::photos::set` | asks | Sets a user's photo from a JPEG, PNG, GIF, BMP or TIFF image given as base64. Google says it keeps earlier photos in the user's own account. |
| `google-admin::users::sign-out` | asks | Signs a user out of every web and device session and resets their sign-in cookies. Google says that apps such as Gmail and Drive for desktop can stay signed in. |
| `google-admin::users::undelete` | asks (may cost money) | Restores a user deleted in the last 20 days, with their data and access. They come back suspended if they were, or if their data was handed over. It needs a free licence, and may cost one every month. |
| `google-admin::users::update` | asks | Changes a user: name, primary address, org unit, suspension, directory entry or custom fields. Fields left out stay as they are, custom ones too. A custom field with several values is given as the whole list: every value that stays is in it, and keeps its type unless one is given, and values_gone names the others, as google-admin::users::get with with_custom_fields reads them; so it does when a field is emptied with null. What it replaces comes back as before; null for what Google did not have. With another name, Google says, they get a new ChromeOS profile and lose the old one with what is saved in it. Another org unit brings its services and settings and, where it licenses automatically, another licence, which can cost another price. Another primary address is what they sign in with then, and the old one stays an alias; Google says they lose their ChromeOS profile with what is saved in it, their Android work profile and the data of some apps. A suspended user cannot sign in, gets no new mail or invitations, and costs the same as before. The account the call is made with cannot be suspended. Archiving is google-admin::users::set-archived, since it can cost money. Another person's password and recovery details are not among these: google-admin::users::set-sign-in says why. |
| `google-admin::groups::aliases::add` | asks | Adds an alias to a group: another address that delivers to it. |
| `google-admin::groups::create` | asks | Creates a group with its own email address, empty at first. |
| `google-admin::groups::delete` | asks | Deletes a group for good. Its members stay, and lose whatever was shared with the group; mail to its address stops. A group that holds an admin role, or is in one that does, is refused. |
| `google-admin::groups::get` | reads | Reads one group of the Workspace the account administers, by id or email address. |
| `google-admin::groups::aliases::list` | reads | Lists a group's aliases: other addresses that deliver to it. |
| `google-admin::groups::list` | reads | Lists the groups of the Workspace the account administers, or the groups one user belongs to. |
| `google-admin::groups::aliases::remove` | asks | Removes an alias from a group; mail to it stops arriving. |
| `google-admin::groups::update` | asks | Changes a group's address, name or description. Fields left out stay as they are. For another address Google's API does not say whether mail to the old one still arrives; google-admin::groups::aliases::add keeps it. What it replaces comes back as before; null for what Google did not have. |
| `google-admin::members::add` | asks | Adds a user or a group to a group, as member unless given: they get what is shared with it. A group that holds an admin role, or is in one that does, is refused, since its members have that role through it. |
| `google-admin::members::get` | reads | Reads one direct member of a group: their role and status. |
| `google-admin::members::has` | reads | Says whether a user is in a group, directly or through a group inside it. |
| `google-admin::members::list` | reads | Lists the members of one group: who, their role in it, and whether they are a user or a group. |
| `google-admin::members::remove` | asks | Removes a member from a group: they no longer get its mail and lose what is shared with it. A group that holds an admin role, or is in one that does, is refused, since its members have that role through it. |
| `google-admin::members::update` | asks | Changes a member's role in a group, or how they receive its mail. What it replaces comes back as before; null for what Google did not have. A group that holds an admin role, or is in one that does, is refused, since its members have that role through it. |
| `google-admin::org-units::create` | asks | Creates an org unit under a parent, empty at first. |
| `google-admin::org-units::delete` | asks | Deletes an empty org unit for good. Google refuses while users or devices are in it, and does not say what becomes of the settings made for it. If it is where new shared drives are made, nobody can make any until that is changed. |
| `google-admin::org-units::get` | reads | Reads one org unit by path or id. |
| `google-admin::org-units::list` | reads | Lists the org units of the Workspace: under one unit, or all of them. |
| `google-admin::org-units::move` | never | Moves an org unit under another parent. |
| `google-admin::org-units::update` | asks | Renames an org unit or changes its description. What it replaces comes back as before; null for what Google did not have. Moving it is not among them: google-admin::org-units::move says why. |
| `google-admin::domains::create` | never | Adds a secondary domain to the Workspace. |
| `google-admin::domains::delete` | never | Removes a secondary domain from the Workspace. |
| `google-admin::domains::get` | reads | Reads one domain: verified or not, primary or not, its aliases. |
| `google-admin::domains::list` | reads | Lists the Workspace's domains, primary and secondary. |
| `google-admin::domain-aliases::create` | never | Adds a domain alias: another domain whose addresses deliver to the parent domain's users. |
| `google-admin::domain-aliases::delete` | never | Removes a domain alias. |
| `google-admin::domain-aliases::get` | reads | Reads one domain alias. |
| `google-admin::domain-aliases::list` | reads | Lists the Workspace's domain aliases, or one domain's. |
| `google-admin::roles::create` | never | Creates a custom admin role from privileges. |
| `google-admin::roles::delete` | never | Deletes a custom admin role. |
| `google-admin::roles::get` | reads | Reads one admin role and its privileges. |
| `google-admin::roles::list` | reads | Lists the Workspace's admin roles, built-in and custom. |
| `google-admin::roles::update` | never | Changes a custom role's name, description or privileges. Google takes privileges as the whole list, so privileges_gone names each that is left out, which everybody who holds the role loses. |
| `google-admin::role-assignments::create` | never | Gives a user or group an admin role, across the Workspace or in one org unit. |
| `google-admin::role-assignments::delete` | never | Takes an admin role away. |
| `google-admin::role-assignments::get` | reads | Reads one role assignment. |
| `google-admin::role-assignments::list` | reads | Lists who holds which admin role: all assignments, one user's, or one role's. |
| `google-admin::privileges::list` | reads | Lists every privilege an admin role can be built from. |
| `google-admin::schemas::create` | asks | Creates a custom user schema: fields every user can then carry, empty at first. Each field says who can read it. |
| `google-admin::schemas::delete` | never | Deletes a custom user schema and the values users had in it. |
| `google-admin::schemas::get` | reads | Reads one custom user schema. |
| `google-admin::schemas::list` | reads | Lists the Workspace's custom user schemas and their fields. |
| `google-admin::schemas::update` | never | Changes a custom user schema's display name or fields. Google takes fields as the whole list, so fields_gone names each that is left out, which goes with what every user has in it, and each field given says who can read it. |
| `google-admin::tokens::delete` | asks | Revokes one app's access to a user's account, until they allow it again. |
| `google-admin::tokens::get` | reads | Reads one app's access to a user's account. |
| `google-admin::tokens::list` | reads | Lists the apps a user has let into their account, with the scopes each holds. |
| `google-admin::asps::delete` | asks | Revokes one of a user's app-specific passwords: what signs in with it stops working. |
| `google-admin::asps::get` | reads | Reads one of a user's app-specific passwords. |
| `google-admin::asps::list` | reads | Lists a user's app-specific passwords (not the passwords themselves). |
| `google-admin::verification-codes::generate` | never | Makes a new set of backup verification codes for a user; the old ones stop working. |
| `google-admin::verification-codes::invalidate` | asks | Makes every backup verification code of a user stop working for good, such as when somebody else may have seen them. The user can no longer sign in with one either, and needs new ones. |
| `google-admin::verification-codes::list` | reads | Lists a user's unused backup verification codes: each signs them in once in place of a second step. The codes are credentials: this is for an administrator handing them to a user who is locked out, never for an agent, and agent-guard denies it to agents. |
| `google-admin::two-step-verification::turn-off` | never | Turns off two-step verification for a user, such as one who lost their phone. |
| `google-admin::customer::get` | reads | Reads the Workspace account the account administers: its id, primary domain, contact details and address. |
| `google-admin::customer::update` | asks | Changes the Workspace account's own details: its secondary contact address, where bills and Support's messages go and which Google may ask for to prove who runs the organization, its language, phone number or postal address. What it replaces comes back as before; null for what Google did not have. The person reads every field whole, so change few in one call. |
| `google-admin::chromeos::change-status` | asks | Disables ChromeOS devices, such as lost ones, or enables them again, which uses a licence each. A disabled device goes on using its licence, and without forced re-enrollment disabling can fail. The person reads every serial number, so as many go in one call as fit in their line. Deprovisioning is not among them: google-admin::chromeos::deprovision says why. |
| `google-admin::chromeos::count` | reads | Counts the ChromeOS devices matching a device search, or under one org unit. |
| `google-admin::chromeos::deprovision` | never | Deprovisions ChromeOS devices, so that the Workspace no longer manages them. |
| `google-admin::chromeos::get` | reads | Reads one ChromeOS device. |
| `google-admin::chromeos::commands::get` | reads | Reads a command sent to a ChromeOS device: its state and result. |
| `google-admin::chromeos::issue-command` | asks | Restarts a ChromeOS device, sets its volume, or asks whether remote desktop could be started on it. Read its outcome with google-admin::chromeos::commands::get. Wiping it, seeing its screen and taking it over are not among them: google-admin::chromeos::take-over says why. |
| `google-admin::chromeos::list` | reads | Lists the Workspace's ChromeOS devices, optionally matching a device search or under one org unit. |
| `google-admin::chromeos::move` | asks | Moves ChromeOS devices into one org unit, whose policies then apply. The person reads every serial number, so as many go in one call as fit in their line. |
| `google-admin::chromeos::take-over` | never | Wipes a ChromeOS device or the people on it, starts a remote desktop on it, or takes a screenshot, logs or a support packet from it. |
| `google-admin::chromeos::update` | asks | Changes a ChromeOS device's annotations (user, location, asset id, notes) or moves it to an org unit, whose policies then apply. What it replaces comes back as before; null for what Google did not have. |
| `google-admin::mobile-devices::act` | asks | Lets a mobile device use the Workspace's data, blocks it, or stops a wipe that has not happened yet. Wiping is google-admin::mobile-devices::wipe. |
| `google-admin::mobile-devices::delete` | asks | Removes a mobile device from the Workspace's list. The work data on it stays; in most cases it gets no more until its user signs in again; Android under advanced management has to be enrolled again. On iPhones under advanced management the work account, its data and apps are deleted. Google says to delete a company's own iPhone in Apple Business Manager or Apple School Manager, not here. |
| `google-admin::mobile-devices::get` | reads | Reads one mobile device. |
| `google-admin::mobile-devices::list` | reads | Lists the mobile devices syncing with the Workspace, optionally matching a device search. |
| `google-admin::mobile-devices::wipe` | asks | Erases a mobile device, such as a lost one, when it next connects: everything on it, what is personal too. With what as work_account it takes only the work account off, but a company's own device, or one set up for work only, is erased whole by that too. Until the device got the wipe, google-admin::mobile-devices::act stops it; nothing brings back what was erased. |
| `google-admin::printers::create` | asks | Adds a printer for ChromeOS devices and users: their documents go to its address. |
| `google-admin::printers::create-many` | asks | Adds several printers at once; each that fails is listed with why. The person reads all of each, so as many go in one call as fit in their line. |
| `google-admin::printers::delete` | asks | Removes a printer for good, for everyone who prints to it. |
| `google-admin::printers::delete-many` | asks | Removes several printers at once, for good; each that fails is listed with why. The person reads the name of each, so as many go in one call as fit in their line. |
| `google-admin::printers::get` | reads | Reads one printer's configuration. |
| `google-admin::printers::models` | reads | Lists the printer models ChromeOS can be set up with. |
| `google-admin::printers::list` | reads | Lists the Workspace's printers, optionally of one org unit or matching a filter. |
| `google-admin::printers::update` | asks | Changes a printer's name, description, address or model, for everyone who prints to it. Fields left out stay as they are. What it replaces comes back as before; null for what Google did not have. |
| `google-admin::print-servers::create` | asks | Adds a print server for ChromeOS devices and users: their documents go to its address. |
| `google-admin::print-servers::create-many` | asks | Adds several print servers at once; each that fails is listed with why. The person reads all of each, so as many go in one call as fit in their line. |
| `google-admin::print-servers::delete` | asks | Removes a print server for good, for everyone who prints to it. |
| `google-admin::print-servers::delete-many` | asks | Removes several print servers at once, for good; each that fails is listed with why. The person reads the name of each, so as many go in one call as fit in their line. |
| `google-admin::print-servers::get` | reads | Reads one print server's configuration. |
| `google-admin::print-servers::list` | reads | Lists the Workspace's print servers, optionally of one org unit or matching a filter. |
| `google-admin::print-servers::update` | asks | Changes a print server's name, description or address, for everyone who prints to it. Fields left out stay as they are. What it replaces comes back as before; null for what Google did not have. |
| `google-admin::buildings::create` | asks | Adds a building, with its floors, address or coordinates, for everyone who books rooms. |
| `google-admin::buildings::delete` | asks | Removes a building for good. Google does not say what becomes of its rooms. |
| `google-admin::buildings::get` | reads | Reads one building: its name, floors, address and coordinates. |
| `google-admin::buildings::list` | reads | Lists the Workspace's buildings. |
| `google-admin::buildings::update` | asks | Changes a building's name, description, floors, address or coordinates. Fields left out stay as they are, and so do parts of the address. floorNames and addressLines are whole lists: every floor or line that stays is in them, and floors_gone and address_lines_gone name the others. Another address places the building anew where that is, unless coordinates_source is CLIENT_SPECIFIED with coordinates. What it replaces comes back as before; null for what Google did not have. |
| `google-admin::calendar-resources::create` | asks | Adds a room or other bookable resource, for everyone to book. |
| `google-admin::calendar-resources::delete` | asks | Removes a room or other bookable resource for good. Google does not say what becomes of its bookings. |
| `google-admin::calendar-resources::get` | reads | Reads one room or other bookable resource, with its calendar address. |
| `google-admin::calendar-resources::list` | reads | Lists the Workspace's rooms and other bookable resources, optionally matching a search. |
| `google-admin::calendar-resources::update` | asks | Changes a bookable resource's name, building, floor, capacity, features or descriptions. Fields left out stay as they are. featureInstances is the whole list: every feature that stays is in it, and features_gone names the others. What it replaces comes back as before; null for what Google did not have. |
| `google-admin::features::create` | asks | Adds a feature rooms can have. |
| `google-admin::features::delete` | asks | Removes a room feature for good. Google does not say what the rooms that have it show then. |
| `google-admin::features::get` | reads | Reads one room feature. |
| `google-admin::features::list` | reads | Lists the features rooms can have. |
| `google-admin::features::rename` | asks | Renames a room feature; the rooms that have it keep it. |
| `google-admin::reports::customer-usage` | reads | Reads the Workspace's usage figures for one day, across its applications. |
| `google-admin::reports::entity-usage` | reads | Reads usage figures of entities other than users, such as communities, for one day. |
| `google-admin::reports::activities` | reads | Reads the audit log of one application (admin, login, drive, gmail, groups, token and more): who did what, when, from where. |
| `google-admin::reports::user-usage` | reads | Reads usage figures per user for one day, such as mail sent or Drive files made. |
| `google-admin::transfers::create` | never | Transfers ownership of one user's data in the applications given (such as Drive files and calendars) to another user. |
| `google-admin::transfers::applications::get` | reads | Reads one application whose data can be transferred, with its choices. |
| `google-admin::transfers::get` | reads | Reads one data transfer and how far it got. |
| `google-admin::transfers::applications::list` | reads | Lists the applications whose data can be transferred between users, with the choices each takes. |
| `google-admin::transfers::list` | reads | Lists data transfers, optionally from or to one user or by status. |
| `google-admin::data-export::start` | never | Starts an export of the whole organization's data. |
| `google-admin::data-migration::start` | never | Migrates mail, calendars or contacts into Workspace users from another provider. |
| `google-admin::app-access::update` | never | Sets whether a third-party app may reach the Workspace's data through OAuth: trusted, limited or blocked. |
| `google-admin::chrome-policies::update` | never | Sets Chrome policies for the users, browsers or devices of one org unit. |
| `google-admin::recovery::update` | never | Lets super admins recover their own account by email or phone, or stops it. |
| `google-admin::settings::update` | never | Changes one security, app or Gmail setting for the Workspace, one org unit or one group. |
| `google-admin::domains::verify` | never | Verifies that the Workspace owns a domain. |

```sh
pnpm --filter connect dev
pnpm --filter google-admin dev
pnpm call google-admin::users::list '{"query":"isSuspended=true"}'
pnpm call google-admin::groups::get '{"group":"sales@example.com"}'
pnpm call google-admin::reports::activities '{"application":"login","event":"login_failure"}'
```

### What asks, and what is never done

Hardly anything in a Workspace is the administrator's own, so no write runs by itself. Each either asks or is never done here.

- **Asks.** The person approves exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)), reading every field of it in one line of 256 characters. A long free text is cut where it can be seen; names, addresses, paths, serial numbers and the values of custom fields never are, but for a text of several words that is taken off. A call that does not fit is refused: change fewer things at once. Where names alone are too long, such as those of somebody outside who becomes a group's manager, an administrator does it in the Admin console.
- **Held to what was read.** An id says nothing to a person, so a call names a user or group by address, not an alias, and an org unit by its path, and carries what it is called now (`name_now`, `admin_now`, `role_now`, `serial_number_now` and so on, from the function that reads it). After the approval the worker reads it again, fails with `NotWhatWasApproved` when it is otherwise, and changes it by Google's own id.
- **Lists.** Google takes a list as [the whole one](https://developers.google.com/workspace/admin/directory/v1/guides/performance): what a call leaves out of it goes. So a call that gives floors, address lines, a room's features or a custom field with several values also names exactly what goes (`floors_gone`, `address_lines_gone`, `features_gone`, `values_gone`). The person reads it, and the worker changes nothing when anything else would go. Fields a call does not give stay as they are.
- **Long lists.** A list the person could not read whole in one line comes with what is new in it (`floors_new`, `features_new`, `values_new`). They then read what is new and what it comes after, what goes, and how many stay as they are; those keep their order, and the worker holds the call to all of it.
- **Custom fields.** `google-admin::users::get` answers them with `with_custom_fields: true`, and only then: they can be personal, and those only administrators and the person can read are among them. One of several values is an object, `{"value": "…", "type": "work"}`; one that stays keeps its type when none is given. `values_gone` has an entry for each field that is given as a list or emptied with `null`, `[]` when nothing goes, and names every value exactly as it was read, its type too: `{"values_gone": {"Staff": {"mails": [{"type": "work", "value": "…"}]}}}`. A value whose type changes goes with the type it had.
- **Lists in what is never done.** `google-admin::schemas::update` and `google-admin::roles::update` refuse every call, and take the same: `fields_gone`, with everything users have in those fields, and `privileges_gone`; who reads a field is always said.
- **Costs.** `google-admin::users::create` and `::undelete` may cost a licence every month, and `::set-archived` takes an Archived User licence, which on a flexible plan is added by itself and charged every month from then on. Google's API names no price, so the line says that it costs and no amount. Bringing somebody back from the archive needs a free licence of their edition, which an administrator then assigns by hand, and may cost money too. A suspended user costs the same as before.
- **Groups with admin roles.** The members of a group have its admin role, so joining one can make somebody an admin. `google-admin::members::add`, `::update`, `::remove` and `google-admin::groups::delete` read the roles of the group and of every group above it, and fail with `GroupHoldsRole` when there is one, or when Google does not say. A role given to a group reaches the groups inside it too.
- **The account itself.** `google-admin::users::delete`, suspending with `::update` and archiving with `::set-archived` refuse the account the call is made with (`OwnAccount`).
- **Never.** What opens somebody else's account or data, gives or takes admin power, or changes something for people nobody can list fails with `NotPossible`, whatever a person approves, since one line cannot say what the yes would do. The failure names the place in the Admin console where an administrator does it.
- **Going back.** An update answers `before`: what it replaced, as Google had it. A deleted user comes back for 20 days; a deleted group, org unit, building, room, feature or printer does not, nor what a wipe erased. A wipe erases everything on the device, personal things too; `google-admin::mobile-devices::act` stops one the device did not get yet.

## What is not here

Signalbox's Google Admin app had 139 tools generated from these APIs. 120 are functions here. 14 are covered by one: Google's full-replace `update` twins of the `patch` methods (users, photos, groups, members, org units, roles, schemas, the customer, ChromeOS devices, buildings, calendar resources, features) are what the `update` functions do with fields left out kept, feature `patch` is `features::rename`, and ChromeOS `action`, which Google deprecated, is `chromeos::change-status`. Five are not here: watching users, a user's aliases or the audit log, and stopping such a watch on either API. Google delivers a watch by calling a public HTTPS address, which the engine does not have; read `reports::activities` or `users::list` instead.

Much of what the Admin console does has no place in these three APIs. Each such capability has its function already, under the name and with the input and output it will keep, so a caller's code does not change when its route lands; it fails with `NotOffered` (`capability`, `route`, `why: "not_in_api"`), naming what is missing and the route planned, and sends nothing, so the gap is never silent. Another Google API means a service of its own in connect, with its own scope (Chrome browsers only a scope added here), so the administrator signs in again when it lands. The `browser` route needs the administrator signed in to admin.google.com in the browser worker's profile; nothing here signs in to anything.

| Function | Reads or writes | Capability | Planned route |
| --- | --- | --- | --- |
| `google-admin::licenses::list` | reads | seeing which Workspace licences each user holds | Google's Enterprise License Manager API (licensing.googleapis.com, scope apps.licensing), as a service of its own in connect |
| `google-admin::groups::settings::update` | writes | a group's access settings: who can join, post and see members, and moderation | Google's Groups Settings API (www.googleapis.com/groups/v1, scope apps.groups.settings), as a service of its own in connect |
| `google-admin::subscriptions::list` | reads | the Workspace's subscriptions and billing (the Reseller API serves resellers only) | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::support::create` | writes | opening a support case with Google | iii's browser worker on admin.google.com, signed in to the administrator's account in its profile |
| `google-admin::chrome-browsers::list` | reads | the Chrome browsers the Workspace manages, which only the Directory API's v1.1beta1 has | the Directory API's v1.1beta1 chromebrowsers on admin.googleapis.com, this service's own origin, once scope admin.directory.device.chromebrowsers.readonly is added here |
| `google-admin::endpoint-devices::list` | reads | company-owned devices, and Windows, Mac and Linux endpoints (Android and iOS: google-admin::mobile-devices::list) | Google's Cloud Identity Devices API (cloudidentity.googleapis.com, scope cloud-identity.devices.readonly), as a service of its own in connect |
| `google-admin::alerts::list` | reads | the security alert center's alerts | Google's Alert Center API (alertcenter.googleapis.com, scope apps.alerts), as a service of its own in connect |
| `google-admin::vault::matters::list` | reads | Vault matters, holds and exports | Google's Vault API (vault.googleapis.com, scope ediscovery.readonly), as a service of its own in connect |
| `google-admin::settings::list` | reads | seeing security and app settings: two-step enforcement, password policy, Drive and Calendar sharing and more | Google's Cloud Identity Policy API (cloudidentity.googleapis.com, scope cloud-identity.policies.readonly), as a service of its own in connect |
| `google-admin::sso-profiles::list` | reads | single sign-on profiles and which org units or groups use them | Google's Cloud Identity Inbound SSO API (cloudidentity.googleapis.com, scope cloud-identity.inboundsso.readonly), as a service of its own in connect |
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
| `NeedsPersonApproval` | The person has not approved exactly this call | An agent's call waits for them in `approval-gate` |
| `NotWhatWasApproved` | What the call names is otherwise at Google than it says, or is not there; nothing was changed | Read it again, and ask with what it says now; the values of custom fields with `google-admin::users::get` and `with_custom_fields` |
| `GroupHoldsRole` | The group, or one above it, holds an admin role, or Google does not say; nothing was changed | An administrator does it in the Admin console |
| `OwnAccount` | The call would lock out the account it is made with | Another administrator does it |
| `NotPossible` | No approval of one call bounds it, so it is never done here | An administrator does it where `instead` says |
| `FieldNotTaken` | The call names a field the function does not take; nothing was changed | Leave it out |
| `NotOffered` | The capability is not built yet: the Admin SDK does not offer it | Read its `route`; do it in the Admin console meanwhile |

A key a caller gives (an address, an id, a name) goes into the request path as one escaped segment; one made only of dots, or a name with a slash, is refused before anything is sent. This worker's wide event carries how many items a list returned, never who. Connect's own event for the same call records the request's path, which often holds the key it was given, such as an email address.

## Permissions

The writes ask by themselves or refuse, as [above](#what-asks-and-what-is-never-done). The reads show a Workspace's people, devices and audit log, so they need approval until a rule says what an agent may read.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Google Admin in the Google suite: its address and scopes |
| `src/shared.ts` | Paths, keys, page sizes, and one request through connect |
| `src/lists.ts` | What of a list goes, what is new in it and what stays |
| `src/custom-values.ts` | The Workspace's own fields on a user: what a list of values keeps and loses |
| `src/<resource>.ts` | One resource's contracts and handlers: `users`, `aliases`, `photos`, `groups`, `members`, `org-units`, `domains`, `roles`, `role-assignments`, `schemas`, `security`, `customer`, `chromeos`, `chromeos-commands`, `mobile`, `printers`, `printer-models`, `print-servers`, `buildings`, `calendar-resources`, `features`, `reports`, `transfers` |
| `src/asks.ts`, `src/takes.ts` | How a write asks or refuses, and its failures |
| `src/there.ts` | What a call names, read again and held to what the person read; the admin roles of a group |
| `src/lines/`, `src/words.ts` | The lines a person approves |
| `src/planned.ts`, `src/planned/` | The console capabilities not built yet: each contract with the input and output it will keep, and a handler refusing with `NotOffered` and its route |
| `src/contracts.ts` | Every contract, for workers that call this one (`google-admin/contracts`) |
| `src/served.ts` | Every handler, served together |
| `tests/` | Every function against stand-ins for connect and `approval-gate`, in Google's documented shapes (`tests/cases/`) |
| `live/fake.ts`, `live/calls.ts` | A fake Admin SDK answering those cases, and a script that calls every function once on a local engine, where what asks refuses without a person (see [`google-suite`](https://github.com/JustYannicc/iii-workers/blob/main/packages/google-suite/README.md#proving-a-google-worker-without-a-google-account)) |
