// 1Password's own prompt names the program that asks, not the website. This says the website, in a
// small window beside it, for as long as 1Password is asked.
import { spawn } from "node:child_process";

export interface Notice {
  readonly close: () => void;
}

export type ShowNotice = (site: string, onStop: () => void) => Notice;

// The site is an argument, never part of the script.
const SCRIPT = `on run argv
  display dialog "iii is signing you in to " & item 1 of argv & "." & return & return & "Unlock 1Password to see your logins for it. If you did not just ask for this, press Stop." with title "iii" buttons {"Stop"} giving up after 75
end run`;

/** `--`: a host may start with a dash, and is no option. */
export const noticeArguments = (site: string) => ["-e", SCRIPT, "--", site];

export const showNotice: ShowNotice = (site, onStop) => {
  if (process.platform !== "darwin") {
    return {
      close: () => {
        // Nothing was shown.
      },
    };
  }
  const shown = spawn("/usr/bin/osascript", noticeArguments(site), {
    stdio: ["ignore", "pipe", "ignore"],
  });
  let said = "";
  shown.stdout.on("data", (chunk: Buffer) => {
    said += chunk.toString("utf-8");
  });
  // Without the window the sign-in goes on: 1Password still asks.
  shown.on("error", () => {
    said = "";
  });
  shown.on("close", () => {
    if (said.includes("button returned:Stop")) {
      onStop();
    }
  });
  return {
    close: () => {
      shown.kill();
    },
  };
};
