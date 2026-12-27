# Prepare the managed pool database

Use one dedicated PostgreSQL 18 database per pool. This procedure prepares storage. It does not start a worker, enable provider grants or connect the ordinary Gateway. Keep traffic closed until the workers are ready.

## 1. Prepare the logins and files

Start with an empty database on a trusted server. Run the following once as the database administrator, connected to a maintenance database. Use a fresh cluster or check these cluster-wide names are free. Stop on the first error. Never adopt an existing login with the same name.

The administrator is a superuser or has `CREATEROLE` and `CREATEDB`, as many vendors give it. `SHOW is_superuser;` tells which.

```sql
CREATE ROLE pool_owner LOGIN;
CREATE ROLE pool_writer LOGIN;
CREATE ROLE pool_access LOGIN;
CREATE ROLE pool_watch LOGIN;
CREATE ROLE pool_ledger LOGIN;
CREATE ROLE pool_tools LOGIN;
CREATE ROLE pool_sampler LOGIN;
```

**Only without a superuser**, run this next, as the same administrator. PostgreSQL otherwise refuses the database with `must be able to SET ROLE "pool_owner"`.

```sql
GRANT pool_owner, pool_writer, pool_access, pool_watch, pool_ledger, pool_tools, pool_sampler
  TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
```

It stays. In this pool's database the administrator can then read and change everything, as a superuser could. It gives nothing they could not take: whoever creates a login without a superuser administers it, can reset its password and can grant it to themselves. Protect this login like the owner's. `init` takes CONNECT away from everybody else, so without the grant the administrator could not even open the database. Never include `pool_restore`.

```sql
CREATE DATABASE managed OWNER pool_owner;
```

Require authentication even on loopback. Set independent credentials through your database's protected provisioning channel. Leave each login without memberships in other roles, elevated privileges, custom default grants or role settings. Only the owner runs the installation. Keep its file off every runtime host. The ordinary Gateway, Events and the proxy get no database login.

Use the repository's pinned Node and installed dependencies. Run the commands from the repository root. Set `DB_FILES` to the absolute path of a private directory on the machine running each command. Supply only the file that command uses. Each file below contains one PostgreSQL URL with the corresponding login, host and database. Use `sslmode=verify-full` outside local tests on 127.0.0.1. No other URL options are accepted. Keep every file regular, single-linked, mode 0600 and owned by the user running the command. Do not use shell tracing or put a URL on the command line.

## 2. Initialize storage and migrate grants

Stop every worker using the database and prevent new starts. For an upgrade, take a coordinated backup first. Keep the pool name and alias key for the lifetime of the data. Set `POOL_NAME` to the pool's identifier and put the independent 32 random **binary** bytes for Watch in `watch-alias.key`. Keep an independent protected copy outside database backups. The sampler and monitor need identical bytes.

```sh
export POOL_NAME
export POOL_WATCH_ALIAS_FILE="$DB_FILES/watch-alias.key"
POOL_DATABASE_URL_FILE="$DB_FILES/owner.dsn" node workers/pools/src/setup/database.ts init
```

Expect `init complete`. One transaction runs the lease, Events outbox, Ledger ingest, restart storage, Ledger evidence, Watch history and Watch grant-store initializers and installs the grants below. It creates `gateway_usage_writer` as `pool_owner` on new or unused setups, so the Ledger generation read is available before the writer starts. It takes no lease. Repeat the same command before starting an upgraded release of this layout. A changed alias key, a live lease or an incomplete set of owner tables stops the command. Stop on any failure. Check ownership, privileges, database version and history before retrying. If the connection failed at commit, check the database before proceeding. Never use initialization to replace lost history. An installation with other schemas, owners or earlier independent stores needs a separate migration and restore check.

For sampling mode, rerun `init` as `pool_owner` with workers stopped on an existing database too. It creates `public.pool_sampling_mode` (one row for this database’s pool) and the read-only `pool_watch.pool_sampling_mode` view. The writer can insert and update its mode and read the fields needed to confirm it. Watch gets only SELECT on the view. Its existing lease view supplies the live owner, generation and expiry. No other service receives a grant. Without this setup Watch assumes captures are expected.

After a restore, rerun `init` before starting workers. The restore check accepts either `pool_owner` or `pool_writer` as owner of `gateway_usage_writer`. Matching table contents alone cannot establish the runtime grants.

An earlier installation may already have a writer-owned `gateway_usage_writer`. If `init` asks for `grant-restart-coverage`, keep workers stopped. Run that command as `pool_writer`, then rerun `init` as `pool_owner`.

