---
name: vercel
description: >-
  Reads a person's Vercel teams, projects, deployments, build logs and environment variable names, for any Vercel key they linked. Use it when a person asks what is deployed, why a deployment failed, or which variables a project has.
---

# vercel

This worker turns Vercel's API into functions that only read. Each one acts as one Vercel access token that a person linked through `connect` by naming where it is kept in the secret store; the worker itself holds no token. A person can link several tokens and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

One token can reach several teams. Which team a question is about is the `team` argument of each call, by id (`team_…`) or slug, as `vercel::teams::list` gives them. Left out, Vercel uses the token's own scope: the team a team-scoped token was made for, or the default team of a full-account token (`defaultTeamId` from `vercel::user::get`).

It needs `connect` running on the same engine and at least one linked Vercel token.

## When to Use

- A person asks what is deployed, or whether the last deployment of a project worked: `vercel::deployments::list` with `project`, or `vercel::projects::get`, whose `targets.production` is the deployment serving production.
- A deployment failed and the person wants to know why: `vercel::deployments::get` for its error, then `vercel::deployments::events` for the end of its build log.
- A person asks which environment variables a project has, or in which environments one is set: `vercel::env::list`.
- A person names a team you do not know: `vercel::teams::list`, then pass its slug or id as `team`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries; only they can link a working token.
- A function fails with `ServiceRefused` and HTTP 403 naming a scope: the project belongs to another team. Pass that team as `team`.

## Boundaries

- It never returns an environment variable's value, nor a project's deploy hook addresses. Nothing here can read them.
- It does not deploy, redeploy, promote, roll back, cancel, or change projects, domains or variables.
- It reads a finished build log. It does not follow a running build or read runtime (request) logs.
- It cannot link a token. A person does that on the Accounts page in iii's console (`connect::accounts::link` answers that page alone). Never ask anyone to paste a token into a chat.
- Lists come in pages: pass `next_cursor` back as `cursor` until it is null.

## Functions

- `vercel::user::get` — whose the token is, and the team it uses when a call names none.
- `vercel::teams::list` — the teams the token's user belongs to.
- `vercel::projects::list` and `vercel::projects::get` — a team's projects, or one with its repository, latest deployments and the deployment serving each environment.
- `vercel::deployments::list` and `vercel::deployments::get` — a team's deployments, newest first, by project, environment, state or branch; or one with its error and commit.
- `vercel::deployments::events` — a deployment's build log, the last lines by default, oldest first.
- `vercel::env::list` — a project's environment variable names, kinds and environments, without values.
