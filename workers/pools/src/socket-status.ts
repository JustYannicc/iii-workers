import { readStatus } from "gateway/managed";
import type { socketDoor } from "gateway/managed";
import { encodeSocketStatus } from "managed-contract/socket-status";

import type { readLaunch } from "./supervision.ts";

type Launch = Pick<
  ReturnType<typeof readLaunch>,
  "runSequence" | "launchOrdinal"
>;
type StatusRoute = NonNullable<Parameters<typeof socketDoor>[3]>;

// The listener already verified the peer, HTTP version, path and single use.
export const socketStatus = (launch?: Partial<Launch>): StatusRoute => {
  const { runSequence, launchOrdinal } = launch ?? {};
  return async (writer, req, res) => {
    res.sendDate = false;
    if (
      req.method !== "GET" ||
      req.rawHeaders.length !== 4 ||
      req.headers.host !== "localhost" ||
      req.headers.connection !== "close"
    ) {
      res.writeHead(404, { Connection: "close", "Content-Length": 0 });
      res.end();
      return;
    }

    const body =
      runSequence !== undefined &&
      launchOrdinal !== undefined &&
      writer?.generation !== undefined
        ? encodeSocketStatus({
            runSequence,
            launchOrdinal,
            generation: writer.generation,
            status: await readStatus(writer.status),
          })
        : undefined;
    if (res.destroyed) {
      return;
    }
    if (body === undefined) {
      res.writeHead(503, { Connection: "close", "Content-Length": 0 });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Connection: "close",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  };
};
