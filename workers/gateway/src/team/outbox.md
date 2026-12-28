# Gateway usage outbox

`openOutbox(generation)` is an opt-in component for a single Gateway pool. It starts no listener or background job. Use a private PostgreSQL client outside an iii invocation. Give it a trusted schema dedicated to the pool, with full visibility of the outbox and Ledger tables, the default read committed isolation level and a working generation lease. Reserve this writer as the only producer of attempts and interval certificates.

Open once after acquiring the generation, before accepting requests. Opening, flushing and certifying own their transactions. A second open or another pool cannot claim the writer. If the opening commit is uncertain, stop and acquire a new generation. Keep the writer row, lease, queue and Ledger tables together across restarts.

## Recording attempts

Use the original client and the router's generation checks through the enclosing commit. Let any hook failure abort the transaction. Never include a provider call in it.

- In the admission transaction call `begin(ticket, team, caller, waitMs, evidence)`. Use a fresh delivery UUID per attempt and the resolved provider and model. Take the team, opaque owner ID and paired directory revision and history from the same fresh verification. Omit evidence if unavailable. The writer cannot verify the origin of those values.
- In the settlement transaction call `finish(id, status, usage, stage)`. The default stage is terminal. A rejected attempt, or one whose account began to renew right before the send, stays pending with `reselecting` while it awaits reselection. Mark it `retried` when admitting its successor or terminal if reselection ends. A replacement makes unfinished rows ready with their last committed outcome. An untouched placeholder counts as interrupted with unknown usage.
- The outbox keeps the delivery ID and bounded turn, including timing buckets. Account identifiers, caller IDs and directory evidence stay out of the usage tables. The writer keeps contributor witnesses in memory until it observes the end of the quarter. It keeps delivery UUIDs until it advances past that quarter.

## Delivery and coverage

Run `flush` regularly. It delivers up to 64 ready model turns per transaction. Ledger deduplicates identical deliveries and refuses conflicting ones. The database clock controls the 30-day retention cutoff. After a committed flush, `expiredPending` supplies the generation's expiry reading. An unknown outcome or lost lease withholds the reading.

