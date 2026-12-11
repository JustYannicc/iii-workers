// The workers that still raise their own events with `call`, which `pnpm check:worker` lets pass
// for now: each has changes of its own under way on the same lines, and moves to `raise` with
// them (`node scripts/raise-events.ts <worker>`). The list is exact both ways: a worker on it
// that already uses `raise` fails the check until it is taken off, so the list only shrinks.
export const RAISE_PENDING: ReadonlySet<string> = new Set([
  "aws",
  "connect",
  "patreon",
  "web-sessions",
]);
