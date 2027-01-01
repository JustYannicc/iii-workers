# container-job

A worker can share work between calls and, when needed, run tools in rootless Podman. Both entry points use Effect scopes. Neither registers a function.

## `container-job/jobs`

Build `makeJobs<Result, Failure, Progress>()` in the worker layer, once per result type. The worker chooses the key. Include everything that affects the answer, including restrictions on what the job may reach.

- `start` joins an existing job by key or forks work in the worker scope. `find` returns running and recently finished jobs. A restart loses the registry.
- `newProgress` and `reporting` track stages and timed steps. Supply a stage callback to announce changes. `waitFor` limits one caller's wait. On timeout, `working` snapshots progress while the job continues.
- The job has its own time limit. The worker maps failures and completes its storage and reporting before waiters get the result. `retain` chooses how long the result stays available. `forget` can expire successes and failures at different ages.

See [reader](../../workers/reader/src/readings.ts) for a reading session and [media](../../workers/media/src/jobs.ts) for progress events.

## `container-job/podman`

Build `makeRunner` once per worker. Give it a dedicated data directory, worker name, rootless Podman command and locally built image pinned by the operator. The host owns these values. The runner passes `--pull=never` and uses the configured reference as supplied. A local tag must stay fixed for the job. Use an image ID for an immutable reference. `check` checks the command, image and guard arguments. It cannot attest to host configuration.

Open a `session` in a job scope. It holds one concurrency slot until cleanup. CPU, memory, process and lifetime limits apply to the tools container. Each program also has its own timeout. The image needs `sleep` and `timeout`. Use `session("nothing")` for files. A link job starts a separate guard with the given `network` arguments or uses a guard on the host. For the latter, give `guard` a `socketDir` and a `check` effect instead of `network`. The runner checks the guard at status time and after acquiring a slot, then mounts its socket folder read-only for the job. Both modes start a forwarder and wait for it. The tools container always has networking disabled. The worker supplies the guard files and proxy address, as [media](../../workers/media/src/argv.ts) does.

Use `scratch` for a scoped directory and `session.copy` to move a file. `makeTransfers` streams regular files through signed storage URLs and takes the worker's failure mapping. Keep bucket policy and object expiry in the worker. At startup, call `clearScratch` before accepting work. The runner reads old container names before accepting jobs and retries cleanup of the containers each job owned, tools first. Older notes always request both removals. A failed removal leaves the note for the next start.
