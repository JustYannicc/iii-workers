# disk-warning

Checks the root disk every half hour through iii's cron and system workers. Alerts go to the person's own chat through notify. Nothing is deleted.

## Install

```sh
iii call compose::add worker=system worker=state worker=cron worker=notify worker=disk-warning
```

Run system and disk-warning on the same machine. Set up [notify](https://github.com/JustYannicc/iii-workers/tree/main/workers/notify) with a verified self-chat. Keep state on persistent storage.

For folder comparisons set `DISK_WARNING_FOLDERS` in the worker environment. For example, `[{"group":"Backups","path":"~/snapshots-*"},{"group":"Builds","path":"/srv/builds"}]`. Use a dedicated directory per group on the root disk. A trailing star selects sibling folders sharing a prefix. The allowed group names are Backups, Builds, Caches, Test VMs, Engine data and Database. Only group names and allocated sizes are retained.

Size checks use nice and du (also ionice on Linux), at most five seconds per group and 512 folders per prefix. They run when learning a baseline and on alerts. Missing baselines retry every six hours. A failed measurement preserves the last known size for that group. Delivery retries reuse measurements for up to six hours. A missing or incomplete measurement cannot establish growth. Choose small, separate trees.

## Quickstart

```sh
iii call disk-warning::status
```

The first tick is at minute 17 or 47 UTC. Before then the result is null. A null free count means the disk reading failed. A delivery failure retries on the next tick if the condition persists.

## Configuration

| Setting   | Default | Meaning                                             |
| --------- | ------- | --------------------------------------------------- |
| warnGiB   | 100     | Warn below this many free GiB                       |
| urgentGiB | 40      | Send an urgent message below this many free GiB     |
| days      | 7       | Warn when the disk would fill within this many days |

The forecast compares free space at the same time one, two and three days ago, using the fastest net rate. It takes the median of matching raw comparisons over the last six hours so recurring jobs cancel. Only the separate check for an isolated build filters dips that have already recovered. With at least twelve readings, a single short change between otherwise flat readings is excluded. A temporary spike that recovers does not discard the whole trend. A forecast warning needs a valid one-day comparison showing recovery before it rearms. The hard limits always apply. A warning escalates to urgent if needed. Each level rearms separately with 10% headroom above its thresholds. Read failures are reported separately, once until a successful reading. A restart keeps the last reported folder totals and measurement times in state. Growth is measured since the previous delivered notification, or the first reading before any notification. The message gives the comparison time in UTC. A crash between delivery and recording it, or a lost reply after delivery, can repeat a message.

## Functions

| Function               | Purpose                                           |
| ---------------------- | ------------------------------------------------- |
| `disk-warning::status` | Read the last check, free bytes and delivery flag |

## Permissions

Agents can read status. Only cron deliveries trigger scans and messages.
