import { spawnSync } from "node:child_process";
import type { SpawnSyncOptions } from "node:child_process";

import { NoticeError } from "./access.ts";

// Use a fixed program and pass the public authorization URL on stdin.
// Never give an authorization address to a shell, argv or the environment.
const macOS =
  'ObjC.import("AppKit"); const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile; const string=$.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding); if (!$.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(string))) throw Error()';
const linux =
  "import sys\nfrom gi.repository import Gio\nGio.AppInfo.launch_default_for_uri(sys.stdin.read(), None)";

export const browserLaunch = (platform: NodeJS.Platform, url: string) => {
  const options: SpawnSyncOptions = {
    input: url,
    timeout: 10_000,
    stdio: ["pipe", "ignore", "ignore"],
  };
  if (platform === "darwin") {
    return {
      file: "/usr/bin/osascript",
      args: ["-l", "JavaScript", "-e", macOS],
      options,
    };
  }
  if (platform === "linux") {
    return { file: "/usr/bin/python3", args: ["-I", "-c", linux], options };
  }
  throw new NoticeError("Browser sign-in requires macOS or Linux.");
};

export const openBrowser = (url: string) => {
  const { file, args, options } = browserLaunch(process.platform, url);
  if (spawnSync(file, args, options).status !== 0) {
    throw new NoticeError(
      "Cannot launch a browser. Use macOS or Linux with Python 3 and PyGObject."
    );
  }
};
