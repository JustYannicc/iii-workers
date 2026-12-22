import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, it } from "vitest";

import { NoticeError } from "../src/access.ts";
import { run } from "../src/cli.ts";
import { prepareRebaseline, runRebaselineChild } from "../src/rebaseline.ts";
import { adminFixture } from "./admin-fixture.ts";

const digest = "a".repeat(64);
const pin = (name: string) => `registry.example/pool/${name}@sha256:${digest}`;
const childScript = `
  import { readFileSync } from "node:fs";
  const data = readFileSync(0, "utf8");
  // macOS can add its own text encoding even with an explicit environment.
  const keys = Object.keys(process.env).filter(key => key !== "__CF_USER_TEXT_ENCODING");
  if (!/^[A-Za-z0-9_-]{43}$/.test(data) ||
      [...process.argv, ...Object.values(process.env)].some(value => value.includes(data)) ||
      keys.sort().join(",") !== "ACCESS_CONFIG_FILE,POOL_NAME" ||
      process.argv.slice(2).join(" ") !== "rebaseline-enrollment") {
    process.exitCode = 2;
  } else {
    process.stdout.write("rebaseline-enrollment complete\\n");
  }
`;

const release = () => {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "pools-release-"))
  );
  chmodSync(root, 0o700);
  const commands = path.join(root, "commands");
  mkdirSync(commands, { mode: 0o700 });
  writeFileSync(
    path.join(root, "release.json"),
    JSON.stringify({
      runtime: pin("runtime"),
      backend: "onepassword",
      stage: digest,
      images: Object.fromEntries(
        [
          "engine",
          "proxy",
          "pools",
          "access",
          "ledger",
          "watch",
          "gateway",
        ].map((name) => [name, pin(name)])
      ),
    }),
    { mode: 0o600 }
  );
  const entry = path.join(commands, "database.mjs");
  writeFileSync(entry, "process.stdout.write('ready\\n');", { mode: 0o600 });
  return root;
};

const accessConfig = (root: string) => {
  const file = path.join(root, "access.json");
  writeFileSync(
    file,
    JSON.stringify({ databaseUrl: "postgresql://access@127.0.0.1/pool" }),
    { mode: 0o600 }
  );
  return file;
};

const installChild = (root: string, source: string) => {
  writeFileSync(path.join(root, "commands", "database.mjs"), source, {
    mode: 0o600,
  });
};

const clean = (root: string) => {
  rmSync(root, { recursive: true, force: true });
};

it("runs only the fixed setup command and pipes the administrator session", () => {
  const root = release();
  const config = accessConfig(root);
  const command = prepareRebaseline(root, config, "proof-pool");
  const session = randomBytes(32).toString("base64url");
  installChild(root, childScript);
  try {
    expect(runRebaselineChild(command, process.execPath, session)).toBe(
      "complete"
    );
    expect(readdirSync(root).toSorted()).toEqual([
      "access.json",
      "commands",
      "release.json",
    ]);
    expect(readFileSync(config, "utf-8")).not.toContain(session);
  } finally {
    clean(root);
  }
});

it("reports the exact named already-verified refusal", () => {
  const root = release();
  const command = prepareRebaseline(root, accessConfig(root), "proof-pool");
  installChild(
    root,
    'process.stderr.write("Enrollment is already verified.\\n"); process.exitCode = 1;'
  );
  try {
    expect(
      runRebaselineChild(
        command,
        process.execPath,
        randomBytes(32).toString("base64url")
      )
    ).toBe("already-verified");
  } finally {
    clean(root);
  }
});

it("reports a killed child as unknown and leaves no readable session file", () => {
  const root = release();
  const config = accessConfig(root);
  const command = prepareRebaseline(root, config, "proof-pool");
  const session = randomBytes(32).toString("base64url");
  installChild(
    root,
    `
    import { readFileSync, writeFileSync } from "node:fs";
    if (readFileSync(0).length === 43) {
      writeFileSync("received", "yes");
      process.kill(process.pid, "SIGKILL");
    }
  `
  );
  try {
    expect(() =>
      runRebaselineChild(command, process.execPath, session)
    ).toThrow("outcome is unknown");
    expect(readFileSync(path.join(root, "received"), "utf-8")).toBe("yes");
    expect(readdirSync(root).toSorted()).toEqual([
      "access.json",
      "commands",
      "received",
      "release.json",
    ]);
    expect(readdirSync(path.join(root, "commands"))).toEqual(["database.mjs"]);
    for (const item of [
      "access.json",
      "release.json",
      "commands/database.mjs",
    ]) {
      expect(readFileSync(path.join(root, item), "utf-8")).not.toContain(
        session
      );
    }
  } finally {
    clean(root);
  }
});

