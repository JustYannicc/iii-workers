# Report the pool from outside

The outside reader is one small process on the pool's host. It runs outside the pool's containers and posts a fixed sentence to one webhook when something changes. It has no engine access. The only secrets it holds are its own two addresses. Its messages contain a time, one of the sentences below and at most the name of a service, never a prompt, which account it is, a project name or a path.

**Nothing restarts by itself after a crash of the engine or the proxy.** The reader reports it and a person [restarts the pool by hand](supervisor.md#restart-by-hand-after-a-crash). Only a verified writer fault is [replaced automatically](supervisor.md#automatic-replacement-after-a-serving-fault).

## Set it up

You need a webhook that accepts a JSON object with a `text` field, such as a Slack incoming webhook for a private administrators' channel. For the optional heartbeat you need a service on another host that expects a GET request every minute and alarms when none arrives. **Without it nobody hears about a dead host**, because nothing on a dead host can report its own death. Allow the reader outbound HTTPS to both. One address of each that can be reached is enough, so IPv6 may stay closed if both also have an IPv4 address.

Run as root from the unpacked release. The addresses are asked for without echo, tested once and saved in `/var/lib/managed-pool-reader`, readable by root only. Leave the second one empty for no heartbeat.

```sh
python3 -IBS managed/outside_reader.py setup
```

Expect a test message at the destination and `Test message accepted.` Save the unit below as `/etc/systemd/system/managed-pool-reader.service`. Replace `RELEASE` with the absolute path of the unpacked release.

```ini
[Unit]
Description=Report the managed pool from outside
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=/usr/bin/python3 -IBS RELEASE/managed/outside_reader.py run
Restart=always
RestartSec=5
KillMode=mixed
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
```

```sh
systemctl daemon-reload
systemctl enable --now managed-pool-reader
```

Start it before the pool and leave it running across planned stops, replacements and upgrades. After an upgrade point `RELEASE` at the new directory, then run `systemctl daemon-reload` and `systemctl restart managed-pool-reader` before you delete the old one. Do that right after the upgrade: a reader from before [short closings](supervisor.md#3-start-one-task) were recorded can name a service as the first fault that had only stumbled, and one from before the pool could pause for seconds can miss an unhealthy Watch while it stumbles. To change an address run `setup` again and restart the service.

## What it says

| Message begins | When |
| --- | --- |
| The pool is down and waits for a person | The supervisor stopped the pool after a fault. The first failed service is named when known. |
| The pool is down and has stopped trying to replace itself | All automatic replacements are used up or ran out of time. |
| The pool's supervisor has stopped reporting | No fresh host record for 30 seconds, held for another 30. The containers may still run. |
| The pool's host records cannot be read | The control record is missing, damaged or untrusted for 30 seconds. |
| The host restarted and the pool is not running | Two minutes after a reboot that ended a run, unless that run was already reported as down. |
| The pool has not been serving for several minutes | Six minutes into a replacement or drain, or 20 minutes into a first start. |
| The pool waits for the office route | The route has been away for a minute. Sent again after an hour, then once a day. |
| The pool waits for its address check | The page that confirms the office address has given no answer in time for a minute. Sent again like the one above. A line that has just gone often looks like this first. |
| The pool waits for its secret store | The store has turned the pool down, or could not be reached or was over its request limit for so long that the last reads no longer count. Or it takes no renewal and the access of every account has ended. If the writer is replaced while the store refuses only writes, the pool is ready for ten minutes without serving anybody. You then hear that it recovered, and after that of the wait again. If the store answered in a way that this release does not understand, the message says so instead, and once more if the store goes over its request limit during the wait. Sent and repeated like the two above. |
| The pool refuses requests, because its database does not let it keep usage records | For a minute PostgreSQL has refused what the pool has to write, although it answers. The [steps](supervisor.md#wait-for-the-usage-records) say what to do. Sent again after an hour, then once a day. |
| The pool refuses requests, because one of its usage records cannot be delivered | The same for a record that is damaged or contradicts what the database holds. |
| The pool refuses requests, because its database and its writer disagree about a quarter hour | The same for a quarter hour that cannot be closed. Here a new writer may not start at all. |
| The pool keeps losing one of its own workers | The same worker was found missing three times within an hour. The [host history](supervisor.md#read-the-private-host-history) names it. |
| Watch has not reported for 120 seconds | Counted from the last valid reading, or from readiness if there is none. Damaged and future readings count as none. |
| Watch reports that the pool needs attention | `healthy` is false. Ignored for readings from the first two minutes after a start. Read `accountsOut` in the [operator report](supervisor.md#monitor-the-task-and-stop-it) first: an account may need a new sign-in. A Claude account that is only in `usagePages`, with `answered: false`, waits for Claude's usage page: leave it alone, a new sign-in does not help. If neither list explains it, check capacity and quota readings. |
| Watch could not deliver a notice | `deliveryFailed` stays true for 45 seconds. |
| The pool's writer has not updated its health files | `audit.json` or `usage.json` is older than 90 seconds. |
| Delivery of administrative records is delayed | `audit.json` stays unhealthy for 45 seconds. |
| Some usage records expired | `expiredPending` is true. |
| The sign-in of an account could not be renewed | A due renewal has not worked, and the account's access ends within 15 minutes or has ended. The pool keeps trying. Read `renewals` in the [operator report](supervisor.md#monitor-the-task-and-stop-it). |
| The pool leaves out an account | A provider's answer says that use beyond the plan of an account would be paid, so the pool does not use it. Said once per account, also across restarts. Read `leftOut` in the [operator report](supervisor.md#monitor-the-task-and-stop-it). |
| An account that was left out because of paid use is used again | Its readings have been in order for three minutes. Its plan can still be used up. An account that was signed out or removed meanwhile gets no such message. |
| An account's usage page has given no complete answer for six hours | A Claude account serves on, a ChatGPT account for a day at most if `answers` calls it `proven`. An account that is left out stays out at least until its page answers. Said once, and no fault. Read `usagePages` and `answers` in the [operator report](supervisor.md#monitor-the-task-and-stop-it). |
| The usage pages answer again for every account | No account's page has been silent for six hours any more, and none still waits for its first answer after a restart or a new sign-in. |
| Nobody can use Claude now | At least one Claude account is left out like that, and no other one has been read for four minutes. Said once. |
| Nobody can use Codex now | The same for Codex. |
| An account serves Claude again | Three minutes with an account that has something left, after the message above. |
| An account serves Codex again | The same for Codex. |
| The supervised Gateway is not available | The Gateway was retired, raised an alarm or stopped reporting. Only with that profile. |
| The supervisor could not write its record | `publicationFailed` is true. |
| The health folders of this run cannot be found | The running release does not announce them, for example after a rollback to one without this reader. |
| The pool replaced itself after a fault | A verified automatic replacement is serving. |
| The pool is serving and the reported problems have cleared | Three minutes of service without any problem after a report. After a start also one Watch reading that is at least two minutes younger than the start. Once an account's sign-in was reported, an account that is out counts as a problem, also after a restart, until it is signed out or in again. A release from before this rule forgets the account when it restarts. While such a release runs, check with `pools admin status` before you trust this message. |

Each message is sent once per problem, except the reminders above. One that comes back within three minutes belongs to the same report. After three minutes without it, or once the pool has replaced itself, the next one is reported again, whatever else is still open. A clean planned stop is silent. If an account that was reported is still out in the next run, its all-clear comes there. A pool that is down gives one message about that, not one for each reading that stops with it.

An account left out because of paid use is no fault. Neither that message nor the one about its provider holds back the all-clear of another problem. The reader keeps what it said in `left-out.json` in its private folder and knows an account by its place in the accounts file. After a change of that file it forgets those places and says once more that an account is left out, if one still is.

## What it cannot do

- It reads files. It does not send a request through the pool, so it cannot confirm that a model answers.
- After it reported a silent supervisor it cannot see whether the unsupervised containers die later. Treat that message as an outage.
- While the pool waits for something outside, Watch has no new readings and may report that in its own channel.
- Watch names the provider and the incident in its own notices. The reader only says that something needs attention.
- Messages wait in order while the webhook is unreachable, also across a restart of the reader, at most the last 100. The time in a message is when the reader saw the change. If a reply is lost, a message can arrive twice. A destination that posts a message but takes longer than ten seconds to answer gets it again about every minute until it answers in time. The reader never gives up on a message, because it cannot tell a slow destination from a lost one.
- After ten minutes without an accepted message the reader stops calling the heartbeat address, so that the other host raises the alarm. A revoked webhook therefore shows up there.

`journalctl -u managed-pool-reader` shows the same sentences and the reader's own failures, never an address. `The reader's own record was unusable` means that an open problem may be reported once more.
