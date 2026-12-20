// Linux only. Embed in both artifacts. Keep the socket paused and private until verified.
import { spawn } from "node:child_process";
import { createConnection } from "node:net";

const check = `
import os, socket, stat, struct, sys

directory = "/run/managed"
path = directory + "/worker.sock"
uid = os.geteuid()
other = {10002: 10003, 10003: 10002}.get(uid)
if not other or os.getegid() != 10004 or set(os.getgroups()) - {10004}:
    sys.exit(1)

def matches(name, mode):
    meta = os.lstat(name)
    return (meta.st_uid, meta.st_gid, meta.st_mode) == (10002, 10004, mode)

with socket.socket(fileno=3) as stream:
    if stream.family != socket.AF_UNIX or stream.type != socket.SOCK_STREAM:
        sys.exit(1)
    # PIDs in a sibling container can appear as zero. Identity here is the dedicated UID.
    _, user, group = struct.unpack("iII", stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if (user, group) != (other, 10004):
        sys.exit(1)
    client = uid == 10003
    address = stream.getpeername() if client else stream.getsockname()
    if address != path or bool(os.statvfs(directory).f_flag & os.ST_RDONLY) != client:
        sys.exit(1)
    if not matches(directory, stat.S_IFDIR | 0o710) or not matches(path, stat.S_IFSOCK | 0o660):
        sys.exit(1)
`;

/** Check this connected stream in place. Never reopen the pathname after verification. */
export async function verifyPeer(socket) {
  const usable = () =>
    !socket.destroyed &&
    !socket.connecting &&
    socket.isPaused() &&
    socket.readable &&
    socket.writable &&
    socket.bytesWritten === 0;
  if (process.platform === "linux" && usable()) {
    const verified = await new Promise((resolve) => {
      try {
        const child = spawn("/usr/bin/python3", ["-I", "-S", "-c", check], {
          env: {},
          stdio: ["ignore", "ignore", "ignore", socket],
          timeout: 2000,
          killSignal: "SIGKILL",
        });
        child.once("error", () => resolve(false));
        child.once("close", (code) => resolve(code === 0));
      } catch {
        resolve(false);
      }
    });
    if (verified && usable()) return true;
  }
  socket.destroy();
  return false;
}

/** Gateway calls this once per request, before attaching HTTP or sending any bytes. */
export function connectManaged() {
  return new Promise((resolve, reject) => {
    const socket = createConnection("/run/managed/worker.sock").pause();
    const refuse = () => {
      socket.destroy();
      reject(new Error("Managed service unavailable"));
    };
    socket.once("error", refuse);
    socket.once("close", refuse);
    socket.setTimeout(2000, refuse);
    socket.once("connect", async () => {
      socket.setTimeout(0);
      socket.off("timeout", refuse);
      if (!(await verifyPeer(socket))) {
        refuse();
        return;
      }
      socket.off("close", refuse);
      socket.off("error", refuse);
      resolve(socket);
    });
  });
}
