// Fail when a worker's version is on the registry with other bytes: its code changed and its
// version did not. Checks every worker that opts into publishing, or the folders given.
//   pnpm registry-check            # every worker with "iii": { "publish": true }
//   pnpm registry-check reader     # just these
//   pnpm registry-check --list     # print the folders that opt in, check nothing
// Workers that do not opt in are skipped: their names may be someone else's on the registry.
import {
  bumpMessage,
  pack,
  publishedSha256,
  readWorker,
  sha256,
  standing,
  workerFolders,
} from "./registry.ts";

const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const given = args.filter((arg) => arg !== "--list");
const workers = (given.length > 0 ? given : workerFolders()).map(readWorker);

let failed = false;
for (const worker of workers) {
  if (!worker.publish) {
    if (given.length > 0) {
      console.log(`${worker.name}: not opted into publishing, skipped`);
    }
    continue;
  }
  if (listOnly) {
    console.log(worker.folder);
    continue;
  }
  const local = sha256(pack(worker.folder));
  // oxlint-disable-next-line no-await-in-loop -- one worker at a time, in order
  const published = await publishedSha256(worker.name, worker.version);
  const verdict = standing(local, published);
  if (verdict === "bump") {
    console.error(bumpMessage(worker));
    failed = true;
  } else {
    console.log(
      `${worker.name} ${worker.version}: ${verdict === "new" ? "not on the registry yet" : "on the registry with these bytes"}`
    );
  }
}
process.exit(failed ? 1 : 0);
