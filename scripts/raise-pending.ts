// The workers that still raise their own events with `call`, which `pnpm check:worker` lets pass:
// each moves to `raise` with `node scripts/raise-events.ts <worker>` and comes off the list. The
// list is exact both ways: a worker on it that already uses `raise` fails the check until it is
// taken off, so the list only shrinks.
export const RAISE_PENDING: ReadonlySet<string> = new Set([
  "aws",
  "connect",
  "patreon",
  "web-sessions",
]);