```sh
POOL_DATABASE_URL_FILE="$DB_FILES/writer.dsn" node workers/pools/src/setup/database.ts grant-restart-coverage
POOL_DATABASE_URL_FILE="$DB_FILES/owner.dsn" node workers/pools/src/setup/database.ts init
```

The first command adds only `SELECT(generation)` for `pool_ledger`. It reports that access is already available on a newly initialized database. The repeated `init` checks the claim owner and Ledger’s privileges on the claim. It repairs a missing generation-only grant on an owner-created claim. It refuses extra access, a missing claim after a writer has used the database, or a missing grant on the old writer-owned table.

### Upgrade an earlier grant store

For an earlier grant store in `public`, stop all writers, take a backup and confirm both the attempts and decisions tables are intact. The database owner must own both tables and `pool_leases`. Use the same six restricted runtime logins. Run this command only when moving the grant tables to the current format, before `init` on an otherwise matching installation.

```sh
POOL_DATABASE_URL_FILE="$DB_FILES/owner.dsn" node workers/pools/src/setup/database.ts migrate-grants
```

Expect `migrate-grants complete`. The command preserves attempts and runs Watch’s migration, including the feed and its writer grants. Keep writers stopped. Run `init` before startup. If an active legacy attempt has no pool, `init` refuses. [Reconcile held grants](../../../workers/gateway/TEAM.md#reconciling-a-held-grant) offline and repeat `init`. Never start a writer to resolve an unowned attempt. It refuses a missing feed after migration. It does not convert unrelated schemas or prove that restored records are complete. A new installation needs only `init`.

## 3. Verify both audit producers before startup

On a trusted setup host stage private copies of the exact Pools writer URL file and Access JSON configuration intended for this task. Use the same file ownership rules as above. Use the complete Access configuration including its `databaseUrl`. Do not mount either role’s copy in the other worker. Run this after `init` and before either worker starts, including on replacement or a change to either connection.

```sh
POOL_DATABASE_URL_FILE="$DB_FILES/writer.dsn" ACCESS_CONFIG_FILE="$DB_FILES/access.json" node workers/pools/src/setup/outbox.ts
```

Expect `Both logins reach public.events_admin_outbox.` The check uses each login’s actual search path. It verifies the writer table and Access’s owner-created two-column view over that table, including the base schema, relation ID, ownership and insert rights. The Access connection must see a fresh transaction lock held by the writer in the same database. Even a copy with matching table IDs fails. The command inserts no event.

On failure keep workers stopped. Check the login names, grants, database targets and search paths. Check for a shadow table, modified view, extra rule or trigger. Preserve pending events and reconcile divergent stores before retrying. Never fix the check by creating a second outbox. Remove the staged copies after the check. With the same PostgreSQL test prerequisites as below, `node workers/pools/tests/setup-outbox-identity.ts` exercises the two-login check and denial cases.

## 4. Finish grants after first startup

The writer and Access own tables that only exist after startup. Keep admission closed. Start Pools with `writer.dsn` after its other dependencies are running. From the private engine host check the worker.

```sh
iii --no-update-check call pools::status --engine ws://127.0.0.1:39869 --no-follow
```

For a fresh task, expect `ready: false` with `reason: access_unavailable` once routing has recovered and the other checks pass. Full readiness requires Access. Start Access with that task’s owner file. Its private configuration must use the same URL as `access.dsn`.

```sh
iii --no-update-check call access::status --engine ws://127.0.0.1:39869 --no-follow
iii --no-update-check call pools::status --engine ws://127.0.0.1:39869 --no-follow
```

Expect `ready: true` from both. Keep the external listener closed. Run each command as the user who owns the corresponding file, stopping at the first failure. If any step fails, keep traffic closed and retry only on that same healthy generation or retire the whole task before replacing it.

```sh
POOL_DATABASE_URL_FILE="$DB_FILES/access.dsn" node workers/pools/src/setup/database.ts grant-enrollment
POOL_DATABASE_URL_FILE="$DB_FILES/watch.dsn" node workers/pools/src/setup/database.ts link-enrollment
POOL_DATABASE_URL_FILE="$DB_FILES/writer.dsn" node workers/pools/src/setup/database.ts grant-sampling
```

Expect the command name followed by `complete` each time. Access creates its views at startup. The first command revokes the raw enrollment read and grants the two views. Watch installs its local views, then the writer grants the sampler its routing read and policy lock. Repeat safely after restart. Start Watch only after both enrollment commands succeed. Start sampling only after its grant succeeds. Ledger maintenance needs the same live generation. It uses `pool_ledger` for maintenance and opens a read-only connection with the same address for usage reports. Only weekly tools uses `pool_tools`, via `LEDGER_TOOLS_DATABASE_URL_FILE`.

## When PostgreSQL stops answering

The following jobs open one connection per run. A deadline covers a standalone statement or an entire transaction, including the reply to COMMIT or ROLLBACK. The connection opens under a separate timeout. Time spent idle between transactions does not consume the next transaction's budget. PostgreSQL still enforces the shorter lock and statement limits while it can run.

| Job | Connect | Client deadline after checkout |
| --- | --- | --- |
| Initialize storage, migrate grants or grant restart coverage | 5 s | 120 s |
| Startup enrollment and sampling grants | 5 s | 9 s |
| Administrator enrollment recovery | 5 s | 23 s inside the 30 s command limit |
| Outbox verification | 5 s per login | 13 s for the writer, including opening Access and its 7 s transaction |
| Scope verification | 3 s | 3.25 s |
| Restore reader | 5 s | 62 s, with a 60 s PostgreSQL transaction limit |
| Ledger maintenance and usage reads | 5 s | 30 s |
| Ledger evidence intake and tool reports | 5 s | 20 s |
| Capture guard and snapshot reader | 1 s each | 0.5 s for the guard, 3 s for the reader |
| Watch read-only planning snapshot | 5 s | 30 s, subject to the shorter reader and caller limits below |
| Quota sampling | 1 s | 3.5 s, with a 3 s PostgreSQL transaction limit |

A timeout closes that session. No statement or transaction is replayed. The next independent run opens a fresh connection. The sampler must repeat its two-login check before writing on another connection. A missed reading stays missing. Keep traffic closed if a startup check fails. For a failed installation or grant, check ownership, schema and privileges before proceeding. A missing COMMIT reply can mean the write succeeded. Never assume the command made no change. A stopped server may retain locks until it resumes and processes the disconnect.

Watch shares a separate pool for status, monitoring and delivery. Checkout, including connection, waits up to 5 s. PostgreSQL limits a statement to 15 s, an idle transaction to 20 s and a transaction to 30 s. After 30 s without socket activity the client closes that connection, even if PostgreSQL cannot run its timers. Traffic restarts the inactivity timer. A later checkout can open a replacement. Failed status reads return unavailable. Check the monitor heartbeat for missed evaluations or stalled delivery.

The 36-day plan uses its own read-only connection. The 15 s statement limit, 14 s input deadlines and 20 s page and 25 s scheduled read limits still apply. The parent terminates the thread before releasing its slot.

These limits require no new privileges or role settings. Repeat `init` with the workers stopped as described in step 2.

## Database privileges

The owner revokes public database and schema privileges, including temporary table creation. Each runtime login has CONNECT. The database search path is `"$user", public`, with implicit `pg_catalog` first. Only the writer can create in `public`. Access and Watch can create only in their own schemas. Keep those schemas and the writer trusted. Do not let another login create a schema or add a search path override. Access and Watch see owner-created views of shared tables. The lease's generated constant `lock_only` allows a row lock without authority to change owner, generation or expiry.

The table lists SQL privileges granted and operations on worker-owned tables. An owner has full control over its own tables and indexes, even when the worker uses fewer operations. Names without a schema are in `public` unless the row names a private schema. The managed writer runs inside Pools.

| Role | Table or schema | Privilege | Worker | Created by |
| --- | --- | --- | --- | --- |
| pool_owner | Database, public, pool_access, pool_watch, all shared base tables and shared views | Owner, including migrations and indexes | Offline only | Administrator and init |
| pool_writer | public | USAGE, CREATE | Pools | init |
| pool_access, pool_watch | Own schema | USAGE, CREATE | Access, Watch | init |
| pool_watch | pool_access | USAGE | Watch | init |
| pool_ledger, pool_tools, pool_sampler | public | USAGE | Ledger, sampler | init |
| pool_writer | public.pool_sampling_mode | SELECT and INSERT on pool, owner, generation and mode. UPDATE on owner, generation, mode and since_ms | Pools | init |
| pool_watch | pool_watch.pool_sampling_mode view | SELECT | Watch | init |
| pool_writer | pool_leases | SELECT, INSERT, UPDATE | Pools | init |
| pool_access, pool_watch, pool_ledger, pool_sampler | pool_leases, via private views for Access and Watch | SELECT, UPDATE(lock_only) | Access, Watch, Ledger, sampler | init |
| pool_access | pool_access.events_admin_outbox view | INSERT(operation, outcome) | Access | init |
| pool_writer | public.events_admin_outbox | INSERT(operation, outcome), SELECT, UPDATE(attempts, retry_at), DELETE | Pools | init |
| pool_access | pool_access.access_directory, pool_access.access_enrollment | Owner, SELECT, INSERT, UPDATE | Access | Access startup |
| pool_access | pool_access.access_audit and identity sequence | Owner, SELECT, INSERT | Access | Access startup |
| pool_access | Existing directory, enrollment, audit and lease view | Existing owner and lease lock rights, no new grants | [rebaseline-enrollment](release.md#6-recover-unverified-enrollment-history) with administrator sign-in | Explicit recovery only |
| pool_watch | pool_access.verified_enrollment and pool_access.enrollment_status via pool_watch.access_enrollment and pool_watch.access_enrollment_status | SELECT on verified changes since the latest enrollment baseline, verification status and cutoff only | Watch | grant-enrollment and link-enrollment |
| pool_writer | gateway_route_state | Owner, SELECT, INSERT, UPDATE | Pools | Pools startup |
| pool_owner | gateway_usage_writer | Owner | Setup | init |
| pool_writer | gateway_usage_writer | SELECT, INSERT, UPDATE(generation) | Pools | init on a new setup, or table owner on an earlier setup |
| pool_ledger | gateway_usage_writer.generation | SELECT(generation) only | Ledger usage report | init or grant-restart-coverage |
| pool_writer | gateway_policy_audit | Owner, SELECT, INSERT | Pools | Pools startup |
| pool_sampler | gateway_route_state, gateway_policy_audit | SELECT on route state, MAINTAIN on policy audit for SHARE lock | Sampler | grant-sampling |
| pool_writer | pool_account_audit | Owner, SELECT, INSERT, UPDATE including SELECT for grant drains | Pools | Pools startup, which also adds `disconnect_actor` and widens the phase check; both additive, so the previous release still reads and writes it |
| pool_writer | pool_admin_audit | Owner, INSERT | Pools | First administrator audit |
| pool_writer | gateway_usage_takeovers | Owner, INSERT | Pools | First takeover |
| pool_writer | gateway_outbox and gateway_pending index | Owner, SELECT, INSERT, UPDATE, DELETE | Pools | Pools startup |
| pool_writer | pool_tool_calendar | Owner, SELECT, INSERT, UPDATE | Pools | Pools startup with tool counting enabled |
| pool_writer | pool_tool_weeks | Owner, SELECT, INSERT, DELETE | Pools | Pools startup with tool counting enabled |
| pool_writer | ledger_attempts, ledger_intervals, ledger_tool_weeks | SELECT, INSERT | Pools | init |
| pool_writer | ledger_rates, ledger_evidence | SELECT | Pools | init |
| pool_writer | gateway_usage_progress | SELECT, INSERT, UPDATE(generation, next_bucket) | Pools | init |
| pool_ledger | gateway_usage_progress | SELECT | Ledger usage report | init |
| pool_writer | gateway_usage_ranges | SELECT, INSERT, UPDATE(finalized_at) | Pools | init |
| pool_writer | gateway_usage_admissions, ledger_usage_losses | SELECT, INSERT | Pools | init |
| pool_ledger | gateway_usage_admissions, gateway_usage_ranges, ledger_usage_losses | SELECT, DELETE | Ledger | init |
| pool_ledger | ledger_attempts, ledger_intervals, ledger_tool_weeks | SELECT, DELETE | Ledger | init |
| pool_ledger | ledger_rates, ledger_evidence | SELECT, INSERT, DELETE | Ledger | init |
| pool_tools | ledger_tool_weeks | SELECT | Ledger weekly reader | init |
| pool_watch | pool_watch.ledger_intervals, pool_watch.watch_alias_scope | SELECT | Watch | init |
| pool_watch | pool_watch.watch_readings | SELECT, DELETE | Watch | init |
| pool_sampler | watch_alias_scope, watch_readings | SELECT on both, INSERT on readings | Sampler | init |
| pool_watch | watch_policy, watch_inventory_publication in pool_watch | Owner, SELECT, INSERT, UPDATE | Watch | Watch startup |
| pool_watch | watch_availability in pool_watch | Owner, SELECT, INSERT, UPDATE, DELETE | Watch | Watch startup |
| pool_watch | watch_incidents, watch_signal_state, watch_evaluation_clock in pool_watch | Owner, SELECT, INSERT, UPDATE | Watch | Watch startup |
| pool_watch | watch_outbox, watch_delivery_gate in pool_watch | Owner, SELECT, INSERT, UPDATE | Watch | Watch startup |
| pool_watch | watch_migrations in pool_watch | Owner, SELECT, INSERT | Watch | Watch startup |
| pool_writer | watch_grant_attempts | SELECT, UPDATE | Pools | init |
| pool_writer | watch_grant_feed | SELECT, INSERT, UPDATE | Pools | init |
| pool_owner | watch_grant_decisions | Owner only, no live redemption | Offline only | init |
| pool_restore | Isolated database and schemas containing the [restore inventory](../../../packages/pool-restore/examples/reader.sql) | CONNECT and USAGE | Offline only, NOLOGIN outside the fenced window | Administrator |
| pool_restore | Installed base tables in that inventory and pool_access.access_audit_sequence_seq | SELECT | [Restore commands](../../../packages/pool-restore/README.md#managed-restore-commands) | Administrator with reader.sql |

Only the provisioner creates the four restart tables. The writer uses schema USAGE for them and needs schema CREATE for its other startup tables. It cannot delete restart data. Creating the tables establishes no coverage. Only the writer delivers administrative events. Access inserts through its view of the same queue. This profile grants no access to a separate grant executor. A separate drain role would also need SELECT on the account journal.

## Writer, Access and audit connection limits

A connection deadline covers checkout, including opening the socket. A separate timer closes an individual socket after the specified time without traffic. A read or write starts that timer again, including the send of COMMIT or ROLLBACK. A later checkout can use a new connection. Neither a route deadline nor time spent on earlier statements shortens the reply timer. PostgreSQL also enforces the server limits while it can run.

| Client | Checkout | Connect | Lock wait | Statement | Idle in transaction | Socket silence |
| --- | --- | --- | --- | --- | --- | --- |
| Writer and dedicated lease connection | 5 s | 5 s | 12 s | 15 s | 20 s | 16 s |
| Access | 5 s | 5 s | Within statement | 5 s | 10 s | 11 s |
| Audit delivery and audit health, separately | 1 s | 750 ms | 100 ms | 750 ms | 1 s | 1.5 s |

The writer uses the same SQL client for route hooks, recovery, usage delivery, quarter seals and weekly reports. There is no new whole-transaction limit. With pause tolerance enabled, initial acquisition and renewal have their own connection. The existing renewal deadline stays at five seconds. Only a confirmed renewal permits work to resume.

Startup fails closed. The managed writer exits 73 on a typed database error preparing or acquiring the lease. The [private host history](supervisor.md#read-the-private-host-history) records `writer_database_refused`. Its standard error names `WriterLeaseUnavailable`, the failed step (`create_lease_table` or `acquire`) and the reason (`timeout`, `connection`, `denied` or `other`). Packaged services discard that output. Check database availability, login rights and lease ownership before restarting. An unanswered acquisition may still have taken effect. Never clear the lease by hand.

The operator command `node commands/sampling-status.mjs "$TASK"` allows 3 s to connect, 3 s per statement on the server and 3.25 s per statement on the client. A timeout exits 1 and names the connection, generation check, Watch history read or generation recheck on standard error. Treat the sampling state as unverified.

The 15 s unresolved-write watchdog starts with the admission, retry or settlement phase, before PostgreSQL times an individual statement. A frozen server may never run its timer. A phase still unresolved at its deadline stops the writer. Do not replay a write after losing its COMMIT reply. For an uncertain model policy change, run `pools admin models --url <same-origin>` and check the private audit log before deciding whether to submit another change.

## Check with synthetic data

With `MANAGED_PG_BIN` set to the absolute PostgreSQL 18 bin directory, run `node workers/pools/tests/setup-postgres.ts` as a non-root user. It creates a disposable local cluster and checks restricted logins, repeated commands, denial cases and lease replacement. On two more clusters an administrator with only `CREATEROLE` and `CREATEDB` sets a pool up, backs it up, restores it and checks it. No vendor's database is part of it. It stops the cluster and removes its files. This check does not exercise the packaged services, Linux identities, mounts or cloud infrastructure.
