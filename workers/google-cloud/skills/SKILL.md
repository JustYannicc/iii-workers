---
name: google-cloud
description: >-
  Find or create Google Cloud projects, enable APIs, see whether the APIs our Google services need are switched on, check progress or guide someone through Google Sign-In Web client setup for Connect and mcp-client.
---

# google-cloud

Cloud calls use one Google account in Connect. Supply `account` to choose it or omit it for the default. Each service is opt-in. Turn on project reads to poll creation and resolve project IDs to numbers for Service Usage.

## When to Use

- Search visible projects, then use `projects::get` for the latest state. Continue either list with `next_page_token` as `page_token` until null.
- Check one API with `services::get` before enabling it; enable one to twenty distinct APIs in `services` on a known project.
- When a Google call fails because its API is off, read `apis::status`. The needed APIs are switched on without anyone asking, so call `apis::ensure` only to retry at once. For `no_account`, give the person `message`. `switching_on` and `unavailable` are looked at again within minutes. `incomplete` lists what is off in `refused`. The worker messages the person itself about `no_account` and lasting refusals, so do not send them a second message.
- Creation names no organization or folder, but Google may place a Workspace or Cloud Identity account's project under its domain's organization. Report `response.parent` from the finished operation. A project inside a chosen organization or folder is created in the console.
- Poll either write with its `api` and `name` on the same account. Wait for `done` and check `error.code` before reporting success. Polling enablement needs the account's enablement service on. Check current state before retrying a write whose answer was lost.
- For `AccountNotFound` or `SignInRequired`, give the person the returned sign-in link.

## Boundaries

- `unavailable_by_api` means a person must use the console links. Google Sign-In Web clients and their redirect URIs cannot be managed through a public API. IAM workforce and IAP clients do not work for this.
- Match the chosen Google app by `connect_client.client_id`. When several apps are saved, use their `client_ref` from `connect::clients::list` to request the chosen one. Never infer the choice from list order or default. If the Google suite is missing, check registration first. Only the console can confirm saved redirects. Changes can take minutes to hours.
- For Google MCP servers, enable the product API and hand off `roles/mcp.toolUser` and resource permissions to an administrator through the IAM link.
- Use only the exact `available` redirect URIs in `callbacks.connect` and `callbacks.mcp_client`. When `connect_sign_in` appears, sign-ins still use the previous address. Wait for the switch and verify reachability before sign-in. For `no_public_callback` or `unknown`, show the reason and recheck with the named worker. Never guess a callback.
- Use a separate Web application in the same project for mcp-client across all accounts and Google MCP servers. A shared Web application can instead register both URIs. The operator stores the secret directly and gives mcp-client a reference. Never ask for a secret in chat.
- A write refuses a call with a field it does not take ("it takes no field …") and does nothing: correct the name and call again.

## Functions

- `google-cloud::projects::list` — Search the account's visible projects.
- `google-cloud::projects::get` — Read one project by ID or number.
- `google-cloud::projects::create` — Start creating a project with a permanent ID.
- `google-cloud::operations::get` — Check project creation or API enablement.
- `google-cloud::services::list` — Find enabled APIs on a project.
- `google-cloud::services::get` — Read whether one API is enabled.
- `google-cloud::services::enable` — Start enabling one API or a batch.
- `google-cloud::apis::ensure` — Switch on every API our Google services need, in the OAuth app's project.
- `google-cloud::apis::status` — Read how that last ended, without asking Google.
- `google-cloud::oauth-clients::setup` — Get console steps, links and callback states without changing anything.
