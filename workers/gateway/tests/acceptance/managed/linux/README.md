# Managed socket routes on Linux

**Use a disposable Linux VM only.** The test needs root to create private mount and PID namespaces and start processes as different numeric users. Run only trusted code on a fresh VM without secrets. Never run this on a service host. The explicit flag is required even in CI.

Use Ubuntu 24.04 with Python 3.12 at `/usr/bin/python3`, util-linux, tini, acl, OpenSSL, lsof, procps, tar and PostgreSQL 18 binaries in `/usr/lib/postgresql/18/bin`. The VM must support POSIX ACLs on tmpfs. Install the repository's pinned Node and pnpm versions. Allow downloads of the checksum-verified iii binary and the scratch engine's stock workers. From the repository root run

```sh
pnpm install --frozen-lockfile
sudo -n /usr/bin/python3 -IBSu workers/gateway/tests/acceptance/managed/linux/check.py --allow-root-linux-proof
```

Allow ten minutes after installation. A nonzero exit means the proof failed. The script prints fixed progress and result labels. It refuses assigned test IDs. It uses a private passwd mount for PostgreSQL, no host account changes, and temporary filesystems for the database, sockets, home directories and logs. Exiting the PID namespace kills remaining children, including detached engine processes, and releases the mounts.

## What passes

- The [managed fixture](../README.md) runs as 10001:10001 with a disposable engine and database, real Access, a local issuer and synthetic data. The proxy fixture accepts its owner. Pools can stat its 0600 listener but gets EACCES on connect. Only then does the fixture grant Pools access by UID.
- The production Pools entry runs as 10002:10004. A test transport runs as 10003:10004 with a read-only bind mount. It forwards each fixture request on the stream returned by `connectManaged`. Both ends use Linux peer credentials. Device sign-in and key issuance succeed. The policy read returns 403 with a device session and 200 after administrator sign-in. The audit contains both outcomes. The evidence scan detects a planted marker and checks for issued values.
- A raw client sends the same readiness request before and after each refusal. A different UID with the right group, the right UID with a different primary group, and the right IDs with mode 0666 must each connect and receive EOF or reset without HTTP bytes. The wrong-group probe has 10004 as a supplementary group solely to let it connect. A failed connect or a refusal taking 1.75 seconds or longer fails the test, so the two-second peer timeout cannot count as a refusal.
- A raw listener running as Pools answers requests without checking the client. The verified client must refuse mode 0666 and a wrong socket owner while the listener records a connection with zero request bytes each time. The same listener must receive a full request and answer it with 200 at mode 0660 with the right owner before, between and after those cases.

This checks the legacy sidecar denial only. The [launcher test](../../../../../../examples/pool-runtime/managed/tests/sidecar.py) separately runs both ACL publishers with synthetic listeners, transfers bytes on all three sockets, checks mount direction and Gateway denial, and rejects stale entries and changed modes. Its proxy uses 10008 and requires empty dedicated volumes before bind. This fixture has a running proxy by the time it tests 0600.

The test transport does not exercise the ordinary Gateway handover. Packaged images, the new sidecar access path, Fargate, database isolation and cloud identity remain outside this test.
