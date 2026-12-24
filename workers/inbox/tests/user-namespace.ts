import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";

const Seen = Schema.fromJsonString(
  Schema.Array(Schema.Union([Schema.Finite, Schema.String]))
);

const at = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** How the page opens at each socket in a user namespace that knows this user alone, as this number. */
export const inUserNamespace = (as: number, sockets: readonly string[]) =>
  Schema.decodeUnknownSync(Seen)(
    execFileSync(
      "python3",
      [
        "-I",
        at("user-namespace.py"),
        String(as),
        process.execPath,
        at("opens-here.ts"),
        ...sockets,
      ],
      { encoding: "utf-8" }
    )
  );
