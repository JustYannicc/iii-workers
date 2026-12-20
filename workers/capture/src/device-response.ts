import type { ServerResponse } from "node:http";

export interface Delivery {
  readonly prepared: () => void;
  readonly idleMs: number;
  readonly reserve?: (bytes: number) => boolean;
}

export const DEFAULT_IDLE_MS = 30_000;

// Socket timeouts can take an extra interval when bytes are queued. Measure
// progress at the response instead, including when streaming a file.
export const beginResponse = (
  res: ServerResponse,
  code: number,
  length: number,
  audio: boolean,
  delivery?: Delivery
) => {
  delivery?.prepared();
  if (code >= 400) {
    res.setHeader("connection", "close");
  }
  res.writeHead(code, {
    "cache-control": "no-store",
    "content-length": length,
    "content-type": audio ? "audio/wav" : "application/json",
    "x-content-type-options": "nosniff",
  });
  const timer = setTimeout(() => {
    res.destroy();
  }, delivery?.idleMs ?? DEFAULT_IDLE_MS);
  const progress = () => {
    timer.refresh();
  };
  const stop = () => {
    clearTimeout(timer);
    res.off("drain", progress);
  };
  res.on("drain", progress);
  res.once("finish", stop);
  res.once("close", stop);
};

// Do not enqueue a whole recording as one write. Each drain refreshes the deadline.
export const sendBytes = (res: ServerResponse, data: Uint8Array) => {
  const size = 64 * 1024;
  let offset = 0;
  const write = () => {
    while (offset + size < data.byteLength) {
      const part = data.subarray(offset, offset + size);
      offset += size;
      if (!res.write(part)) {
        res.once("drain", write);
        return;
      }
    }
    res.end(data.subarray(offset));
  };
  write();
};
