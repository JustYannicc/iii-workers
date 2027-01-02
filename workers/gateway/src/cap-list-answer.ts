import type { IncomingMessage, ServerResponse } from "node:http";

import { uniqueListFields } from "./cap-json.ts";
import { allowedList } from "./cap-models.ts";
import type { ListFormat } from "./cap-models.ts";
import { isListEncoding, unpackList } from "./list-encoding.ts";

const send = (
  res: ServerResponse,
  status: number,
  value:
    | NonNullable<Awaited<ReturnType<typeof allowedList>>>
    | { error: string }
) => {
  if (res.destroyed || res.headersSent) {
    return;
  }
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "cache-control": "no-store",
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
};

export const listFailure = (res: ServerResponse) => {
  send(res, 502, { error: "The gateway could not read the model list." });
};

interface ListRead {
  readonly answer: IncomingMessage;
  readonly res: ServerResponse;
  readonly format: ListFormat;
  readonly models: readonly string[];
  readonly most: number;
  readonly encoding: string;
  readonly edit: (plain: Buffer) => Promise<Buffer | undefined>;
}

// No upstream status text, headers or partial bytes reach the caller. Check
// for duplicate fields before a list edit can collapse them into one.
const shorten = async (read: ListRead, body: Buffer) => {
  const { encoding, most, models, format } = read;
  if (
    !isListEncoding(encoding) &&
    encoding !== "br" &&
    encoding !== "deflate"
  ) {
    return;
  }
  const text = unpackList(body, encoding, most);
  if (text === undefined || !uniqueListFields(text)) {
    return;
  }
  return await allowedList(text, format, models, read.edit);
};

export const holdCappedList = (read: ListRead, touch: () => void) => {
  const { answer, res, most } = read;
  const chunks: Buffer[] = [];
  let size = 0;
  answer.on("data", (chunk: Buffer) => {
    touch();
    size += chunk.length;
    if (size > most) {
      answer.destroy();
      listFailure(res);
      return;
    }
    chunks.push(chunk);
  });
  const finish = async () => {
    const list = await shorten(read, Buffer.concat(chunks));
    if (list === undefined) {
      listFailure(res);
    } else {
      send(res, 200, list);
    }
  };
  answer.on("end", () => {
    finish().catch(() => {
      listFailure(res);
    });
  });
};
