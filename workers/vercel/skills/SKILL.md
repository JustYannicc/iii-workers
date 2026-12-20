---
name: vercel
description: >-
  Reads a person's Vercel teams, projects, deployments, build logs and environment variable names, for any Vercel key they linked. Use it when a person asks what is deployed, why a deployment failed, or which variables a project has.
---

# vercel

This worker only reads. It needs `connect` on the same engine and a Vercel account linked through **Connections** in iii's console. Connect adds the token to each request. Every function takes the account name as `account` and uses the default account when omitted.

One account can reach several teams. For projects, deployments and environment variables, pass `team` by id (`team_…`) or slug from `vercel::teams::list`. Without it, Vercel uses the token's team or, for a full-account token, the default team (`defaultTeamId` from `vercel::user::get`).

## When to Use

- A person asks what is deployed, or whether the last deployment of a project worked: `vercel::deployments::list` with `project`, or `vercel::projects::get`, whose `targets.production` is the deployment serving production.
- A deployment failed and the person wants to know why: `vercel::deployments::get` for its error, then `vercel::deployments::events` for the end of its build log.
- A person asks which environment variables a project has, or in which environments one is set: `vercel::env::list`.
- A person names a team you do not know: `vercel::teams::list`, then pass its slug or id as `team`.
- On `AccountNotFound`, check the requested `account` against `available`. Ask which account to use if unclear. If the intended account is missing, direct the person to **Connections** → **Vercel**.
- On `SignInRequired`, direct the person to **Reconnect** on that account's row in **Connections**. Keep the requested account.
- On `ServiceRefused`, use `status` and Connect's `reason`. Connect omits Vercel's message. A 403 alone tells you neither which team owns a resource nor whether the token expired. Check the intended team and the account's access.

## Boundaries

- It never returns an environment variable's value, nor a project's deploy hook addresses. Nothing here can read them.
- It does not deploy, redeploy, promote, roll back, cancel, or change projects, domains or variables.
- It reads a finished build log. It does not follow a running build or read runtime (request) logs.
- Only the person links a token. In **Connections**, they select **Vercel**, paste the token into the key field and press **Connect Vercel**. Keep tokens out of chat and commands.
- Lists come in pages: pass `next_cursor` back as `cursor` until it is null.

## Functions

- `vercel::user::get` — whose the token is, and the team it uses when a call names none.
- `vercel::teams::list` — the teams the token's user belongs to.
- `vercel::projects::list` and `vercel::projects::get` — a team's projects, or one with its repository, latest deployments and the deployment serving each environment.
- `vercel::deployments::list` and `vercel::deployments::get` — a team's deployments, newest first, by project, environment, state or branch; or one with its error and commit.
- `vercel::deployments::events` — a deployment's build log, the last lines by default, oldest first.
- `vercel::env::list` — a project's environment variable names, kinds and environments, without values.
