// Stands between the pool and its database, and hands on each of the database's answers so many milliseconds later. It reads
// nothing: the connection stays encrypted from end to end.
import { connect, createServer } from "node:net";

const [host, port, wait] = process.argv.slice(2);
const ms = Number(wait);
let answers = 0;
let connections = 0;
const relay = createServer((client) => {
  connections += 1;
  client.setNoDelay(true);
  const database = connect({ host, noDelay: true, port: Number(port) });
  client.pipe(database);
  database.on("data", (bytes) => {
    answers += 1;
    setTimeout(() => {
      if (!client.destroyed) {
        client.write(bytes);
      }
    }, ms);
  });
  client.on("error", () => database.destroy());
  client.on("close", () => database.destroy());
  database.on("error", () => client.destroy());
  // What it said last still arrives.
  database.on("close", () => {
    setTimeout(() => client.destroy(), ms + 5);
  });
});
relay.listen(0, host, () => {
  process.stdout.write(`${relay.address().port}\n`);
});
process.on("SIGTERM", () => {
  process.stdout.write(`${JSON.stringify({ answers, connections })}\n`, () => process.exit(0));
});
