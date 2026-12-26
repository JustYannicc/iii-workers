// The one program that runs in a tool's container. The container has no network: this listens
// where the tool looks for its service, and passes each request to the worker over this program's
// own output, a line of JSON each; the worker's answers come back the same way over its input. The
// command comes that way too, not in the container program's arguments; while the tool runs, the
// host's process list shows it as any other. No sign-in is here: the worker's side adds none
// either, connect does. It uses nothing but Node, which runs it as it is.
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

interface Start {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  /** Most bytes kept of each of the tool's outputs. */
  readonly most: number;
  readonly program: string;
}
interface Answer {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly id: number;
  readonly status: number;
}
interface Told {
  readonly answer?: Answer;
  readonly start?: Start;
}
/** What this program says: a request to pass on, or how the tool ended. */
type Saying =
  | {
      readonly ask: {
        readonly accept: string;
        readonly body: string;
        readonly content_type: string;
        readonly id: number;
        readonly method: string;
        readonly url: string;
      };
    }
  | {
      readonly done: {
        readonly code: number;
        readonly cut: boolean;
        readonly stderr: string;
        readonly stdout: string;
      };
    };

const HOME = process.env.TOOL_HOME ?? "/work";
const MOST_BODY = 8 * 1024 * 1024;

let here = "";
/** What a tool is given, with the place this listens at put in. */
const placed = (text: string) => text.replaceAll("{here}", here);

/** A frame as one line: a reader of lines ends one at these two characters as well. */
const lineOf = (frame: Saying) =>
  JSON.stringify(frame)
    .replaceAll("\u2028", String.raw`\u2028`)
    .replaceAll("\u2029", String.raw`\u2029`);
const say = (frame: Saying) => {
  process.stdout.write(`${lineOf(frame)}\n`);
};
const ended = (code: number) => {
  say({ done: { code, cut: false, stderr: "", stdout: "" } });
};

/** Ends the tool, once one runs. */
let endTool = () => {
  // Nothing runs yet.
};

const waiting = new Map<number, http.ServerResponse>();
let asked = 0;

const server = http.createServer((request, response) => {
  const parts: Buffer[] = [];
  let size = 0;
  request.on("data", (part: Buffer) => {
    size += part.length;
    if (size <= MOST_BODY) {
      parts.push(part);
    }
  });
  request.on("end", () => {
    if (size > MOST_BODY) {
      const message = "This request is too large to pass on.";
      response.writeHead(413, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message }, message }));
      return;
    }
    asked += 1;
    waiting.set(asked, response);
    say({
      ask: {
        accept: request.headers.accept ?? "",
        body: Buffer.concat(parts).toString("base64"),
        content_type: request.headers["content-type"] ?? "",
        id: asked,
        method: request.method ?? "GET",
        url: request.url ?? "/",
      },
    });
  });
});

const answer = ({ body, headers, id, status }: Answer) => {
  const response = waiting.get(id);
  waiting.delete(id);
  // The next page, and where a redirect leads, are found here too, not at the service's own address.
  const { link, location, ...rest } = headers;
  const given: Record<string, string> = rest;
  if (link !== undefined) {
    given.link = link.replaceAll(/<https?:\/\/[^/>]+/gu, `<http://${here}`);
  }
  if (location !== undefined) {
    given.location = `http://${here}${location}`;
  }
  response?.writeHead(status, given);
  response?.end(Buffer.from(body, "base64"));
};

/** Keeps the first `most` bytes of a stream. */
const keep = (stream: Readable, most: number) => {
  const parts: Buffer[] = [];
  let size = 0;
  stream.on("data", (part: Buffer) => {
    parts.push(part.subarray(0, Math.max(0, most - size)));
    size += part.length;
  });
  return () => ({
    cut: size > most,
    text: Buffer.concat(parts).toString("utf-8"),
  });
};

const start = async ({ args, env, files, most, program }: Start) => {
  await Promise.all(
    Object.entries(files).map(async ([name, text]) => {
      const file = path.join(HOME, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, placed(text), { mode: 0o600 });
    })
  );
  const given = Object.fromEntries(
    Object.entries(env).map(([name, text]): [string, string] => [
      name,
      placed(text),
    ])
  );
  const child = spawn(program, args, {
    cwd: HOME,
    env: {
      CI: "1",
      HOME,
      NO_COLOR: "1",
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      TERM: "dumb",
      ...given,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  endTool = () => {
    child.kill("SIGKILL");
  };
  const stdout = keep(child.stdout, most);
  const stderr = keep(child.stderr, most);
  child.once("error", () => {
    ended(127);
  });
  child.once("close", (code) => {
    const out = stdout();
    const err = stderr();
    say({
      done: {
        code: code ?? 137,
        cut: out.cut || err.cut,
        stderr: err.text,
        stdout: out.text,
      },
    });
  });
};

// Only the worker writes here, and its frames are typed on its side (src/frames.ts).
const read: (line: string) => Told = JSON.parse;

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const told = read(line);
  if (told.answer !== undefined) {
    answer(told.answer);
  }
  const wanted = told.start;
  if (wanted !== undefined) {
    server.listen(0, "127.0.0.1", () => {
      const at = server.address();
      here = `127.0.0.1:${at instanceof Object ? at.port : ""}`;
      start(wanted).catch(() => {
        ended(126);
      });
    });
  }
});
// The worker is done with this run, or gone. In a container the tool would end with this program;
// where this runs as a plain process, as in the tests, it would go on for good.
lines.once("close", () => {
  endTool();
  process.exit(0);
});
