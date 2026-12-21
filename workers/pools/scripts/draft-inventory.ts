import { draftInventory } from "gateway/managed";

try {
  const [from, until] = process.argv.slice(2);
  const draft = await draftInventory(process.env, Number(from), Number(until));
  process.stderr.write(
    "Review against the provider plans before installing. Times come from the command line.\n"
  );
  for (const source of draft.sources) {
    process.stderr.write(`${source}\n`);
  }
  process.stdout.write(draft.text);
} catch {
  process.stderr.write(
    "Cannot draft expected inventory. Check the pool, accounts, proxy and validity in epoch milliseconds (up to 30 days).\n"
  );
  process.exitCode = 1;
}
