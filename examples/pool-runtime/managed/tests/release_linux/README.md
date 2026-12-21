# Rehearse the managed release on Linux ARM64

Use a fresh GitHub-hosted Ubuntu 24.04 ARM64 VM with the repository's pinned Node and pnpm versions, locked dependencies, Go from the proxy module, PostgreSQL 18, OpenSSL, GCC, Docker, Buildx and Docker Compose. The exercise needs passwordless sudo, a local empty Docker daemon, tmpfs with POSIX ACLs and anonymous access to the build inputs. Use a read-only checkout without persisted credentials. From the repository root run

```sh
python3 -IBSu examples/pool-runtime/managed/tests/release_linux/check.py --build
```

The builder stages two [releases](../../release.md) of the same checkout with different runtime revisions. The registry listens only on runner loopback. The administrator installs from each verified archive and compares running container IDs and mounts to the pinned images and generated task files. All three generations share one database and engine store. Each start uses a new task directory. The third start unpacks the original archive again. A failure stops the exercise. Discard the entire VM afterward.

PostgreSQL, the engine, stock workers, proxy, Pools, Access, Ledger and Watch are real. The vault backend, route worker, issuer, accounts and keys are disposable fixtures. The runtime trusts a disposable CA. The host uses a launcher for the same pinned Node to trust it even when setup strips the environment. The proxy notice file is a test marker. Do not distribute these images.

The Gateway service stays stopped. A client in its image uses its numeric identity and the read-only managed socket. No model traffic, real provider or external alarm destination is involved. Missing, stale and delivery-failure conditions are tested against copies of the readings. Watch can report unhealthy capacity without quota sampling. This checks rollback across runtime builds with the same schema, not upgrades from older schemas.
