// Makes the last read of every record older in a running writer: `node age14.mjs <minutes>`. Nothing installed changes,
// and no clock does. The writer keeps a mark with two times for each record it read. Only those move.
// Its debugger must be open on 127.0.0.1:9229 and is closed again at the end.
import assert from "node:assert/strict";

const minutes = Number(process.argv[2]);
assert.ok(minutes > 0);
const [target] = await (await fetch("http://127.0.0.1:9229/json/list")).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
const waiting = new Map();
socket.addEventListener("message", ({ data }) => {
  const { id, result, error } = JSON.parse(data);
  waiting.get(id)?.(error ? { error } : result);
});
let last = 0;
const ask = async (method, params = {}) => {
  last += 1;
  const answer = new Promise((resolve) => {
    waiting.set(last, resolve);
  });
  socket.send(JSON.stringify({ id: last, method, params }));
  const result = await answer;
  assert.ok(!result.error && !result.exceptionDetails, `${method} failed`);
  return result;
};
const older = function older(shift) {
  let count = 0;
  for (const map of this) {
    for (const mark of map.values()) {
      if (
        typeof mark === "object" &&
        mark !== null &&
        typeof mark.at === "bigint" &&
        typeof mark.wall === "number" &&
        typeof mark.stamp === "string" &&
        /^[a-f0-9]{64}$/u.test(mark.digest)
      ) {
        mark.at -= BigInt(shift) * 1_000_000n;
        mark.wall -= shift;
        count += 1;
      }
    }
  }
  return count;
};
const { result } = await ask("Runtime.evaluate", { expression: "Map.prototype" });
const { objects } = await ask("Runtime.queryObjects", {
  prototypeObjectId: result.objectId,
});
const { result: moved } = await ask("Runtime.callFunctionOn", {
  arguments: [{ value: Math.round(minutes * 60_000) }],
  functionDeclaration: older.toString(),
  objectId: objects.objectId,
  returnByValue: true,
});
process.stdout.write(`OLDER ${moved.value}`);
await ask("Runtime.evaluate", {
  expression: "setTimeout(() => process.getBuiltinModule('node:inspector').close(), 200)",
});
socket.close();
