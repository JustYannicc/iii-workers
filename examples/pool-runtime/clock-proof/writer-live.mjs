// Real signals.ts with a wall clock that a file sets. Runs until it is told to stop.
import { readFileSync } from "node:fs";
const [, , source, file, offset, idle] = process.argv;
const real = Date.now;
Date.now = () => real() + Number(readFileSync(offset, "utf-8") || 0);
const { writerSignals } = await import(source);
const s = writerSignals(file, { runSequence: 1, launchOrdinal: 0 });
s.generation(7);
const confirm = () => s.declare(Math.ceil(Date.now() + 25_000));
const read = () => { s.renewals([]); s.record("scheduled_inventory_available"); };
confirm(); read();
setInterval(confirm, 5000); setInterval(read, 15_000);
// A real writer answers requests all the time. An idle process runs a deferred write late.
if (idle !== "idle") setInterval(() => {}, 50);
process.on("SIGTERM", async () => { s.fault("admission_deadline"); await s.close(); process.exit(0); });
