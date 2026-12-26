// Stands where a database would and shows a client one certificate. It answers the client's request for
// encryption, passes the handshake on to the server that really holds that certificate, and then only watches:
// a client that trusts the certificate sends its login next, one that does not hangs up. No login is passed on.
import { readFileSync, appendFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { connect, createServer } from "node:net";
import { createServer as tlsServer } from "node:tls";

const [bind, port, targetsFile, log] = process.argv.slice(2);
// name -> { public: true } | { cert, key }
const targets = JSON.parse(readFileSync(targetsFile, "utf8"));
const HANDSHAKE = 22;
const CHANGE = 20;
const DATA = 23;
const CLOSE_NOTIFY = 19;

const serverName = (record) => {
  let at = 5 + 4 + 2 + 32;
  at += 1 + record[at];
  at += 2 + record.readUInt16BE(at);
  at += 1 + record[at];
  const end = at + 2 + record.readUInt16BE(at);
  at += 2;
  while (at < end) {
    const kind = record.readUInt16BE(at);
    const size = record.readUInt16BE(at + 2);
    if (kind === 0) {
      const length = record.readUInt16BE(at + 7);
      return record.toString("latin1", at + 9, at + 9 + length);
    }
    at += 4 + size;
  }
  return "";
};

const local = new Map();
// Asked once, before a test points these names at this relay.
const addresses = new Map();
for (const [name, target] of Object.entries(targets)) {
  if (target.public) {
    addresses.set(name, (await lookup(name, { family: 4 })).address);
    continue;
  }
  const server = tlsServer(
    { cert: readFileSync(target.cert), key: readFileSync(target.key) },
    (socket) => {
      socket.on("error", () => socket.destroy());
      socket.resume();
    }
  );
  server.on("tlsClientError", () => {});
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  local.set(name, server.address().port);
}

createServer((client) => {
  let pending = Buffer.alloc(0);
  let asked = false;
  let upstream;
  let name = "";
  let tls13 = false;
  let data = 0;
  let verdict = "";
  const say = (text) => {
    if (verdict) return;
    verdict = text;
    appendFileSync(log, `${JSON.stringify({ name, verdict: text })}\n`);
  };
  const end = () => {
    client.destroy();
    upstream?.destroy();
  };
  const open = (hello) => {
    name = serverName(hello);
    const target = targets[name];
    if (!target) {
      say("unknown name");
      end();
      return;
    }
    upstream = target.public
      ? connect(443, addresses.get(name))
      : connect(local.get(name), "127.0.0.1");
    upstream.on("error", () => {
      say("no server");
      end();
    });
    let first = true;
    upstream.on("data", (bytes) => {
      if (first && bytes[0] === HANDSHAKE) {
        // The version extension of the server's first message is the only place that names TLS 1.3.
        tls13 = bytes.includes(Buffer.from([0, 43, 0, 2, 3, 4]));
      }
      first = false;
      client.write(bytes);
    });
    upstream.on("close", () => client.destroy());
    upstream.write(hello);
  };
  const record = (bytes) => {
    if (!upstream) {
      open(bytes);
      return;
    }
    const kind = bytes[0];
    if (kind === HANDSHAKE || kind === CHANGE) {
      upstream.write(bytes);
      return;
    }
    if (kind !== DATA) {
      say("refused");
      end();
      return;
    }
    data += 1;
    // Under TLS 1.3 the client's last handshake message looks like data. What follows is a login or a goodbye.
    if (tls13 && data === 1) return;
    say(bytes.length - 5 > CLOSE_NOTIFY ? "accepted" : "refused");
    end();
  };
  client.on("error", end);
  client.on("close", () => {
    say(upstream ? "refused" : "left early");
    end();
  });
  client.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    if (!asked) {
      if (pending.length < 8) return;
      if (pending.readUInt32BE(0) !== 8 || pending.readUInt32BE(4) !== 80_877_103) {
        say("not encrypted");
        end();
        return;
      }
      asked = true;
      pending = pending.subarray(8);
      client.write("S");
    }
    while (pending.length >= 5 && pending.length >= 5 + pending.readUInt16BE(3)) {
      const size = 5 + pending.readUInt16BE(3);
      const bytes = Buffer.from(pending.subarray(0, size));
      pending = pending.subarray(size);
      record(bytes);
      if (client.destroyed) return;
    }
  });
}).listen(Number(port), bind, () => {
  console.log("Relay listening");
});
