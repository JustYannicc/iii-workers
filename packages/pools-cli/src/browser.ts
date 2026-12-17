import { spawnSync } from "node:child_process";

import { NoticeError } from "./access.ts";

// Use a fixed program and pass the public authorization URL on stdin.
// Never give an authorization address to a shell, argv or the environment.
const macOS =
  'ObjC.import("AppKit"); const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile; const string=$.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding); if (!$.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(string))) throw Error()';
const linux =
  "import sys\nfrom gi.repository import Gio\nGio.AppInfo.launch_default_for_uri(sys.stdin.read(), None)";

export const openBrowser = (url: string) => {
  const options = {
    input: url,
    timeout: 10_000,
    stdio: ["pipe", "ignore", "ignore"] as const,
  };
  const launch = () => {
    if (process.platform === "darwin") {
      return spawnSync(
        "/usr/bin/osascript",
        ["-l", "JavaScript", "-e", macOS],
        { ...options, stdio: [...options.stdio] }
      );
    }
    if (process.platform === "linux") {
      return spawnSync("/usr/bin/python3", ["-I", "-c", linux], {
        ...options,
        stdio: [...options.stdio],
      });
    }
    throw new NoticeError("Browser sign-in requires macOS or Linux.");
  };

  if (launch()?.status !== 0) {
    throw new NoticeError(
      "Cannot launch a browser. Use macOS or Linux with Python 3 and PyGObject."
    );
  }
};
