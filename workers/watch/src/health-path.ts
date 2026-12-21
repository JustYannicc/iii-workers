import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";

import { WatchUnavailable } from "./failure.ts";

// An atomic heartbeat rename must never replace its own inputs. Resolve
// directory links before comparing paths, even on the first run.
export const healthPath = (
  file: string,
  inputs: readonly (string | undefined)[],
  roster?: string
) => {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (
    !path.isAbsolute(file) ||
    (entry !== undefined && (!entry.isFile() || entry.nlink !== 1))
  ) {
    throw new WatchUnavailable({ message: "Invalid health path" });
  }
  const target =
    entry === undefined
      ? path.join(realpathSync.native(path.dirname(file)), path.basename(file))
      : realpathSync.native(file);
  if (
    (roster !== undefined &&
      path.isAbsolute(roster) &&
      existsSync(path.dirname(roster)) &&
      path.join(
        realpathSync.native(path.dirname(roster)),
        path.basename(roster)
      ) === target) ||
    inputs.some(
      (input) => input === undefined || realpathSync.native(input) === target
    )
  ) {
    throw new WatchUnavailable({
      message: "Health reporting requires a separate file",
    });
  }
  return target;
};
