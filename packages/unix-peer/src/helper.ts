import { spawn, spawnSync } from "node:child_process";
import type { Socket } from "node:net";

const python = "/usr/bin/python3";
const timeout = 2000;
const success = Buffer.from("ok\n");

const credentials = `
import os, socket, struct, sys
if sys.platform != "linux" or sys.executable != "/usr/bin/python3":
    sys.exit(1)

def peer(stream):
    # A peer in a sibling PID namespace can have PID zero.
    return struct.unpack("iII", stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1:]
`;

const probe = `${credentials}
left, right = socket.socketpair()
with left, right:
    if peer(left) != (os.geteuid(), os.getegid()):
        sys.exit(1)
print("ok")
`;

const check = `${credentials}
import json, select, stat
client, path, local, other, group = json.load(sys.stdin)
directory = os.path.dirname(path)
if os.geteuid() != local or os.getegid() != group or set(os.getgroups()) - {group}:
    sys.exit(1)

def matches(name, mode):
    meta = os.lstat(name)
    owner = other if client else local
    return (meta.st_uid, meta.st_gid, meta.st_mode) == (owner, group, mode)

with socket.socket(fileno=3) as stream:
    if stream.family != socket.AF_UNIX or stream.type != socket.SOCK_STREAM:
        sys.exit(1)
    if peer(stream) != (other, group):
        sys.exit(1)
    address = stream.getpeername() if client else stream.getsockname()
    if address != path or bool(os.statvfs(directory).f_flag & os.ST_RDONLY) != client:
        sys.exit(1)
    if not matches(directory, stat.S_IFDIR | 0o710) or not matches(path, stat.S_IFSOCK | 0o660):
        sys.exit(1)
    poll = select.poll()
    poll.register(stream, select.POLLRDHUP)
    if poll.poll(0):
        sys.exit(1)
print("ok")
`;

/** Run before binding or registering a managed endpoint. */
export const requirePeerSupport = (): void => {
  if (process.platform === "linux") {
    const result = spawnSync(python, ["-I", "-S", "-c", probe], {
      env: {},
      killSignal: "SIGKILL",
      maxBuffer: 256,
      shell: false,
      stdio: ["ignore", "pipe", "ignore"],
      timeout,
    });
    if (!result.error && result.status === 0 && success.equals(result.stdout)) {
      return;
    }
  }
  throw new Error("Linux Unix socket peer verification unavailable");
};

// Descriptor 3 is the original connected stream. Only configuration goes to stdin.
export const checkStream = async (
  socket: Socket,
  input: string
): Promise<boolean> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const child = spawn(python, ["-I", "-S", "-c", check], {
    env: {},
    shell: false,
    stdio: ["pipe", "pipe", "ignore", socket],
  });
  const chunks: Buffer[] = [];
  let size = 0;
  const refuse = () => {
    resolve(false);
    child.kill("SIGKILL");
  };
  const timer = setTimeout(refuse, timeout);
  child.once("error", () => {
    resolve(false);
  });
  child.once("close", (code) => {
    clearTimeout(timer);
    resolve(code === 0 && success.equals(Buffer.concat(chunks)));
  });
  if (!(child.stdin && child.stdout)) {
    refuse();
    return false;
  }
  child.stdin.once("error", refuse);
  child.stdout.once("error", refuse);
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > success.length) {
      refuse();
      return;
    }
    chunks.push(chunk);
  });
  child.stdin.end(input);
  return await promise;
};
