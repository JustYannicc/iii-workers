# aws

Your AWS accounts on the engine through IAM Identity Center: the accounts and roles your access portal assigns you, which of them are production, a default, the status of AWS's long-running tasks through AWS's managed MCP server, and a script function that no agent runs. It holds no credential. The portal sign-in belongs to [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). Each request to AWS goes through `connect::request`, and connect signs it as the role the call chose, so the role's keys never reach this worker. The account and role picker is a page in iii's console, and a change in what a sign-in may use is an event.

Connect signs a person in to AWS through IAM Identity Center and signs each request to AWS's MCP server with SigV4, as the role a call names ([what connect does](#what-connect-does-and-what-it-does-not)). A connect without that refuses the worker's description, and every function that reaches AWS then refuses with `ConnectNotReady`, saying so.

## Install

```sh
iii call compose::add worker=aws worker=connect
```

It also needs iii's `state` worker (the saved choices) and `cron` (the scheduled check).

## Quickstart

With a sign-in connected (below):

```sh
iii call aws::accounts::list account=work
# { "sign_in": "work", "accounts": [ { "account_id": "123456789012", "account_name": "sandbox",
#   "roles": ["ReadOnly", "Admin"], "production": false }, … ], "default": null, "refreshed_at": "…" }

iii call aws::access::check account=work aws_account=sandbox role=ReadOnly
# { "works": true, "text": ["AWS's MCP server offers 8 tools to this role."], … }

```

