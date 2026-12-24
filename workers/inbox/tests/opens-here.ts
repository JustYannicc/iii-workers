// Says as JSON how the page opens at each socket named on the command line.
import { opens } from "./opens.ts";

const seen: Awaited<ReturnType<typeof opens>>[] = [];
for (const socket of process.argv.slice(2)) {
  // oxlint-disable-next-line no-await-in-loop -- one socket after the other.
  seen.push(await opens(socket));
}
process.stdout.write(JSON.stringify(seen));