The Ledger insert and outbox delete commit together. [Gateway](outbox.ts#L163-L194) calls `record` and deletes each delivered row inside [one fenced transaction](outbox.ts#L71-L87), opened by [`fenced`](../../../../packages/iii-effect-adapters/src/generation.ts#L105-L118). [Ledger's `record`](../../../ledger/src/ingest.ts#L225-L229) wraps [the insert](../../../ledger/src/ingest.ts#L127-L157) in `withTransaction` on the same SQL client. Effect uses a savepoint for that nested call. There is no point where the insert has committed and the matching delete is still pending. The writer can still lose the reply to the outer commit.

Run `certify` after flushing. A true return means the cursor advanced one quarter, including when it left a gap. A false return means it is waiting for both clocks or outstanding rows. Start coverage after the opening quarter and any later inherited data. A fully observed idle quarter can be sealed. When PostgreSQL rejects a routing transaction with a serialization failure, the next attempt releases the previous attempt's pending reservation after it rechecks the same lease. The router's next attempt after a database outage does the same. If the lost COMMIT was saved after all, the released delivery no longer matches Ledger and leaves a gap. If the COMMIT of a close loses its answer, the next pass reads the cursor under the same quarter's lock. A cursor exactly one quarter further in the same generation means that the close was saved. It counts as sealed only if this writer had sealed it and the certificate is there, otherwise as a gap. Any other cursor is refused. A rollback without a retry, unconfirmed admission, expired delivery or mismatch with Ledger leaves a gap. Missing or inconsistent directory evidence withholds contributor groups. An interval certificate alone establishes neither authorization nor provider billing.

The managed writer refuses new requests from a failed pass until one goes well. After a failure that can be an outage it asks the database, four times a second at first and once a second after 60 times. Once the database answers, the next pass starts at once. If four questions in a row time out, a pass is tried anyway, since a slow database can still serve one. If it was there all along, one extra pass follows in case the outage was already over. Any other failure waits five seconds, and so does everything after three early passes without a good one.

After each failed pass the writer says what may have to be repaired, once the database answers: `usage_record`, `usage_quarter` or `usage_database`. The step that failed decides, because the storage boundaries hide the row and the right. An outage, a refused login and a database that never answers name nothing, and take back nothing that was named before. The next good pass does, and so does a lost lease, which ends this writer anyway. The [managed supervisor](../../../../examples/pool-runtime/managed/supervisor.md#wait-for-the-usage-records) then waits for the repair, and the same writer serves again after the next good pass.

## Weekly releases

With `openOutbox(generation, true)` the managed writer also opens a tool collector. Its flush queues only a newly released week, in the same fenced transaction as the local insert. An existing delivery or Ledger receipt vetoes a new version. The writer never reconstructs a delivery from local reports.

The `turn` column holds an envelope with `kind: "tool_week"`, the Monday and the exact compact release as text. The delivery ID is a UUIDv8 derived from the pool and Monday. The bucket is the Tuesday close after grace. Run `flushWeeks` to deliver up to eight weeks in a separate fenced transaction, including inherited releases. The model cursor, certification and 30-day attempt sweep ignore these rows. Ledger refuses expired releases after its 181-day window. A pending delivery holds offline restore verification. See [weekly tool counts](../../../pools/README.md#weekly-tool-counts).

## PostgreSQL checks

Run `node tests/live-booking-restart.ts` with `LEASE_PG_BIN` set to a folder of PostgreSQL 18 programs. It starts its own disposable servers and stops them before, inside and during the COMMIT of a booking, an admission and a second choice. Every answer has to be booked once, and the writer has to go on. A successor that took over meanwhile, a broken table and a database that stays away for 15 seconds still end it. CI runs it as part of `live-usage.ts`.

Run `node tests/live-quarter-close.ts` the same way. It stops a server before, inside and right after the COMMIT that closes a quarter, and once more during the look that follows. Then it breaks only the line, so the old session saves its COMMIT late. Each quarter has to be sealed once and the writer has to go on. CI runs it as part of `live-usage.ts` too.

Run `node tests/live-ledger-pause.ts` the same way. It restarts and crashes a server under the regular passes, and ends the writer's session inside Ledger's insert. The pool has to be able to serve within three seconds after the database answers again, so without the five-second pause. A pass that PostgreSQL refuses keeps its five seconds. CI runs it as part of `live-usage.ts` too.

Run `node tests/live-ledger-stuck.ts` the same way. It damages the usage records of a running writer in six ways and repairs them. The writer has to say what is wrong each time, serve again by itself, book each answer once and seal the quarter once. CI runs it as part of `live-usage.ts` too.

For the PostgreSQL check, run `node tests/live-usage.ts` from the Gateway folder with `OUTBOX_TEST_PORT` and `OUTBOX_TEST_PASSWORD` set for an empty disposable database on a random loopback port. The check uses the postgres database and role and leaves its tables there. Discard the database afterwards.

Run `node tests/live-routing-usage.ts` with the same settings and a **separate empty database** to check the router hooks through Ledger. The first process retries a definite rejection with unknown usage, settles the successful attempt and exits during settlement of another request. Its replacement recovers the interrupted attempt without resending it. The check forces a flush rollback and delivers an already recorded receipt through a later generation. It checks per-attempt usage, terminal request counts and quota adjustments. No provider is contacted, so this cannot establish a provider charge or deduplicate a new client request.

The same check feeds a synthetic stream to the answer parser across a lease change. A late response with token counts cannot settle the old ticket. The new router refuses dispatch of the old ticket. The new writer delivers one terminal interrupted attempt with unknown usage. This checks accounting only. The relay must stop forwarding output when ownership is lost.

Run `node tests/live-commit-ack.ts` with the same settings on another **empty disposable database**. It uses a deferred trigger to pause the flush in COMMIT. A second connection sees all three deliveries committed and the outbox empty before the test discards the writer's unread reply. The writer reports an uncertain outcome. Its replacement flushes zero rows twice, with the same three deliveries, one estimate and unchanged quota charges.
