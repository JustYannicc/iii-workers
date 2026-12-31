// One person's script, in a process of its own, so that nothing it does slows the test's clock or the second person down.
// It keeps so many requests open and sends the next one the moment one is answered or refused.
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";

const { host, port, headers, kinds, open, patient, seconds } = JSON.parse(
  readFileSync(0, "utf8")
);
const agent = new Agent({ keepAlive: false, maxSockets: Infinity });
const ended = {};
// Tenths of a second in which the Gateway's own door was shut: it never asked the writer.
const shut = new Set();
let sent = 0;
let served = 0;
let silent = 0;
let stopping = false;
const pause = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const once = ({ path, body }) =>
  new Promise((resolve) => {
    let seen = "";
    let status;
    let after;
    const done = () => {
      resolve({
        after,
        code: /"(?:code|type)":"([a-z_]{1,40})"/u.exec(seen)?.[1],
        complete:
          status === 200 && /message_stop|response\.completed/u.test(seen),
        status,
      });
    };
    const asked = request(
      { agent, headers, host, method: "POST", path, port, timeout: 60_000 },
      (reply) => {
        status = reply.statusCode;
        after = reply.headers["retry-after"];
        reply.setEncoding("utf8");
        reply.on("data", (part) => {
          seen = (seen + part).slice(-4096);
        });
        reply.on("close", done);
      }
    );
    asked.on("timeout", () => asked.destroy());
    asked.on("error", done);
    asked.end(body);
  });

const loop = async (first) => {
  for (let number = first; !stopping; number += 1) {
    sent += 1;
    const answer = await once(kinds[number % kinds.length]);
    if (answer.complete) {
      served += 1;
      continue;
    }
    if (answer.status === undefined) {
      // Nobody answered at all. Without a pause this would only keep the machine busy.
      silent += 1;
      await pause(100);
      continue;
    }
    const word = `${answer.status} ${answer.code}, Retry-After ${answer.after}`;
    ended[word] = (ended[word] ?? 0) + 1;
    if (answer.code === "managed_unavailable") {
      shut.add(Math.floor((performance.now() - began) / 100));
    }
    if (patient) {
      await pause(1000 * Number(answer.after ?? 1));
    }
  }
};

process.stdout.write("started\n");
const began = performance.now();
const loops = Array.from({ length: open }, (_none, number) => loop(number));
await pause(1000 * seconds);
stopping = true;
const took = (performance.now() - began) / 1000;
const { system, user } = process.cpuUsage();
const own = Math.round((user + system) / 1e4 / took) / 100;
const inTime = { sent, served };
await Promise.all(loops);
process.stdout.write(
  `${JSON.stringify({
    sent,
    "sent a second": Math.round((10 * inTime.sent) / took) / 10,
    served,
    "not served": ended,
    "no answer at all": silent,
    "the Gateway's door was shut, seconds in all, from": [
      shut.size / 10,
      [...shut].filter((tenth) => !shut.has(tenth - 1)).map((tenth) => tenth / 10),
    ],
    "seconds it ran": Math.round(10 * took) / 10,
    "processors the test itself used": own,
    "the test took more than half a processor": own > 0.5,
  })}\n`
);
