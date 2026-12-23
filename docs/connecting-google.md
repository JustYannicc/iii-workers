# Connecting the Google suite

What an engine needs before its Google workers act for real accounts: `gmail`, `google-drive`, `google-docs`, `google-sheets`, `google-slides`, `google-forms`, `google-calendar`, `google-contacts`, `google-meet`, `google-photos` and `google-admin`. Every one of them was proven against a stand-in for connect and a fake of its Google API (see [`packages/google-suite`](https://github.com/JustYannicc/iii-workers/blob/main/packages/google-suite/README.md#proving-a-google-worker-without-a-google-account)); none has signed in to Google. This page is for whoever runs the engine and for the people who connect their accounts.

## One OAuth client for the whole suite

Google lets no app register itself, so the engine's operator registers one OAuth client once and gives it to connect; every Google service of the suite then signs in through it. The steps are connect's ([Setting up a suite that needs an OAuth app](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)); for Google:

1. In a Google Cloud project, **APIs & Services → Credentials**, start with the client (step 3). The product APIs need no visit to the API Library: once an account that may change the project has Google Cloud connected, [`google-cloud`](https://github.com/JustYannicc/iii-workers/blob/main/workers/google-cloud/README.md#needed-apis) switches on every API the running Google workers need, and again when a new one appears. Without it, enable them by hand: Gmail API, Google Drive API, Google Docs API, Google Sheets API, Google Slides API, Google Forms API, Google Calendar API, People API, Google Meet REST API, Google Photos Picker API, Photos Library API, YouTube Data API v3, Google Health API, Admin SDK API; and the Cloud Pub/Sub API only if Gmail or Forms watches will be used (below). An API that is off makes its service's calls fail with Google's 403, while the sign-in itself works.
2. **OAuth consent screen** (in the newer console, **Google Auth Platform → Branding, Audience, Data access**): user type _External_, or _Internal_ when every account is in one Workspace or Cloud organization, and the scopes below.
3. **Credentials → Create OAuth client ID**, type _Web application_, authorized redirect URI `<public_url>/connect/callback`, where `public_url` is connect's setting: the address a person's browser reaches the engine's `http` worker at, over HTTPS (`connect::clients::list` shows the exact address). Google refuses a redirect that is not HTTPS unless it is `localhost`, one whose host is an IP address (loopback aside), and one whose host is not under a public suffix: a private name such as `.internal`, `.lan` or `.home.arpa` is refused, so use a name under a real domain even when it resolves only inside a VPN.
4. In iii's console, open **Connections** and find Google and choose **Add account**. Enter the client ID and client secret there. Connect keeps the secret in the engine's secret store.

**Publishing state.** An _Internal_ app (one Workspace or Cloud organization) needs neither test users nor verification. An _External_ app in _Testing_ has its sign-ins end after seven days and only listed test users can sign in. Published but unverified, every consent shows a warning, and at most 100 new users can get past it. Several scopes below are _restricted_ (`drive`, the Gmail scopes): verification for them includes a security assessment. So use _Internal_ where every account is in one Workspace, and otherwise press **Audience → Publish app** before connecting anyone.

## Scopes per service

One press covers every service that runs. **Add account** on Google's row in **Connections** lists them under **What it may do**, all ticked, and asks Google for what stays ticked. Google Cloud and Google Health each get a page of Google's and a grant of their own, right after the first ([why](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#suites-kept-apart)). The table lists the permissions each service needs.

Every sign-in also asks for `openid` and `https://www.googleapis.com/auth/userinfo.email`, which tell connect who signed in. The rest, all under `https://www.googleapis.com/auth/`:

| Service (connect id) | Worker | Scopes | Additional requirements |
| --- | --- | --- | --- |
| `gmail` | `gmail` | `https://mail.google.com/` (as written, not under the prefix), `gmail.settings.basic` | — |
| `google-drive` | `google-drive` | `drive`, `drive.apps.readonly` | — |
| `google-docs` | `google-docs` | `documents` | File functions (copy, rename, move, trash, details, versions, publish, share, approvals, export) also need the `google-drive` worker running and Google Drive turned on |
| `google-sheets` | `google-sheets` | `spreadsheets` | — |
| `google-slides` | `google-slides` | `presentations` | Rename, copy, trash, share and export also need the `google-drive` worker running and Google Drive turned on |
| `google-forms` | `google-forms` | `forms.body`, `forms.responses.readonly` | Rename, copy, trash and adding an editor also need the `google-drive` worker running and Google Drive turned on |
| `google-calendar` | `google-calendar` | `calendar` | — |
| `google-contacts` | `google-contacts` | `contacts`, `contacts.other.readonly` | — |
| `google-contacts-directory` | `google-contacts` | `directory.readonly` | Workspace accounts only |
| `google-meet` | `google-meet` | `meetings.space.readonly`, `meetings.space.created`, `meetings.space.settings` | — |
| `google-photos` | `google-photos` | `photospicker.mediaitems.readonly` | — |
| `google-photos-library` | `google-photos` | `photoslibrary.appendonly`, `photoslibrary.readonly.appcreateddata`, `photoslibrary.edit.appcreateddata` | — |
| `google-admin` | `google-admin` | `admin.directory.user`, `admin.directory.user.security`, `admin.directory.group`, `admin.directory.orgunit`, `admin.directory.domain`, `admin.directory.rolemanagement`, `admin.directory.userschema`, `admin.directory.customer`, `admin.directory.device.chromeos`, `admin.directory.device.mobile`, `admin.chrome.printers`, `admin.directory.resource.calendar`, `admin.reports.audit.readonly`, `admin.reports.usage.readonly`, `admin.datatransfer` | Requires an administrator role |

Connections lists the services offered by running workers. Turning a service on later asks Google again for everything the account has on, so the new grant holds all of it. Connect does not re-check an account's scopes when a service starts asking for more: an account connected before a scope was added gets Google's 403 instead of a sign-in link, and signs in again. An account connected before Gmail, Calendar and YouTube (changes) asked for full access keeps working, but should its records be lost, those services come back only with a new sign-in. Google Cloud and Google Health now have a sign-in of their own: an account that had them on adds them once more with **Add all**. So connect the accounts once the worker versions to be run are settled.

## What only the account's owner can do

- In **Connections** in iii's console, choose **Add account** for Google, untick under **What it may do** what this account should not use, sign in, select the account at Google and tick every box on each page that follows. What Google did not grant stays off and the account's row names it. **What it may do** in the account's menu asks for everything missing in one press, and changes what is left out.
- **If Google shows an error page instead of the permissions**, it refused the whole request and sends nobody back. On **Connections**, the waiting sign-in names the services only some accounts can use, such as Google Admin, and goes on without them in one press, or offers **Choose fewer services**. An app in _Testing_ may also be refused for asking for too many permissions at once.
- Untick **services only some accounts can use** where they do not apply; the list says which. Google Admin needs an admin role in a Workspace: another Workspace account may be able to consent, but Google then answers every call with 403, which the worker reports as `ServiceRefused`; a custom role with the needed privileges is enough. A private Gmail account leaves Google Admin and Google Contacts directory off by itself.
- **Google Cloud may have to be signed in again every day** on a Workspace account. Only Google Cloud's own row asks for it; Gmail and the rest go on. A Workspace administrator can exempt the app: Admin console → Security → Google Cloud session control, with the app among the trusted apps and **Exempt Trusted apps** ticked.
- **A Workspace's own controls**: a Workspace administrator may have to allow the app (Admin console → Security → Access and data control → API controls → Manage app access) before its users can consent. An app nobody configured cannot reach services the administrator set to _Restricted_; mark it _Trusted_ there.

## Beyond the API: routes that need more than a sign-in

Each worker lists, beside what it does through Google's API, the capabilities a person has in the product that the API lacks. Those that are not built yet are functions that refuse with the route named. These need setup outside the workers:

- **Mail through iii's `email` worker** (plain sending, folders, new-mail events by IMAP IDLE): a Gmail account is an `email` account on `imap.gmail.com:993` and `smtp.gmail.com:587`. Today that takes an app password in `email`'s configuration. With an OAuth login (offered upstream as [iii-hq/workers#2112](https://github.com/iii-hq/workers/pull/2112)), it takes something that answers `auth::get_token` for `email::<account>` with the account's Google access token. Every new Gmail sign-in has the scope it needs (`https://mail.google.com/`).
- **Google's own pages through iii's `browser` worker** (for example Meet in-call actions, some Gmail, Calendar, Docs and Admin console settings): the account must be signed in to Google in the browser worker's profile by a person. That is a full session on the engine, far more than any OAuth scope; decide per account before doing it.
- **A person's own Google Photos library through web-sessions**: Google Photos' own pages at photos.google.com, signed in as the person, through the shared web-sessions route that connect holds the sign-in for; the same full-session caution applies. Its scheduled Takeout archives are found through `google-photos::exports::list`, which needs Google Drive turned on for the same account.
- **Push notifications, Gmail and Forms**: `gmail::watch::start` and `google-forms::watches::create` are built and deliver to a Cloud Pub/Sub topic: enable the Cloud Pub/Sub API, create a topic in the OAuth client's project, and allow Google's notifier to publish to it (as publisher: `gmail-api-push@system.gserviceaccount.com` for Gmail, `forms-notifications@system.gserviceaccount.com` for Forms). Getting those notices into the engine needs a subscriber, not built yet. <!-- check-public: allow Google's documented Gmail and Forms notification accounts -->
- **Push notifications, Calendar and Drive**: their watches need a public HTTPS address Google can reach, through iii's `http` and `tunnel` workers; they are functions that refuse with that route named. Until then the workers read changes again on request.

## On the engine

- Run `connect` with `public_url` set (and iii's `state`, `secrets`, `http`, `cron`), then the Google workers wanted. `gmail` also needs iii's `state` and `cron`, for scheduled sends and snoozes. `google-docs`, `google-slides` and `google-forms` need `google-drive` running beside them for their file functions (`ServiceUnavailable` without it).
- Append `gmail::workflow::sweep` to the `deny` setting of the [`agent-guard`](https://github.com/JustYannicc/iii-workers/blob/main/workers/agent-guard/README.md#configuration) worker, keeping the list it has (`agent-guard::status` shows it): the setting is the whole list, so one that names only the sweep drops every default. `iii-effect-workflow` registers the sweep, so `gmail`'s `iii-permissions.yaml` cannot name it.
- A Drive folder as a `storage` bucket (offered upstream as [iii-hq/workers#2114](https://github.com/iii-hq/workers/pull/2114)) needs that `storage` and `google-drive` serving its provider contract; not built yet.