`aws::script::run` refuses every call for now ([below](#a-script-administers)): the person runs the script themselves in AWS, as that role.

## Configuration

Entry `default-aws` in the default Compose namespace (`aws` when started directly). Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `production_words` | `["prod", "production"]` | An AWS account whose name contains one of these as a word of its own (`shop-prod`, `ShopProd`) is marked as production; write them in lowercase letters and digits. A change applies at once to every account without a mark a person set, which wins over the name |
| `tool_call_minutes` | `15` | How long a call to AWS's MCP server may take before the worker stops waiting. A call that gets no answer may still have run, and its failure says so |
| `check_every_hours` | `6` | How often each sign-in's accounts and roles are read again, raising `aws::on-accounts-changed` for what changed |

```json
{
  "id": "aws",
  "value": {
    "production_words": ["prod", "production", "live"],
    "check_every_hours": 12
  }
}
```

What a person chooses about their accounts is kept per sign-in in iii's `state` worker (scope `aws`, key `account/<id>`): the production marks, by AWS account id, the default account and role, and the last list of accounts and roles. None of it is a credential. The id is the one connect gave the sign-in (`account_id` in `connect::accounts::get`). Renaming the sign-in on **Connections** or signing in again keeps it, so the choices stay, and another sign-in that takes the old name gets none of them. A sign-in removed and connected again gets a new id and starts over; the removed one's entry stays in `state`, read by nobody. When `state` does not answer, a call fails with `ServiceUnavailable`: it never goes on as if nothing were marked. A sign-in renamed while its accounts are read, with another one taking its name, fails the same way, and nothing is saved. Someone else signing in again at the same portal under the same name is not told apart: connect does not name the person ([what connect does not do](#what-connect-does-and-what-it-does-not)).

### Choices saved by an earlier version

Earlier versions kept the choices under the sign-in's name (`choices/<name>`), so a rename lost them. The worker takes them over to the sign-in's id: the production marks, the default account and role, the last list and any change not yet told. It takes only an entry under the name the sign-in has at that moment, saved for that very account: the same access portal, connected at the same time. That happens:

- **when the worker starts,** for every AWS sign-in connect has, one that has expired included. While connect or `state` does not answer, it tries again every 5 seconds for a minute;
- **on any call that looks up the sign-in,** also one refused because the person has to sign in again;
- **at every scheduled check,** each hour, for every sign-in.

Until the first of these has worked, a rename still loses the choices. That is normally the first seconds after the updated worker starts, and up to the next check when connect or `state` was away for that whole minute. So let the worker start before you rename a sign-in.

- **A sign-in renamed before its choices were taken over** starts with nothing marked. Its old entry is left as it is and goes to nobody, and no message says so: check your production marks after the update. Renaming the sign-in back to its old name, using it once and renaming it again brings the marks over.
- **Going back to an earlier version:** the entry under the name is kept, marked `taken_over`, so that version finds the choices as they were at the update, as long as the sign-in still has that name. Marks made since are not in it: check them before you rely on them there. After updating again, the marks that version saved join the newer ones; where the two differ, the account is production. The newer default stays.
- **A connect from before account ids** gives no id. Every function that needs the choices then refuses with `ConnectNotReady`, and nothing saved is touched. If such a connect ran for a while and rewrote a sign-in, the next connect gives it a new id, and its choices start over.

### Connect a sign-in

Open **AWS** in iii's console. If you already have several sign-ins and no default, choose one by name. An empty list of AWS accounts means the portal has no assignments for that sign-in. You can refresh the list after your administrator assigns a role.

To connect for the first time, open your AWS access portal, choose **Access keys** for a permission set and find **IAM Identity Center credentials**. Paste the **SSO Start URL** into the AWS page in iii. The sign-in gets the next free name, starting with `main`; you can rename it on **Connections** at any time, and its production marks and default role stay.

Enter the **SSO Region** unless the URL already names it. Connect takes the start URL in each of AWS's forms: `https://d-0123456789.awsapps.com/start` or a chosen `https://<name>.awsapps.com/start`, which need the region; and the dual-stack `https://<instance>.portal.<region>.app.aws` or IPv4 `https://<instance>.<region>.portal.amazonaws.com`, whose address names the region, so the field stays empty. That region can differ from the region your resources are in.

Choose **Connect AWS**, then **Open AWS's page**. Check that the code in the new tab matches the one in iii before you approve. Sign in as your organization normally asks. Leave the AWS page in iii open. It checks the result every few seconds and loads your accounts when connected. If the code expires or AWS declines the sign-in, the page tells you why and lets you try again. Connect keeps the sign-in and renews it.

When a sign-in expires, the form says which one it renews. If you already renewed it in another tab, choose **Check sign-in again**. Removing the account before you submit the renewal stops it from being recreated.

Identity Center registers a public client for each sign-in automatically. Your organization decides what each role may do.

## What a person can do in AWS

What this worker covers is the IAM Identity Center access portal and AWS's managed MCP server. Everything else in AWS is a Python script that calls AWS's APIs as the role the person chose, as far as that role allows: `aws::script::run`, which would run it, refuses every call for now, so the person runs it themselves in AWS ([below](#a-script-administers)). Every function takes `account`, the name of a connected sign-in, and uses the default one without it. The AWS account a call acts in is `aws_account` (its twelve-digit id or its name, in any case), and `role` is a role assigned to you there.

| Through the API | Through another route              | Not possible |
| --------------- | ---------------------------------- | ------------ |
| 9               | 4, each refusing with `NotOffered` | 9            |

**Through the API (9)**, each through connect's AWS sign-in:

| Capability | Function |
| --- | --- |
| See the accounts and roles assigned to you, and which are production; find one by name | `aws::accounts::list` |
| Read them again when access changed; every `check_every_hours` on its own | `aws::accounts::refresh`, `aws::accounts::check` |
| Be told when an account or role was assigned or taken away | `aws::on-accounts-changed` |
| Save a default account and role for reads, or clear it | `aws::default::set` |
| Mark an account as production, or not | `aws::production::set` |
| Check that a role works: an MCP session as it, listing the server's tools, running none | `aws::access::check` |
| Follow a script that is still running | `aws::tasks::get` |
| Sign in through the access portal | `aws::sign-in` |
| Sign in again, or sign out | connect: `connect::accounts::sign-in`, `connect::accounts::remove` |

**Through another route (4).** Each function is defined with the input and output it would have, and fails with `NotOffered`, saying what it needs:

| Capability | Function | Route |
| --- | --- | --- |
| Get an object from S3 into iii's storage | `aws::objects::download` | Connect fetching it, or an S3-backed storage bucket whose requests connect signs ([what connect does not do](#what-connect-does-and-what-it-does-not)). A presigned link is a credential as the role, and handing it to `web` would put it in that worker's input and traces |
| Put an object from iii's storage into S3 | `aws::objects::upload` | The same |
| Anything AWS's APIs do, in one account, as one role, in a Region (EC2, S3, IAM, costs, Organizations, support cases on a plan that has the Support API, reading payment methods, closing a member account from the management account), as far as the role allows | `aws::script::run` | A call the person makes themselves, which iii cannot yet tell apart from one an agent released ([below](#a-script-administers)); until then the person runs the script in AWS |
| The portal's Applications tab | `aws::applications::list` | [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions): the portal described as a site, signed in once by the person on Connect's page, the tab read as that account. The portal's API lists accounts and roles only |

**Not possible (9).** Each still has a function, which fails with `NotPossible`, saying why and what to do instead:

| Capability | Function | Why |
| --- | --- | --- |
| Open the console as a role | `aws::console::open` | The sign-in link is a session as the role |
| Access keys for the CLI | `aws::credentials::get` | They are credentials |
| The person's own MFA devices | `aws::mfa::register` | The person's own sign-in |
| AWS's own OAuth sign-in to its MCP server | `aws::sign-in` with `method: "oauth"` | One role per sign-in ([AWS](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/oauth-authentication.html)); use `mcp-client` for that |
| The root user's email address, password, access keys, MFA | `aws::root::manage` | A standalone account's need root credentials ([root tasks](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks)). In an organization with all features, the management account or a delegated administrator updates a member account's root email and removes its root password, access keys and MFA ([centralized root access](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#id_root-user-access-management)); whether a script in AWS's sandbox reaches those AWS does not document |
| Close a standalone or management account | `aws::account::close` | AWS documents closing a standalone account only in the console, as the root user, and Organizations' `CloseAccount` cannot close the management account ([closing an account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-closing.html)). A member account closes from the management account or a delegated administrator ([root tasks](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks)), which the person does in AWS |
| Turn on IAM access to billing | `aws::billing::access` | Root credentials only ([root tasks](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks)) |
| Add, change or remove a payment method | `aws::payment-methods::change` | AWS documents `ListPaymentInstruments` and `GetPaymentInstrument` as API operations, and creating, updating and deleting one as permission-only actions no API operation invokes ([AWS Payments](https://docs.aws.amazon.com/service-authorization/latest/reference/list_payments.html)) |
| Change the AWS Support plan | `aws::support::plan` | AWS documents it in the Support Plans console only ([Change AWS Support Plans](https://docs.aws.amazon.com/awssupport/latest/user/changing-support-plans.html)). Support cases are the Support API on a Business Support+, Enterprise Support or Unified Operations plan ([About the Support API](https://docs.aws.amazon.com/awssupport/latest/user/about-support-api.html)) |

**AWS's tools.** The tool names are AWS's own, from [Understanding the AWS MCP Server tools](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/understanding-mcp-server-tools.html). The server's knowledge tools (documentation, regions, skills) act on no account. Of its three API tools, the worker calls `aws___run_script` and `aws___get_tasks`; it never calls `aws___get_presigned_url`, whose answer is a presigned link. What AWS documents and what it does not:

- `aws___run_script` runs Python "in a sandboxed environment with AWS API access"; the sandbox "inherits your IAM permissions but has no network access" ([AWS](https://aws.amazon.com/blogs/aws/the-aws-mcp-server-is-now-generally-available/)). Its input schema is not in AWS's docs: AWS's own client code sends `{ "code": "…" }`, a script whose last expression is its result, calling AWS through `call_boto3(service_name=…, operation_name=…, params=…, region_name=…)` ([aws/agent-toolkit-for-aws](https://github.com/aws/agent-toolkit-for-aws)). The worker passes the arguments as given and checks no names.
- The Region: "the AWS_REGION metadata parameter sets the default Region for AWS operations. Without AWS_REGION, operations default to us-east-1" ([Setting up the AWS MCP Server](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/getting-started-aws-mcp-server.html)); AWS's own proxy sends such metadata in the MCP request's `_meta` ([mcp-proxy-for-aws](https://github.com/aws/mcp-proxy-for-aws)), and so does this worker. That AWS's server reads `_meta.AWS_REGION` from a `tools/call` sent this way is not verified: if it does not, the script runs in the server's default Region while the card shows the approved one. Every approval names one (`region`), and the person reads it. A script can still name another Region in a call (`region_name=`); the line the person reads shows the script whole, so they see that too.
- How long a script may run, and `aws___get_tasks`'s argument names, are not documented.
- approval-gate's card shows nested values up to 64 levels deep (`person-approval`'s copy of its rule), so `arguments.code` is shown whole when it is 256 characters or fewer; the gate's own rendering of a nested string has not been checked on a running gate.

**Which account and role a call means.** A name two accounts share, an account not assigned, and a role not assigned in it are refused with `ChooseTarget`: nothing is guessed. For a read, an account with one role needs no role named; an approval, an access check and a default name the role. Without an account only a saved default fills it, and only for reads. Right before every tool call the worker asks the portal again for the roles in that account. If the role was taken away since the last listing, the call is refused and the listing corrected.

## Events

| Event | Raised when |
| --- | --- |
| `aws::on-accounts-changed` | AWS accounts or roles were assigned to a sign-in or taken away since the last look: by `aws::accounts::refresh`, the hourly check, or any call that reads an account's roles again before it runs and finds them changed. It carries the sign-in, the account ids added and removed, and the roles added and removed per account |

AWS sends nothing when assignments change, so the check reads again at the pace `check_every_hours` sets. A change is kept with the listing until it has been raised, so one that could not be raised is raised with the next save: at least once, and again when two looks race or the change could not be cleared after it was raised. At most the 50 newest wait; while raising keeps failing, older ones give way.

## A script administers

A script does anything its role may in the organization's account: no line describing one call tells the person what they would agree to. So `aws::script::run` is marked `onBehalf: "administers"` ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)): it is never reachable through an agent, whatever a person allowed, and it refuses every call with `NotOffered` until a decider's own call can be told apart from one an agent released. It is in agent-guard's default deny list and denied first in [`iii-permissions.yaml`](iii-permissions.yaml). It asks nobody and reaches nothing: its handler is person-approval's `refusing`.

Its contract keeps what it would take, as its whole input, exactly what a person would approve: the sign-in, the account id and name, its production mark, the role, the Region and the script's arguments. It keeps a describe line too, `aws::script::run::describe`, saying where, as whom and in which Region first, then the script itself (its `code`), the names of any other arguments, and where its output goes ("In AWS account shop-prod (111122223333, marked as PRODUCTION) as role ReadOnly, Region us-east-1, through the sign-in work: run print(1). Its output returns to the caller.").

An earlier version also had a function that worked out such an approval and kept it in iii's state for `aws::script::run` to take. Nothing can use one while the run refuses every call, so it is gone; the scheduled check drops the approvals it left in state (`approvals_dropped` on its wide event). When a decider's own call exists, the run is built again around it.

**Credentials.** Arguments that hold what looks like an AWS access key id, a secret access key or a session token are refused with `CredentialInArguments` before anything is sent (`aws::tasks::get`). In answers and in the reasons of failures, a secret key, a session token and a presigned link's signature are withheld as `[withheld]`: a JSON field by its name (`SecretAccessKey`, `SessionToken`, `secret_key`, …), text by `name = value` or `--name value`, and a link by its `X-Amz-Signature` and `X-Amz-Security-Token`. It is a pattern match: a value printed split, encoded or reversed is not caught, which is one more reason a script is never run for an agent.

## The console page

The worker adds an **AWS** page to iii's console, the way a stock worker does. `ui/` is drawn with Dashboard Blocks inside iii's page frame and built by iii's driver (`node ui/build.mjs`; `pnpm pack-worker` runs it), and `consolePage` in `src/index.ts` serves `ui/dist` to the console through `aws::ui-content`. It starts a sign-in with `aws::sign-in::start`, follows it with `aws::sign-in::state` and lists the accounts with their roles. On each one you can choose a role, set or clear the default, mark it as production and check that the role works. **Refresh from AWS** reads the assignments again. An account's number is covered until you point at it or tap it, and stays covered while the console sets `<html data-broadcast>`; accounts with one name show how their numbers end. Its state is Effect atoms over the worker's own contracts (`ui/src/state.ts`, with `iii-effect-ui`): the listing is read again whenever a refresh, the scheduled check, or a change of the default or a mark runs, from any tab or agent. The contracts define their own copies of connect's failures and account name, so the page loads them without connect's.

## Permissions

[`iii-permissions.yaml`](iii-permissions.yaml) lets agents read and refresh the accounts, run the check, set the default, check access, read a task's status, read the line a held run would show (`aws::script::run::describe`) and get the sign-in link: none of these changes anything in AWS. Marking an account as production is left out, so `approval-gate` holds it for a person. Running a script is denied first: it administers (above). The refusing functions are allowed: they are marked read-only, change nothing, and an agent learns from them why and what route there is. `aws::sign-in::start`, `aws::sign-in::state`, `aws::on-accounts-changed`, `aws::ui-content` and `aws::on-config-change` are denied to agents. Every function an agent calls that reaches AWS or changes a choice tells iii's rules whether it reads or writes and for which sign-in (the contract's `guard` facts); the scheduled check, which the schedule adapter builds, states none.

## Observability

Each invocation is one wide event under `aws`: the production mark, the tool, the approval's id, the status of the last request, how many accounts were listed and, for the check, how many sign-ins were read and skipped. The worker writes no sign-in name, AWS account or role onto it, and no arguments, answers or portal address: an answer not in AWS's documented shape fails without quoting it. A failed call's event carries the failure's message, which can name the sign-in (`SignInRequired`, `AccountNotFound`), an AWS account (`ChooseTarget`) or quote AWS's reason (an `AccessDenied` names the role session, which holds the person's name); credentials in it are withheld as in answers. The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for itself, so the engine's traces keep no function's input or output either.

## What connect does, and what it does not

`src/connect.ts` registers the description and reads connect's answers. `src/sign-in.ts` asks connect to start and follow the sign-in on the console page. `tests/connect.test.ts` runs the worker against connect's own stand-in (`connect/testing`), which checks the description as connect does and refuses every request connect would refuse.

What connect does for AWS (its README):

- **The sign-in.** An `aws_identity_center` kind, scope `sso:account:access`: the person pastes the access portal's start URL and, unless a regional start URL names it, the Identity Center region; connect registers a public client, runs AWS's device authorization (the verification link built by connect and the user code), keeps the refresh token and the client secret in its token store and renews them. An expired client secret means the person signs in again. The account's identity is `https://<portal host>/start` for every form of portal, and `connected_at` is unchanged when the same sign-in signs in again, so approvals survive that. Removing the account calls the portal's `Logout`; a device-flow sign-in cannot be imported.
- **Portal requests** with the sign-in's token in `x-amz-sso_bearer_token`, at `https://portal.sso.{region}.amazonaws.com`, the region checked against AWS's pattern before it goes into a host. A `401` renews once.
- **Signed requests as the role a call names.** `connect::request` with `sign: { origin: "mcp", account_id, role, wait_seconds }`: connect takes that role's credentials with `GetRoleCredentials`, keeps them in memory only (by sign-in, account and role, until shortly before they expire, dropped on removal or sign-out), signs the request with SigV4 for `aws-mcp` in `us-east-1`, waits up to `wait_seconds` (the worker passes `tool_call_minutes`), never sends it again once it went out, and blanks the exact keys it used in every answer. A role the portal refuses is a `403` answer, which the worker reads as AWS refusing the role. `connect::request` stays out of agents' reach, `sign` included.
- **Protocol headers.** A request carries only the headers the description's `send_headers` names (`mcp-session-id`, `mcp-protocol-version`); connect refuses any other, and credential-carrying names at registration. The answer passes back `pass_headers` (`mcp-session-id`), and an event stream comes back as text.

What connect does not do:

- **Name the person.** The portal has no who-am-I call; connect does not ask `sts:GetCallerIdentity` (whose role session names the person) for the account's identity. So two people signing in at one portal under one name are one sign-in to this worker.
- **Move objects between S3 and iii's storage without a link leaving it.** A presigned link is a credential as the role. Either connect fetches an object into iii's storage itself (and sends one from it), so the link never leaves it, or a bucket of iii's storage is backed by S3 with requests connect signs as the role. The second needs no S3 change in `storage`: its `provider: worker` buckets ([`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md), "`storage`: a bucket another worker serves") let this worker serve one through `connect::request`, signed for `s3`. `aws::objects::download` and `aws::objects::upload` refuse, naming this route.

## Why its own MCP client

A vendor's own MCP server comes in through iii's stock [`mcp-client`](https://github.com/iii-hq/workers/tree/main/mcp-client) ([`docs/mcp-servers.md`](https://github.com/JustYannicc/iii-workers/blob/main/docs/mcp-servers.md)), unless it needs a sign-in `mcp-client` cannot carry. AWS's managed MCP server needs one:

- **What the worker needs:** every request signed with SigV4 (service `aws-mcp`, the endpoint's Region), by connect, as the account and role this call names, with role credentials connect takes per call and never hands out.
- **What stock `mcp-client` does:** its `auth` kinds are `bearer`, `client_credentials` and `oauth`, one per server entry. Each ends in a fixed or minted `Authorization: Bearer` value or fixed headers, set before the request is built; none sees the request's body, which SigV4 signs, and nothing lets another worker sign a request. So it cannot carry a SigV4 server at all, and not a role chosen per call.
- **`auth: oauth` against AWS's server** gives one fixed role per entry: "If you use OAuth, each session is bound to a single IAM role and switching accounts requires re-authentication", and "Multi-profile switching for cross-account workflows is not supported with OAuth" ([AWS](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/oauth-authentication.html)). AWS does not document how its sign-in picks the account and role, refresh tokens last at most 12 hours, and the sign-in happens outside connect. One entry per account and role this way has no picker, no production marks and no approval that names the target.
- **AWS's own [`mcp-proxy-for-aws`](https://github.com/aws/mcp-proxy-for-aws)** as a stdio server signs with local AWS profiles, which keeps the session on the engine's disk, outside connect.

The missing piece is an `auth` kind that asks a function to sign each request (method, URL, headers, body digest, and the call's `_meta`), offered upstream ([`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md), "`mcp-client`: sign requests per call through a credential provider"). Without it, `src/mcp.ts` is a small MCP client of its own: initialize, initialized, tools/list and tools/call over Streamable HTTP, for the two tools this worker calls.

## Files

| File | For |
| --- | --- |
| `src/contracts.ts`, `src/approval-contracts.ts`, `src/check-contract.ts`, `src/shapes.ts`, `src/refusals.ts` | Every function's contract and failure (`aws/contracts`) |
| `src/connect.ts`, `src/sign-in.ts` | What the worker asks of connect: its description, and `connect::request` with `sign` and `headers` |
| `src/portal.ts`, `src/mcp.ts`, `src/send.ts`, `src/run.ts` | The access portal's two listings; one tool call over MCP's Streamable HTTP transport; one request through connect |
| `src/accounts.ts`, `src/choices.ts`, `src/check.ts` | The listing, the marks and the default, choosing a call's target, and the scheduled check |
| `src/approvals.ts`, `src/approved.ts` | The script function, refusing (person-approval's `refusing`), and the line approval-gate would show with it |
| `src/credentials.ts` | Refusing credentials in arguments, withholding them from answers |
| `src/settings.ts`, `src/index.ts` | The settings; serving the functions, the scheduled check and the page, with function payloads kept out of traces (`iii-effect/private`) |
| `src/functions.ts`, `ui/` (`ui/src/state.ts`, `ui/src/page.tsx`) | The handlers; the console page and its atoms |
| `tests/` | The functions against a stand-in connect that answers as the portal and the MCP server document, and person-approval's stand-in for approval-gate with receipts |