it("hides unexpected child results", () => {
  const root = release();
  const command = prepareRebaseline(root, accessConfig(root), "proof-pool");
  installChild(
    root,
    'process.stderr.write("database detail with secret"); process.exitCode = 1;'
  );
  try {
    expect(() =>
      runRebaselineChild(
        command,
        process.execPath,
        randomBytes(32).toString("base64url")
      )
    ).toThrow("outcome is unknown");
  } finally {
    clean(root);
  }
});

it("uses the existing administrator sign-in, then logs out after setup", async () => {
  const f = adminFixture();
  const root = release();
  const config = accessConfig(root);
  installChild(root, childScript);
  const terminal = {
    ...f.browser(),
    env: { ACCESS_CONFIG_FILE: config, POOL_NAME: "proof-pool" },
    node: process.execPath,
  };
  try {
    await run(terminal, [
      "admin",
      "rebaseline-enrollment",
      root,
      "--url",
      "https://example.com",
    ]);
    expect(f.notes).toContain(
      "Enrollment rebaseline complete. Earlier usage days have no data."
    );
    expect(
      f.adminRequests.map((request) => new URL(request.url).pathname)
    ).toEqual([
      "/access/v1/admin/start",
      "/access/v1/admin/complete",
      "/access/v1/logout",
    ]);
    expect(f.sessions).toHaveLength(1);
  } finally {
    clean(root);
  }
});

it.each([
  [
    "Enrollment is already verified.",
    "Enrollment is already verified. No changes were made.",
    false,
  ],
  [
    "Enrollment rebaseline refused.",
    "Enrollment rebaseline refused. This attempt did not change the baseline. A refusal may be recorded.",
    false,
  ],
  [
    "Enrollment rebaseline refused.",
    "Enrollment rebaseline refused. This attempt did not change the baseline. A refusal may be recorded.",
    true,
  ],
] as const)(
  "reports %s and attempts logout (case %#)",
  async (line, message, logoutFails) => {
    const f = adminFixture();
    if (logoutFails) {
      f.errors.push(new Response(null, { status: 503 }));
    }
    const root = release();
    const config = accessConfig(root);
    installChild(
      root,
      `process.stderr.write(${JSON.stringify(`${line}\n`)}); process.exitCode = 1;`
    );
    const terminal = {
      ...f.browser(),
      env: { ACCESS_CONFIG_FILE: config, POOL_NAME: "proof-pool" },
      node: process.execPath,
    };
    try {
      await expect(
        run(terminal, [
          "admin",
          "rebaseline-enrollment",
          root,
          "--url",
          "https://example.com",
        ])
      ).rejects.toThrow(new NoticeError(message));
      expect(f.notes.join(" ")).not.toContain("Enrollment rebaseline complete");
      expect(f.notes.join(" ").includes("logout unconfirmed")).toBe(
        logoutFails
      );
      expect(
        f.adminRequests.map((request) => new URL(request.url).pathname)
      ).toEqual([
        "/access/v1/admin/start",
        "/access/v1/admin/complete",
        "/access/v1/logout",
      ]);
    } finally {
      clean(root);
    }
  }
);

it("rejects a linked release before administrator sign-in", async () => {
  const f = adminFixture();
  const root = release();
  const link = `${root}-link`;
  symlinkSync(root, link);
  try {
    await expect(
      run(f.browser(), [
        "admin",
        "rebaseline-enrollment",
        link,
        "--url",
        "https://example.com",
      ])
    ).rejects.toThrow(NoticeError);
    expect(f.adminRequests).toEqual([]);
  } finally {
    clean(root);
    clean(link);
  }
});
