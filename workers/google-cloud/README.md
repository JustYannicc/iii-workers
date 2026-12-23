# google-cloud

Find and create Google Cloud projects, list and enable APIs, keep the APIs our Google services need switched on, and get the Google Sign-In setup steps for [Connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) and [mcp-client](https://github.com/iii-hq/workers/tree/main/mcp-client). Connect holds the Google account and sends each Cloud request. Setup works before anyone signs in.

## Install

After `pnpm install` at the repository root, pack and run both workers.

```sh
connect_bundle="$(pnpm pack-worker connect)"
cloud_bundle="$(pnpm pack-worker google-cloud)"
dir="$(mktemp -d)"
mkdir "$dir/connect" "$dir/google-cloud"
tar -xzf "$connect_bundle" -C "$dir/connect"
tar -xzf "$cloud_bundle" -C "$dir/google-cloud"
pnpm engine --with cron --with "$dir/connect" --with "$dir/google-cloud"
```

Run stock `mcp-client` too if you need its redirect URI.

## Quickstart

Use an existing project ID to get the Google Cloud console links and callback states. With project reads turned on in Connect, search for projects visible to the default account.

```sh
pnpm call google-cloud::oauth-clients::setup '{"project_id":"tokyo-rain-123"}'
# { "outcome": "unavailable_by_api", "links": { … }, "callbacks": { "connect": { … }, "mcp_client": { … } }, … }

pnpm call google-cloud::projects::list '{"query":"state:ACTIVE","limit":10}'
# { "projects": [ { "projectId": "tokyo-rain-123", "name": "projects/415104041262", "state": "ACTIVE", … } ], "next_page_token": null }
```

## Configuration

`pageSize` sets the default number of results per page for both lists. It defaults to 50 and accepts 1 through 200. `checkEveryMinutes` sets how often the [needed APIs](#needed-apis) are checked by themselves. It defaults to 60 and accepts 5 through 1440. Change them with `configuration::set` on `default-google-cloud` in the default Compose namespace, or `google-cloud` when running directly.

Service Usage has to be on in the Google OAuth app's project before this worker can reach it. The worker switches on the other APIs. A Google Workspace can limit how long an app that holds a Google Cloud scope stays signed in ([Set session length for Google Cloud services](https://knowledge.workspace.google.com/admin/security/set-session-length-for-google-cloud-services)), to between 1 and 24 hours. The four services below share a Google Cloud sign-in in Connect, apart from Gmail, Calendar and the rest. Each has one API origin and one additional scope beyond Google's sign-in scopes.

| Connect service | Use | Scope under `https://www.googleapis.com/auth/` |
| --- | --- | --- |
| `google-cloud` | Search and read projects, poll creation | `cloudplatformprojects.readonly` |
| `google-cloud-create` | Create projects | `cloudplatformprojects` |
| `google-cloud-services` | List enabled APIs, read one API's state | `cloud-platform.read-only` |
| `google-cloud-enable` | Enable APIs and poll enablement | `service.management` |

The [Resource Manager v3 discovery document](https://cloudresourcemanager.googleapis.com/$discovery/rest?version=v3) advertises only the broader `cloud-platform` and `cloud-platform.read-only` scopes. Whether Google grants and accepts the two narrower project scopes above is unverified. There is no automatic fallback to broader access. Enable project reads to poll creation and to resolve a project ID to its number for Service Usage.

[Service Usage v1](https://cloud.google.com/service-usage/docs/reference/rest/v1/services/enable) accepts `service.management` for enablement and polling. Listing requires a separate read scope. Supply `project_id` as the numeric part of `projects/<number>` from Resource Manager to skip the lookup. Google checks IAM permissions on the parent or target project.

## Needed APIs

Each Google service in Connect needs an API switched on in the Google Cloud project of the OAuth app people sign in through. The worker reads the project number from the app's client ID in `connect::clients::list`, takes the Google services registered in `connect::services::list`, and switches on what is missing. With several Google apps it does so in each project. `src/needed-apis.ts` holds the API of each service.

- **When:** at the start, when Connect says an account is connected, when a Google service registers with Connect, and every `checkEveryMinutes`. Once everything is on, Google is asked again only when another API is needed or a day has passed. Asks within five seconds become one look, and looks run one at a time.
- **As whom:** the connected accounts with `google-cloud-enable` on, the default first. One that Google does not let change the project, or that has to sign in again, is passed over for the next. With `google-cloud-services` on too, the account first reads which APIs are on. Otherwise it asks for all of them.
- **How:** up to 20 APIs go in one `batchEnable`, which Google applies whole or not at all. If Google refuses it, each API is asked for by itself, so one refusal does not keep the others off. An operation is waited for up to 20 seconds. One that takes longer is `switching_on` and is read again within about five minutes.

`google-cloud::apis::ensure` does this at once and always asks Google. A call made while another look runs shares its answer. `google-cloud::apis::status` gives the last result without asking Google. Both answer per project with `outcome`, the APIs, the accounts tried and, unless everything is on, one `message` for the person. `no_account` means that the Google account owning the project has to be connected. Google gives the same refusal when Service Usage is off in the project, so `message` then links to its page too.

After a look that ran by itself, the worker tells the person through [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify), once per change, when Google refuses every connected account or will not switch on an API, with a link that puts it right.

Google does not document what a second `enable` of an API that is on does. The worker relies on it changing nothing, both to tell a refused account from a refused API and when it cannot read the states first.

## Functions

Cloud calls take an optional `account` and use the default Google account when omitted. Both lists accept `limit` and `page_token`. Keep the other arguments unchanged and pass `next_page_token` back until it is null.

- `google-cloud::projects::list` searches projects visible to the account using an optional Resource Manager `query`. Recently created projects may take time to appear.
- `google-cloud::projects::get` reads the current project by `project_id` or number.
- `google-cloud::projects::create` starts creating a project with a permanent `project_id` and optional `display_name`, naming no organization or folder. The ID needs 6–30 lowercase letters, digits or hyphens. Start with a letter and end with a letter or digit. Google's docs say that without a parent, for an account in a Google Workspace or Cloud Identity domain, Google may place the project under that domain's organization, where its administrators see it. The finished operation's `response.parent` and `projects::get` say where it went. To create one inside a chosen organization or folder, use the Google Cloud console. Older domain-scoped IDs (`example.com:proj`) are read by project number.
- `google-cloud::services::list` lists enabled APIs for `project_id` or a project number.
- `google-cloud::services::get` reads one API's `state`, `ENABLED` or `DISABLED`, by its `service` name.
- Service names are `googleapis.com` services only; Marketplace and Endpoints services are enabled in the console.
- `google-cloud::services::enable` enables one to twenty distinct `services` such as `["drive.googleapis.com","gmail.googleapis.com"]` on that project. A single service uses `enable`. Several use one atomic `batchEnable` request.
- `google-cloud::apis::ensure` and `google-cloud::apis::status` take no arguments. See [Needed APIs](#needed-apis).
- `google-cloud::operations::get` checks either write. Pass the returned `api` and `name` with the same account. While `done` is false the operation is pending. Once true, check `error.code` before using `response`. Google's error message is not passed on, since it may echo the request; open the project in the console for the details. Polling enablement uses the enablement service, so the account needs it turned on. If a write loses its answer, check project or service state before retrying.
- `google-cloud::oauth-clients::setup` takes `project_id` and an optional list of product `services` to link in the API Library and returns console links, steps and callback states. It never contacts Google or checks whether the project exists.

## Google Sign-In Web clients

Setup returns `unavailable_by_api` because Google offers no public API to create, read or edit Google Sign-In Web clients or their authorized redirect URIs. IAM workforce clients and IAP clients serve different purposes. Use the links to configure Branding and Audience, then create a **Web application** under Clients or Credentials.

For a specific Google app, pass its `client_ref` from `connect::clients::list`. Match `connect_client.client_id` in Clients. With several usable apps and no selection, setup omits the ID and shows only shared callback guidance. An unknown or outdated reference returns `unknown` without choosing another app. `google_suite_missing` means Connect listed no Google suite. Check registration and run setup again. For `needed`, use Create client. Configure the scopes under Data Access.

Availability describes URL format. Setup does not check reachability. Each entry in `callbacks` reports `available` with an exact HTTPS `redirect_uri`, `no_public_callback` with a reason for an address Google refuses (HTTP, loopback, a raw IP address, a single-label, private or reserved name, a trailing dot, user info or a fragment), or `unknown` when the worker or its answer is unavailable. Register only available URIs under **Authorized redirect URIs**. Run setup again after correcting a missing callback.

- `connect` is the registration address from the Google suite in `connect::clients::list`. During a move it uses `next_redirect_uri` and `connect_sign_in` reports the current callback separately. Wait for the switch and verify the new address before signing in. Enter the client ID and secret directly on the Connections page.
- `mcp_client` comes from the top-level `callback_url` in `mcp-client::servers::list`. Check `III_MCP_CLIENT_PUBLIC_URL`. Create a separate Web application in the same project for all accounts and Google MCP servers. Store its secret in the secrets worker, share it with `mcp-client` and configure the reference, for example `secret://GOOGLE_MCP_CLIENT_SECRET`.

One Web application can also serve both workers if you add both redirect URIs. Match the scheme, case and trailing slash exactly. Allow minutes to hours for changes to propagate. Verify the saved redirect list in the console because Google provides no public API to read it back. The worker accepts neither URI as input and never returns the MCP server inventory.

For each remote Google MCP server (`https://<service>.googleapis.com/mcp`), enable the product API on the project with `google-cloud::services::enable` or the API Library. Use the IAM link to have an administrator grant `roles/mcp.toolUser` and the resource's own IAM permissions. The worker makes no IAM changes.

## Permissions

Agents may call `google-cloud::apis::ensure` and `google-cloud::apis::status`. The other eight calls require approval under the supplied policy. Project creation and API enablement are writes. `apis::ensure` takes no argument and changes only the project of the person's own OAuth app, so it needs no approval. Only looks that run by themselves message the person, never a call. No call links billing, uses a newly enabled API or changes OAuth clients. The worker keeps function payloads out of traces.
