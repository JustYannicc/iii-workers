import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  PINNED_III,
  readReleases,
  resolveIii,
} from "../../../../../scripts/engine-binary.ts";
import { freePort } from "../../../../../scripts/engine-process.ts";
import {
  readMarker,
  refusal,
  repoRoot,
} from "../../../../../scripts/scratch-engine.ts";
import { BACKEND } from "./pools.ts";

// Like the egress acceptance, use the repository engine command with a private
// marker, compose project, settings and .env. Never adopt an existing engine.
export const startEngine = async (
  scope: AsyncDisposableStack,
  root: string,
  runDir: string,
  personal: boolean
) => {
  const { bin } = await resolveIii(PINNED_III, readReleases(), {
    arch: process.arch,
    platform: process.platform,
    home: homedir(),
    env: {},
  });
  mkdirSync(root, { mode: 0o700 });
  for (const file of ["package.json", "scripts"]) {
    cpSync(path.join(repoRoot, file), path.join(root, file), {
      recursive: true,
    });
  }
  symlinkSync(
    path.join(repoRoot, "node_modules"),
    path.join(root, "node_modules"),
    "dir"
  );
  const ports = personal ? await personalSettings(root) : undefined;
  const keyFile = path.join(root, "master.key");
  writeFileSync(keyFile, randomBytes(32).toString("base64"), { mode: 0o600 });
  const command = (...args: string[]) => {
    const fd = openSync(path.join(runDir, "engine.log"), "a", 0o600);
    try {
      execFileSync(process.execPath, ["scripts/engine.ts", ...args], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          III_BIN: bin,
          III_TELEMETRY_ENABLED: "false",
        },
        stdio: ["ignore", fd, fd],
        timeout: 300_000,
      });
    } finally {
      closeSync(fd);
    }
  };
  scope.defer(() => {
    command("stop");
  });
  command(
    "start",
    "--with",
    JSON.stringify({
      worker: "package://secrets",
      version: "0.2.6",
      config_override: {
        backend: { provider: "worker", worker: BACKEND },
        key_file: keyFile,
      },
    })
  );
  const marker = readMarker(root);
  if (
    !marker ||
    marker.iii !== PINNED_III ||
    refusal(marker.url, root, {}) !== undefined
  ) {
    throw new Error("Invalid scratch engine");
  }
  return {
    root,
    ports,
    iii: marker.iii,
    url: marker.url,
    binarySha256: createHash("sha256").update(readFileSync(bin)).digest("hex"),
  };
};

// The engine loads these entries before worker registration. configuration::set
// requires the Gateway to be registered and is too late to set its first port.
const personalSettings = async (root: string) => {
  const proxyPort = await freePort([]);
  const door = await freePort([proxyPort]);
  const config = path.join(root, ".iii", "engine", "config");
  mkdirSync(config, { recursive: true });
  writeFileSync(
    path.join(config, "gateway.yaml"),
    JSON.stringify({
      id: "gateway",
      name: "Gateway",
      description: "Synthetic personal proxy",
      value: {
        listen: `127.0.0.1:${door}`,
        capacitySampleMinutes: 0,
        instances: [
          {
            name: "proof",
            url: `http://127.0.0.1:${proxyPort}`,
            managementKey: "secret://UNUSED",
          },
        ],
      },
    })
  );
  return { door, proxyPort };
};
