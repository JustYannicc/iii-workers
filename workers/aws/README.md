# aws

Your AWS accounts on the engine through IAM Identity Center: the accounts and roles your access portal assigns you, which of them are production, a default, the status of AWS's long-running tasks through AWS's managed MCP server, and a script that runs only once a person has approved exactly that script. It holds no credential. The portal sign-in belongs to [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect). Each request to AWS goes through `connect::request`, and connect signs it as the role the call chose, so the role's keys never reach this worker. The account and role picker is a page in iii's console, and a change in what a sign-in may use is an event.

**Connect has no AWS sign-in.** It has no Identity Center sign-in and does not sign requests with SigV4 (its README). So the worker registers its description, connect refuses it, and every function that reaches AWS refuses with `ConnectNotReady`, saying so; the refusing functions answer as they always do. [Needs from Connect](#needs-from-connect) lists exactly what is missing.

## Install

```sh
iii call compose::add worker=aws worker=connect
```

It also needs iii's `state` worker (the saved choices and approvals), `cron` (the scheduled check), an `approval-gate` that keeps receipts for a person's allow, with the harness, and `aws::script::run` in its `always_ask` ([below](#what-runs-only-on-a-persons-word)).

## Quickstart

With a sign-in connected (below):

```sh
iii call aws::accounts::list account=work
# { "sign_in": "work", "accounts": [ { "account_id": "123456789012", "account_name": "sandbox",
#   "roles": ["ReadOnly", "Admin"], "production": false }, … ], "default": null, "refreshed_at": "…" }

iii call aws::access::check account=work aws_account=sandbox role=ReadOnly
# { "works": true, "text": ["AWS's MCP server offers 8 tools to this role."], … }

iii call aws::script::prepare account=work aws_account=sandbox role=ReadOnly region=us-east-1 \
  'arguments={"code":"await call_boto3(service_name=\"s3\", operation_name=\"ListBuckets\", params={})"}'
# { "approval": { "quote": "…", "aws_account_id": "123456789012", "region": "us-east-1", "role": "ReadOnly", … },
#   "summary": "In AWS account sandbox (123456789012, not marked as production) as role ReadOnly, Region us-east-1, through the sign-in work: run await call_boto3(…). Its output returns to the caller." }
```

An agent then calls `aws::script::run` with `approval`, unchanged; approval-gate holds it, and it runs once a person allows it there.

## Configuration

Entry `aws` in iii's configuration worker. Change it with `configuration::set`; the next call uses the new value, without a restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `production_words` | `["prod", "production"]` | An AWS account whose name contains one of these as a word of its own (`shop-prod`, `ShopProd`) starts out marked as production. A mark a person sets wins over the name |
| `tool_call_minutes` | `15` | How long a call to AWS's MCP server may take before the worker stops waiting. A script that gets no answer may still have run, and its failure says so |
| `approval_minutes` | `30` | How long a prepared approval may wait for a person |
| `check_every_hours` | `6` | How often each sign-in's accounts and roles are read again, raising `aws::on-accounts-changed` for what changed |

```json
{
  "id": "aws",
  "value": {
    "production_words": ["prod", "production", "live"],
    "approval_minutes": 15
  }
}
```

What a person chooses about their accounts is kept per sign-in in iii's `state` worker (scope `aws`): the production marks, by account id, the default account and role, and the last list of accounts and roles. None of it is a credential. A sign-in is told apart by its access portal and when connect connected it: one removed and connected again under the same name, or one at another portal, starts over: its accounts are read anew, the earlier marks and default are dropped, and approvals prepared for the earlier sign-in are refused. Someone else signing in again at the same portal under the same name is not told apart until connect names the person (Needs from Connect, 1).

### Connect a sign-in

With a connect that signs in to Identity Center: call `aws::sign-in`, or open `<public_url>/connect`, and give the sign-in a name, the access portal's address (`example.awsapps.com`, from its `/start` URL) and the region Identity Center lives in. That region can differ from the region your resources are in. Open AWS's link, check the code and sign in the way your organization does, through its own identity provider if it has one. Connect keeps the sign-in and renews it.

Nobody registers an OAuth app: Identity Center registers a public client for each sign-in by itself. Your organization decides what each role may do; the worker never widens it.

## What a person can do in AWS

What this worker covers is the IAM Identity Center access portal and AWS's managed MCP server. Everything else in AWS goes through `aws::script::run`: a Python script that calls AWS's APIs as the role the person chose, as far as that role allows, once the person has allowed that very script. Every function takes `account`, the name of a connected sign-in, and uses the default one without it. The AWS account a call acts in is `aws_account` (its twelve-digit id or its name, in any case), and `role` is a role assigned to you there.

| Through the API | Through another route | Not possible |
| --- | --- | --- |
| 10, each refusing with `ConnectNotReady` | 3, each refusing with `NotOffered` | 9 |

Connect has no AWS sign-in, so each of the ten refuses with `ConnectNotReady`: each reaches AWS, or reads connect's account, through connect ([Needs from Connect](#needs-from-connect)).

**Through the API (10)**, each through a connect with an AWS sign-in:

| Capability | Function |
| --- | --- |
| See the accounts and roles assigned to you, and which are production; find one by name | `aws::accounts::list` |
| Read them again when access changed; every `check_every_hours` on its own | `aws::accounts::refresh`, `aws::accounts::check` |
| Be told when an account or role was assigned or taken away | `aws::on-accounts-changed` |
| Save a default account and role for reads, or clear it | `aws::default::set` |
| Mark an account as production, or not | `aws::production::set` |
| Check that a role works: an MCP session as it, listing the server's tools, running none | `aws::access::check` |
| Anything AWS's APIs do, in one account, as one role, in a Region (EC2, S3, IAM, costs, Organizations, support cases on a plan that has the Support API, reading payment methods, closing a member account from the management account), as far as the role allows | `aws::script::prepare`, then `aws::script::run` on a person's allow |
| Follow a script that is still running | `aws::tasks::get` |
| Sign in through the access portal | `aws::sign-in` |
| Sign in again, or sign out | connect: `connect::accounts::sign-in`, `connect::accounts::remove` |

**Through another route (3).** Each function is defined with the input and output it would have, and fails with `NotOffered`, saying what it needs:

| Capability | Function | Route |
| --- | --- | --- |
| Get an object from S3 into iii's storage | `aws::objects::download` | Connect fetching it, or an S3-backed storage bucket whose requests connect signs ([Needs from Connect](#needs-from-connect), 6). A presigned link is a credential as the role, and handing it to `web` would put it in that worker's input and traces |
| Put an object from iii's storage into S3 | `aws::objects::upload` | The same |
| The portal's Applications tab | `aws::applications::list` | [`web-sessions`](https://github.com/JustYannicc/iii-workers/tree/main/workers/web-sessions): the portal described as a site, signed in once by the person on Connect's page, the tab read as that account. The portal's API lists accounts and roles only |

**Not possible (9).** Each still has a function, which fails with `NotPossible`, saying why and what to do instead:

| Capability | Function | Why |
| --- | --- | --- |
| Open the console as a role | `aws::console::open` | The sign-in link is a session as the role |
| Access keys for the CLI | `aws::credentials::get` | They are credentials |
| The person's own MFA devices | `aws::mfa::register` | The person's own sign-in |
| AWS's own OAuth sign-in to its MCP server | `aws::sign-in` with `method: "oauth"` | One role per sign-in ([AWS](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/oauth-authentication.html)); use `mcp-client` for that |
| The root user's email address, password, access keys, MFA | `aws::root::manage` | A standalone account's need root credentials ([root tasks](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks)). In an organization with all features, the management account or a delegated administrator updates a member account's root email and removes its root password, access keys and MFA ([centralized root access](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#id_root-user-access-management)); whether a script in AWS's sandbox reaches those AWS does not document |
| Close a standalone or management account | `aws::account::close` | AWS documents closing a standalone account only in the console, as the root user, and Organizations' `CloseAccount` cannot close the management account ([closing an account](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-closing.html)). A member account closes from the management account or a delegated administrator ([root tasks](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks)), through a script |
| Turn on IAM access to billing | `aws::billing::access` | Root credentials only ([root tasks](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html#root-user-tasks)) |
| Add, change or remove a payment method | `aws::payment-methods::change` | AWS documents `ListPaymentInstruments` and `GetPaymentInstrument` as API operations, through a script, and creating, updating and deleting one as permission-only actions no API operation invokes ([AWS Payments](https://docs.aws.amazon.com/service-authorization/latest/reference/list_payments.html)) |
| Change the AWS Support plan | `aws::support::plan` | AWS documents it in the Support Plans console only ([Change AWS Support Plans](https://docs.aws.amazon.com/awssupport/latest/user/changing-support-plans.html)). Support cases are the Support API on a Business Support+, Enterprise Support or Unified Operations plan ([About the Support API](https://docs.aws.amazon.com/awssupport/latest/user/about-support-api.html)), through a script |

**AWS's tools.** The tool names are AWS's own, from [Understanding the AWS MCP Server tools](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/understanding-mcp-server-tools.html). The server's knowledge tools (documentation, regions, skills) act on no account. Of its three API tools, the worker calls `aws___run_script` and `aws___get_tasks`; it never calls `aws___get_presigned_url`, whose answer is a presigned link. What AWS documents and what it does not:

- `aws___run_script` runs Python "in a sandboxed environment with AWS API access"; the sandbox "inherits your IAM permissions but has no network access" ([AWS](https://aws.amazon.com/blogs/aws/the-aws-mcp-server-is-now-generally-available/)). Its input schema is not in AWS's docs: AWS's own client code sends `{ "code": "…" }`, a script whose last expression is its result, calling AWS through `call_boto3(service_name=…, operation_name=…, params=…, region_name=…)` ([aws/agent-toolkit-for-aws](https://github.com/aws/agent-toolkit-for-aws)). The worker passes the arguments as given and checks no names.
- The Region: "the AWS_REGION metadata parameter sets the default Region for AWS operations. Without AWS_REGION, operations default to us-east-1" ([Setting up the AWS MCP Server](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/getting-started-aws-mcp-server.html)); AWS's own proxy sends such metadata in the MCP request's `_meta` ([mcp-proxy-for-aws](https://github.com/aws/mcp-proxy-for-aws)), and so does this worker. That AWS's server reads `_meta.AWS_REGION` from a `tools/call` sent this way is not verified: if it does not, the script runs in the server's default Region while the card shows the approved one. Every approval names one (`region`), the person reads it, and the run sends it as `AWS_REGION`. A script can still name another Region in a call (`region_name=`); the line the person reads shows the script whole, so they see that too.
- How long a script may run, and `aws___get_tasks`'s argument names, are not documented.
- approval-gate's card shows nested values up to 64 levels deep (`person-approval`'s copy of its rule), so `arguments.code` is shown whole when it is 256 characters or fewer; the gate's own rendering of a nested string has not been checked on a running gate.

**Which account and role a call means.** A name two accounts share, an account not assigned, and a role not assigned in it are refused with `ChooseTarget`: nothing is guessed. For a read, an account with one role needs no role named; an approval, an access check and a default name the role. Without an account only a saved default fills it, and only for reads. Right before every tool call the worker asks the portal again for the roles in that account. If the role was taken away since the last listing, the call is refused and the listing corrected.

## Events

| Event | Raised when |
| --- | --- |
| `aws::on-accounts-changed` | AWS accounts or roles were assigned to a sign-in or taken away since the last look: by `aws::accounts::refresh`, the hourly check, or any call that reads an account's roles again before it runs and finds them changed. It carries the sign-in, the account ids added and removed, and the roles added and removed per account |

AWS sends nothing when assignments change, so the check reads again at the pace `check_every_hours` sets. A change is kept with the listing until it has been raised, so one that could not be raised is raised with the next save: at least once, and again when two looks race or the change could not be cleared after it was raised. At most the 50 newest wait; while raising keeps failing, older ones give way.

## What runs only on a person's word

A script can change anything its role may, billed to the organization's account. So `aws::script::run` is marked as acting in the person's name (`onBehalf: "spends"`) and runs only on their approval of exactly that call, through [`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval). It takes, as its whole input, an approval `aws::script::prepare` offered: the sign-in, the account id and name, its production mark, the role, the Region and the script's arguments. The call `approval-gate` holds for a person is exactly that, with a line from `aws::script::run::describe` saying where, as whom and in which Region first, then the script itself (its `code`), the names of any other arguments, and where its output goes ("In AWS account shop-prod (111122223333, marked as PRODUCTION) as role ReadOnly, Region us-east-1, through the sign-in work: run print(1). Its output returns to the caller."); with other arguments beside `code`, the line names them. prepare returns the same line as `summary`.

**The person sees the whole script.** approval-gate's card shows each string of a held call up to 256 characters and hides values under names it reads as credentials. `aws::script::prepare` refuses with `NotShownWhole` arguments it would not show whole, and with `HiddenCharacters` a script holding a character a person cannot see or one that reorders what they read (zero-width marks, bidirectional controls, tags, any format or default-ignorable character). Right-to-left letters (Hebrew, Arabic) are allowed and still move the punctuation around them on a left-to-right line, so a script that uses them reads differently from how it runs; ask for it without them. A run checks both again, since an approval in iii's state could have been written by something else. A longer job is split into shorter scripts, each allowed on its own.

Put `aws::script::run` in the deployment's approval-gate `always_ask`, so an agent's call of it waits for the person in every mode. Then `aws::script::run`:

1. spends approval-gate's receipt for a person's allow of exactly this call (`requirePersonApproval`), and otherwise refuses with `NeedsPersonApproval`, whose `reason` says why: a hold still waiting, a deny, an allow rule, an "approve always" grant, mode `full`, other arguments, a second run, a call not made by the agent harness, arguments the card would not show whole, or a gate without receipts. [person-approval's README](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval) says what each means and what it trusts: the harness's name is the one its connection gives, so this is defence in depth, not a boundary. Spending the receipt is final: a refusal after this step needs the person to allow the call again, though the approval itself stays usable. Stock `approval-gate` keeps no receipts (offered upstream: [`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md), "`approval-gate`: a receipt for a person's allow, spent once"), so with it every run is refused;
2. reads the role again from AWS, refusing with `ChooseTarget` a role no longer assigned, and the account's name and mark from what is saved, refusing with `NotAsApproved` (saying what changed) when they differ from the approval;
3. refuses with `QuoteGone` an approval it did not offer, one already used, one past `approval_minutes`, or one prepared for another sign-in than the one now connected under its name (usually caught at step 2, since the new sign-in's accounts are read anew), and with `NotAsApproved` one whose fields were edited; then uses it up with a compare-and-set, so two calls cannot both use it;
4. runs it: AWS's `aws___run_script`, signed by connect as the role. A script that runs long answers with a task, whose status `aws::tasks::get` reads.

**Credentials.** Arguments that hold what looks like an AWS access key id, a secret access key or a session token are refused with `CredentialInArguments` before anything is prepared or sent. In answers and in the reasons of failures, a secret key, a session token and a presigned link's signature are withheld as `[withheld]`: a JSON field by its name (`SecretAccessKey`, `SessionToken`, `secret_key`, …), text by `name = value` or `--name value`, and a link by its `X-Amz-Signature` and `X-Amz-Security-Token`.

**What that does not stop.** It is a pattern match, and a script runs as the role. Connect signs each request to AWS's MCP server as the role and hands no function its keys, but the script itself runs in AWS's sandbox with the role's permissions ("The sandbox inherits your IAM permissions but has no network access", [AWS](https://aws.amazon.com/blogs/aws/the-aws-mcp-server-is-now-generally-available/)), and AWS does not document whether a script there can read the temporary credentials it acts with. If it can, an approved script can print them in a form no pattern catches (a bare value, split, encoded, reversed), and they come back in the answer to the agent: access as that role, without another approval, until they expire. Nothing in this worker can tell those apart from other output. The same holds for a presigned link it builds and prints encoded (`%26X-Amz-Signature%3D`, `&amp;`). What limits the damage: the keys and links are the role's short-lived credentials, expiring within the hours the role allows, never the person's sign-in; they reach AWS only as far as that role may; and the person saw the whole script before allowing it, so a script that prints credentials is one they approved. Pick the least role that does the job.

## The console page

The worker adds an **AWS** page to iii's console, the way a stock worker does. `ui/` is drawn with iii's components (`@iii-dev/console-ui`) and built by iii's driver (`node ui/build.mjs`; `pnpm pack-worker` runs it), and `consolePage` in `src/index.ts` serves `ui/dist` to the console through `aws::ui-content`. It lists the accounts with their roles. On each one you can choose a role, set or clear the default, mark it as production and check that the role works. **Refresh from AWS** reads the assignments again. Its state is Effect atoms over the worker's own contracts (`ui/src/state.ts`, with `iii-effect-ui`): the listing is read again whenever a refresh, the scheduled check, or a change of the default or a mark runs, from any tab or agent. The contracts define their own copies of connect's failures and account name, so the page loads them without connect's.

## Permissions

[`iii-permissions.yaml`](iii-permissions.yaml) lets agents read and refresh the accounts, run the check, set the default, check access, read a task's status, prepare an approval, describe a held run (`aws::script::run::describe`, which approval-gate calls) and get the sign-in link: none of these changes anything in AWS. Marking an account as production and running a script are left out, so `approval-gate` holds them for a person; a script also runs only on the gate's receipt of that person's allow (above). The refusing functions are allowed: they are marked read-only, change nothing, and an agent learns from them why and what route there is. `aws::on-accounts-changed`, `aws::ui-content` and `aws::on-config-change` are denied to agents. Every function an agent calls that reaches AWS or changes a choice tells iii's rules whether it reads or writes and for which sign-in (the contract's `guard` facts); the scheduled check, which the schedule adapter builds, states none.

## Observability

Each invocation is one wide event under `aws`: the production mark, the tool, the approval's id, the status of the last request, how many accounts were listed and, for the check, how many sign-ins were read and skipped. The worker writes no sign-in name, AWS account or role onto it, and no arguments, answers or portal address: an answer not in AWS's documented shape fails without quoting it. A failed call's event carries the failure's message, which can name the sign-in (`SignInRequired`, `AccountNotFound`), an AWS account (`ChooseTarget`) or quote AWS's reason (an `AccessDenied` names the role session, which holds the person's name); credentials in it are withheld as in answers. The worker sets `III_DISABLE_TRACE_PAYLOADS=1` for itself, so the engine's traces keep no function's input or output either.

## Needs from Connect

What connect has to do before a sign-in works. This worker is written against it (`src/connect.ts` is the whole seam) and proven against a stand-in that does it:

1. **An Identity Center sign-in kind,** `auth.type: "aws_identity_center"`, scope `sso:account:access`. Its site is the access portal's host, and it also asks for the Identity Center region. Connect registers a public client at `https://oidc.<region>.amazonaws.com/client/register` (OIDC API `RegisterClient`), starts `StartDeviceAuthorization` for the portal's start URL, and shows the person `verificationUriComplete` and the `userCode` on its page. It polls `CreateToken` with the device code at the interval AWS gives, waiting longer on `slow_down`, then renews with the refresh token. The client id and secret, the refresh token and their expiries go in the token store like any sign-in. The client secret expires too (`clientSecretExpiresAt`), and then the person signs in again. The portal has no who-am-I endpoint, so the sign-in's identity is the portal's start URL: one sign-in per portal. To tell two people at one portal apart, connect can name the person by the role session AWS gives a signed request (`sts:GetCallerIdentity` as any assigned role answers `assumed-role/<role>/<person>`) and give it as the account's identity. Removing the account calls the portal's `Logout`. A device-flow sign-in is bound to the client that registered it, so a sign-in made elsewhere cannot be imported: the person signs in once.
2. **Portal requests with the sign-in's token** in the `x-amz-sso_bearer_token` header, to `https://portal.sso.<region>.amazonaws.com` (`api.base_url` with `{region}`). The worker calls `GET /assignment/accounts` and `GET /assignment/roles`. A `401` renews the token once, as for OAuth.
3. **Signed requests as a role chosen per call.** `connect::request` takes `sign: { origin: "mcp", account_id, role, wait_seconds }`. Connect gets that role's credentials with `GET /federation/credentials?account_id=…&role_name=…` (`GetRoleCredentials`) and may keep them in memory until shortly before they expire, never in the store. It signs the request with SigV4 for the origin's `service` and `region` (`aws-mcp`, `us-east-1`), and sends it to that origin, which `api.signed` lists. It never returns the credentials. A role the portal refuses is a `403` answer, not a sign-in problem.
4. **Protocol headers both ways.** A request may carry `headers` that are not credentials (`mcp-session-id`, `mcp-protocol-version`). The answer passes back the headers `api.pass_headers` names (`mcp-session-id`). Answers of type `text/event-stream` come back as text.
5. **Guards in connect, since a signed request is as strong as `run_script`.** A `region` is checked against AWS's region pattern (`^[a-z]{2}(-[a-z]+)+-\d$`) before it goes into a host name, so it cannot send the bearer token elsewhere. Cached role credentials are keyed by sign-in, account and role, and dropped when the sign-in is removed or signs out. `headers` takes only the protocol headers named (`mcp-session-id`, `mcp-protocol-version`): `authorization`, `host`, `content-type` and any `x-amz-*` are refused. A signed request waits for its answer as long as `sign.wait_seconds` says (the worker passes its `tool_call_minutes`, up to an hour), not connect's 30 seconds: a script runs as long as it runs. An answer lost after the request went out is never sent again by itself. In every answer, the exact access key, secret key and session token connect used for that request are blanked, byte for byte, as connect does with its own tokens; the worker's own pattern match then only catches other credentials. `connect::request` with `sign` must not be open to agents.

6. **Objects between S3 and iii's storage, without a link leaving connect.** A presigned link is a credential as the role. Either connect fetches an object into iii's storage itself (and sends one from it), so the link never leaves it, or a bucket of iii's storage is backed by S3 with requests connect signs as the role (for `s3`, as in 3). The second needs no S3 change in `storage`: its `provider: worker` buckets (offered upstream: [`docs/upstream.md`](https://github.com/JustYannicc/iii-workers/blob/main/docs/upstream.md), "`storage`: a bucket another worker serves") let this worker serve one through `connect::request`. `aws::objects::download` and `aws::objects::upload` refuse, naming this route.

`src/connect.ts` stands in for connect's service kit (`defineService`, `connect/testing`), which other services use and which has none of this.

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
| `src/connect.ts` | What the worker asks of connect: its description, and `connect::request` with `sign` and `headers` |
| `src/portal.ts`, `src/mcp.ts`, `src/send.ts`, `src/run.ts` | The access portal's two listings; one tool call over MCP's Streamable HTTP transport; one request through connect |
| `src/accounts.ts`, `src/choices.ts`, `src/check.ts` | The listing, the marks and the default, choosing a call's target, and the scheduled check |
| `src/approvals.ts`, `src/approved.ts` | Approvals offered, kept and used once; the script, on person-approval's receipt, and the line approval-gate shows with it |
| `src/credentials.ts` | Refusing credentials in arguments, withholding them from answers |
| `src/settings.ts`, `src/index.ts` | The settings; serving the functions, the scheduled check and the page, with function payloads kept out of traces (`iii-effect/private`) |
| `src/functions.ts`, `ui/` (`ui/src/state.ts`, `ui/src/page.tsx`) | The handlers; the console page and its atoms |
| `tests/` | The functions against a stand-in connect that answers as the portal and the MCP server document, and person-approval's stand-in for approval-gate with receipts |
