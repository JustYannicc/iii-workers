// Stand-ins for signing in to GitHub with gh: a program that behaves as gh 2.94.0 did when it was run
// without a terminal (its words are gh's own), and GitHub's API as far as connect asks it.
import { once } from "node:events";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";

export const CODE = "AB12-CD34";

interface Person {
  readonly id: number;
  readonly login: string;
}
const ADA: Person = { id: 7, login: "ada" };

/** What the person does at GitHub, as the program reads it. */
type Answer =
  | { readonly token: string }
  /** One for each program that waits, in the order they started. */
  | { readonly before: number; readonly tokens: readonly string[] }
  /** gh ends without a token, with these words. */
  | { readonly words: string };

const Started = Schema.fromJsonString(
  Schema.Struct({
    args: Schema.Array(Schema.String),
    env: Schema.Record(Schema.String, Schema.String),
    home: Schema.String,
    settings: Schema.String,
  })
);
/** Where a server listens, once it does. */
const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));
const Revoked = Schema.fromJsonString(
  Schema.Struct({ credentials: Schema.Array(Schema.String) })
);

const program = (folder: string) => `#!${process.execPath}
const { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } = require("node:fs");
const { join } = require("node:path");
const folder = ${JSON.stringify(folder)};
const home = process.env.GH_CONFIG_DIR;
const args = process.argv.slice(2);
const kept = join(home, "hosts.yml");
if (args[1] === "token") {
  // As newer versions of gh say of a token that ends.
  console.error("! This token will expire on 2026-12-24T10:00:00Z.");
  console.log(readFileSync(kept, "utf-8"));
  process.exit(0);
}
appendFileSync(join(folder, "started"), JSON.stringify({
  args, home, env: process.env, settings: readFileSync(join(home, "config.yml"), "utf-8"),
}) + "\\n");
if (existsSync(join(folder, "silent"))) {
  console.error("failed to authenticate via web browser: no network");
  process.exit(1);
}
// Counted before the code is shown: the next one starts only then, so no two have one number.
const after = readdirSync(folder).filter((name) => name.startsWith("waits-")).length;
writeFileSync(join(folder, "waits-" + after), "");
console.error("\\n! First copy your one-time code: ${CODE}");
console.error("Open this URL to continue in your web browser: https://github.com/login/device");
const wait = setInterval(() => {
  const at = join(folder, "answer");
  if (!existsSync(at)) return;
  clearInterval(wait);
  const answer = JSON.parse(readFileSync(at, "utf-8"));
  if (answer.words) {
    console.error("failed to authenticate via web browser: " + answer.words);
    process.exit(1);
  }
  const token = answer.token ?? answer.tokens[after - answer.before];
  writeFileSync(kept, token, { mode: 0o600 });
  console.error("✓ Authentication complete.");
}, 10);
`;

/** A made-up registration token of a repository. */
export const registrationOf = (repository: string) => ({
  expires_at: "2026-12-24T10:00:00.000+01:00",
  token: `REGISTERS${repository.replaceAll(/[^A-Za-z]/gu, "").toUpperCase()}`,
});

/** What GitHub answers about a repository, and for a registration token. */
const repositoryAnswer = (
  repositories: ReadonlyMap<
    number,
    { readonly full_name: string; readonly private: boolean }
  >,
  call: string
) => {
  const found = [...repositories].find(
    ([, { full_name }]) => call === `GET /repos/${full_name}`
  );
  if (found !== undefined) {
    const [id, repository] = found;
    return { body: JSON.stringify({ id, ...repository }), status: 200 };
  }
  const named = [...repositories.values()].find(
    ({ full_name }) =>
      call === `POST /repos/${full_name}/actions/runners/registration-token`
  );
  return named === undefined
    ? { body: "{}", status: 404 }
    : { body: JSON.stringify(registrationOf(named.full_name)), status: 201 };
};

export const startGitHub = async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "connect-gh-test-"));
  const gh = path.join(folder, "gh");
  await writeFile(gh, program(folder));
  await chmod(gh, 0o755);
  /** Whose each token is, until GitHub ended it. */
  const people = new Map<string, Person>();
  const revoked: { readonly token: string; readonly signedIn: boolean }[] = [];
  const state = { down: false, silent: false };
  /** The repositories it has, by number. */
  const repositories = new Map<
    number,
    { readonly full_name: string; readonly private: boolean }
  >();
  /** What was asked of them, with what is answered where that is not what GitHub would. */
  const calls: string[] = [];
  const instead = new Map<string, { status: number; body: string }>();
  const server = createServer((request, response) => {
    const answering = async () => {
      let text = "";
      for await (const chunk of request.setEncoding("utf-8")) {
        text += String(chunk);
      }
      if (state.silent) {
        return;
      }
      if (state.down) {
        response.writeHead(503).end();
        return;
      }
      if (request.url === "/credentials/revoke") {
        for (const token of Schema.decodeSync(Revoked)(text).credentials) {
          revoked.push({
            signedIn: request.headers.authorization !== undefined,
            token,
          });
          people.delete(token);
        }
        response.writeHead(202).end();
        return;
      }
      const token = (request.headers.authorization ?? "").slice(7);
      const person = people.get(token);
      const call = `${request.method ?? ""} ${request.url ?? ""}`;
      if ((request.url ?? "").startsWith("/repos/")) {
        calls.push(call);
        const { body, status } =
          instead.get(call) ??
          (person === undefined
            ? { body: "{}", status: 401 }
            : repositoryAnswer(repositories, call));
        response.writeHead(status, {
          "content-type": "application/json",
          location: "/user",
        });
        response.end(body);
        return;
      }
      response.writeHead(person === undefined ? 401 : 200, {
        "content-type": "application/json",
      });
      response.end(JSON.stringify(person ?? { message: "Bad credentials" }));
    };
    answering().catch(() => {
      response.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = portOf(server.address());
  const answer = async (given: Answer) => {
    // There whole or not at all: the program looks for it every few milliseconds.
    const next = path.join(folder, "answer.next");
    await writeFile(next, JSON.stringify(given));
    await rename(next, path.join(folder, "answer"));
  };
  return {
    calls,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await rm(folder, { force: true, recursive: true });
    },
    /** The person enters the code at GitHub, signed in there as `login`. */
    enter: async (token: string, person: Person = ADA) => {
      people.set(token, person);
      await answer({ token });
    },
    /** The person enters several codes that wait at once: a token for each. */
    enterEach: async (tokens: readonly string[], person: Person = ADA) => {
      for (const token of tokens) {
        people.set(token, person);
      }
      const names = await readdir(folder);
      const waits = names.filter((name) => name.startsWith("waits-"));
      await answer({ before: waits.length - tokens.length, tokens });
    },
    gh,
    instead,
    /** The next sign-in waits for an answer of its own. */
    next: async () => {
      await rm(path.join(folder, "answer"), { force: true });
    },
    people,
    /** gh ends without a token: the person declined, or whatever else `words` say. */
    refuse: async (words = "access_denied") => {
      await answer({ words });
    },
    repositories,
    revoked,
    silent: async () => {
      await writeFile(path.join(folder, "silent"), "");
    },
    started: async () => {
      const lines = await readFile(path.join(folder, "started"), "utf-8");
      return lines
        .trim()
        .split("\n")
        .map((line) => Schema.decodeSync(Started)(line));
    },
    state,
    url: `http://127.0.0.1:${port}`,
  };
};
