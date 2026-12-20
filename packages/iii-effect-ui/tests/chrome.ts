import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

const defaultChrome = () => {
  if (process.platform === "darwin") {
    return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  }
  if (process.platform === "win32") {
    return path.join(
      process.env.ProgramFiles ?? "C:\\Program Files",
      "Google",
      "Chrome",
      "Application",
      "chrome.exe"
    );
  }
  return "/usr/bin/google-chrome";
};

/** Resolve once, before Vitest starts a browser server. An explicit path never falls back. */
export const installedChrome = (
  file = process.env.CHROME_PATH ?? defaultChrome()
) => {
  try {
    accessSync(file, constants.X_OK);
    if (statSync(file).isFile()) {
      return path.resolve(file);
    }
  } catch (error) {
    throw new Error(
      `Chrome is missing or not executable at ${file}. Set CHROME_PATH to the installed Chrome executable.`,
      { cause: error }
    );
  }
  throw new Error(
    `CHROME_PATH must name a Chrome executable, not a directory: ${file}`
  );
};
