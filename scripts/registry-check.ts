// Every worker that asks to be published: its proof is complete (scripts/publish-proof.ts), and
// its version is not on the registry with other bytes, which would mean its code changed and its
// version did not. Fails on either; workers that do not ask are skipped, since their names may be
// someone else's on the registry.
//   pnpm registry-check            # every worker
//   pnpm registry-check reader     # just these
// In GitHub Actions it writes `publish`, the folders whose version is not on the registry yet,
// to $GITHUB_OUTPUT: what the publish job on main publishes.
import { appendFileSync, existsSync } from "node:fs";

import { refusedMessage } from "./publish-proof.ts";
import {
  bumpMessage,
  pack,
  publishedSha256,
  readWorker,
  sha256,
  standing,
  workerFolders,
} from "./registry.ts";
import type { Worker } from "./registry.ts";

const given = process.argv.slice(2);
const workers = await Promise.all(
  (given.length > 0 ? given : workerFolders()).map(readWorker)
);

/** The worker's folder when it is to be published, undefined when not; throws when it fails. */
const check = async (worker: Worker): Promise<string | undefined> => {
  if (worker.opt.kind === "off") {
    return undefined;
  }
  if (worker.opt.kind === "refused") {
    throw new Error(
      refusedMessage(worker.name, worker.folder, worker.opt.problems)
    );
  }
  const local = sha256(pack(worker.folder));
  const published = await publishedSha256(worker.name, worker.version);
  const verdict = standing(local, published);
  if (verdict === "bump") {
    throw new Error(bumpMessage(worker, published));
  }
  console.log(
    `${worker.name} ${worker.version}: ${verdict === "new" ? "not on the registry yet, to be published" : "on the registry with these bytes"}`
  );
  return verdict === "new" ? worker.folder : undefined;
};

const results = await Promise.allSettled(workers.map(check));
const failures = results.flatMap((result) =>
  result.status === "rejected"
    ? [
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason),
      ]
    : []
);
const publish = results.flatMap((result) =>
  result.status === "fulfilled" && result.value !== undefined
    ? [result.value]
    : []
);
const asking = workers.filter((worker) => worker.opt.kind !== "off").length;
console.log(
  asking === 0
    ? "No worker records a proof, so none is published."
    : `To publish: ${publish.join(" ") || "none"}`
);
const output = process.env.GITHUB_OUTPUT;
if (output !== undefined && existsSync(output)) {
  appendFileSync(output, `publish=${publish.join(" ")}\n`);
}
for (const failure of failures) {
  console.error(failure);
}
process.exit(failures.length > 0 ? 1 : 0);
