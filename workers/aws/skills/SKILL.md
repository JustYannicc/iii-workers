---
name: aws
description: >-
  Works in a person's AWS accounts through their IAM Identity Center access portal: lists the accounts and roles they may use and which are production, and runs a script through AWS's managed MCP server only once a person has approved exactly that script. Use it when a person asks about their AWS resources or wants something read or done in an AWS account.
---

# aws

This worker turns a person's AWS access portal into functions. A person connects a sign-in once, through `connect`, which keeps it; the worker holds no credential, and every request is signed by connect as the role a call chooses. Every function takes `account`, the name of that sign-in (such as `work`); the AWS account a call acts in is `aws_account` (a twelve-digit id or a name), and `role` is a role assigned there.

## When to Use

- A person asks what AWS accounts or roles they have, or which are production: `aws::accounts::list`; `aws::accounts::refresh` when access changed.
- Something has to be read or changed in AWS: `aws::script::prepare` with the account, role, `region` (such as `us-east-1`) and `aws___run_script`'s arguments (`{ "code": "…" }`, Python that calls AWS through `call_boto3`); show the person its `summary`, then call `aws::script::run` with `approval` exactly as it came back. It runs only once the person allows that call. Anything AWS's APIs do is in reach, as far as the role allows.
- A script answered with a task still working: `aws::tasks::get` with its task id, as the same account and role; it reads and needs no approval.
- `NotShownWhole` or `HiddenCharacters`: the person could not see the whole script as it would run; split it into shorter scripts (each string up to 256 characters, no names like `token` or `secret` as keys), or write it without invisible or reordering characters.
- A person wonders whether a role works: `aws::access::check`.
- A person wants a default for reads, or an account marked as production: `aws::default::set`, `aws::production::set`.
- A person has to sign in, or sign in again: `aws::sign-in` gives the link; only they open it.
- `ChooseTarget`: name the account by id and a role from `aws::accounts::list`; never guess one.
- `NeedsPersonApproval`: the person has not allowed this very call (its `reason` says why); ask them, do not retry.
- `NotAsApproved` or `QuoteGone`: something changed or the approval lapsed; prepare it again and show the person the new summary.
- `ServiceUnavailable` saying the tool may have run: check in AWS before asking again.
- `SignInRequired` or `AccountNotFound`: give the person the `sign_in_url`.
- `ConnectNotReady`: the engine's connect does not know AWS (one without an Identity Center sign-in), so nothing that reaches AWS works; tell the person.

## Boundaries

- A script can change anything the role may: pick the least role that does the job, and say what the script does before preparing it.
- A default never fills a script's target, and an approval is used once.
- Never put a key, secret or token in `arguments`: such calls are refused. Secret keys, session tokens and presigned links' signatures written into answers come back as `[withheld]`; that is a best-effort match: if a script can read the role's temporary credentials in AWS's sandbox (AWS does not say), it can print them in a form the match misses.
- No console links, no access keys, no presigned links: `aws::console::open` and `aws::credentials::get` refuse.
- What only the root user or the console does refuses with `NotPossible`, saying what to do instead: the root user (`aws::root::manage`), closing a standalone or management account (`aws::account::close`), IAM access to billing (`aws::billing::access`), payment methods (`aws::payment-methods::change`), the support plan (`aws::support::plan`).
- Moving objects between S3 and iii's storage (`aws::objects::download`, `aws::objects::upload`) and the portal's other applications (`aws::applications::list`) refuse, naming what each needs.
- AWS decides what a role may do; approval never widens it.

## Functions

- `aws::accounts::list` — the accounts, roles, production marks and default of a sign-in
- `aws::accounts::refresh` — read the accounts and roles again from AWS
- `aws::accounts::check` — read again every sign-in not read for a while; runs on a schedule
- `aws::default::set` — save or clear the default account and role for reads
- `aws::production::set` — mark an account as production or not, by id
- `aws::access::check` — whether a role in an account works, by listing the server's tools
- `aws::tasks::get` — AWS's aws___get_tasks: the status of a long-running script's task
- `aws::script::prepare` — offer an approval for AWS's aws___run_script, the script shown whole
- `aws::script::run` — run a prepared script, once, on a person's allow
- `aws::objects::download` — refuses: a presigned link would leave connect
- `aws::objects::upload` — refuses: a presigned link would leave connect
- `aws::on-accounts-changed` — event: accounts or roles assigned or taken away; observe it
- `aws::sign-in` — the link a person opens to sign in; method oauth refuses, saying why
- `aws::console::open` — refuses: a console link is a session
- `aws::credentials::get` — refuses: access keys are credentials
- `aws::mfa::register` — refuses: MFA is the person's own sign-in
- `aws::applications::list` — refuses: the portal's Applications tab has no API; its route is web-sessions
- `aws::root::manage` — refuses: the root user's email, password, keys and MFA are the root user's
- `aws::account::close` — refuses: a standalone or management account closes only in the console
- `aws::billing::access` — refuses: turning on IAM access to billing needs the root user
- `aws::payment-methods::change` — refuses: AWS has no API that changes a payment method
- `aws::support::plan` — refuses: the support plan changes only in the console

## Observing events

`aws::on-accounts-changed` is raised when AWS accounts or roles were assigned to a sign-in or taken away since the last look: by `aws::accounts::refresh`, by the check that runs every hour and reads again each sign-in not read for `check_every_hours`, or by any call that reads an account's roles again before it runs and finds them changed. It is raised at least once per change, while fewer than 50 changes wait to be raised. Observe it to tell a person their access changed, or to refresh a view; do not poll `aws::accounts::list` for it. It carries the sign-in, the account ids added and removed, and the roles added and removed per account. A sign-in that needs a person again is connect's event, `connect::accounts::on-changed`.

```ts
worker.registerFunction("inbox::aws-access-changed", async ({ input }) => {
  await tell(`AWS access changed for ${input.sign_in}`, input);
  return null;
});
worker.observe(
  { function_id: "aws::on-accounts-changed" },
  "inbox::aws-access-changed"
);
```
