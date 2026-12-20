// What belongs to the machine the worker runs on, from its environment: the Python that runs
// sherpa-onnx and the folder models are kept in. Neither is a setting, so no caller of
// configuration::set can make the worker run another program or write to another folder.
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";

/** python/run.py beside the worker's code (src/ while developing, dist/ in the bundle). */
export const RUN = fileURLToPath(new URL("../python/run.py", import.meta.url));

/** python/.venv, made by `pnpm --filter provider-sherpa python` with every hash required. */
const DEFAULT_PYTHON = fileURLToPath(
  new URL("../python/.venv/bin/python", import.meta.url)
);

const Words = Schema.Array(Schema.String).check(Schema.isMinLength(1));

/** SHERPA_PYTHON as words: python/.venv when unset, a JSON list, or one path. */
const pythonOf = (python: string): readonly string[] => {
  if (python === "") {
    return [DEFAULT_PYTHON];
  }
  if (python.trimStart().startsWith("[")) {
    return Schema.decodeUnknownSync(Schema.fromJsonString(Words))(python);
  }
  return [python];
};

export interface Machine {
  /** The command that starts a Python with sherpa-onnx 1.13.8 (python/requirements.txt). */
  readonly python: readonly string[];
  /** Where models are kept, one folder each, named by model id. */
  readonly models: string;
}

/**
 * SHERPA_PYTHON (a path, or a JSON list of words; python/.venv by default) and
 * SHERPA_MODELS_DIR (`$XDG_DATA_HOME/provider-sherpa/models`, else `~/.local/share/…`).
 */
export const machineOf = (env: NodeJS.ProcessEnv = process.env): Machine => {
  const data =
    env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== ""
      ? env.XDG_DATA_HOME
      : path.join(homedir(), ".local", "share");
  return {
    models:
      env.SHERPA_MODELS_DIR !== undefined && env.SHERPA_MODELS_DIR !== ""
        ? path.resolve(env.SHERPA_MODELS_DIR)
        : path.join(data, "provider-sherpa", "models"),
    python: pythonOf(env.SHERPA_PYTHON ?? ""),
  };
};
