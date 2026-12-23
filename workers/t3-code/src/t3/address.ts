// Where T3 is. The machine says so (`T3_CODE_URL`), never a setting: whoever may change settings
// would otherwise choose where the token goes.
import { PROTOCOL } from "./wire.ts";

const PATH = `/ws?orchestrationProtocol=${PROTOCOL}`;
const UNIX = "unix:";
const FILE = /^\/[\w./-]+$/u;

/**
 * The address of T3's socket for `T3_CODE_URL`: an http or https address, or `unix:` and the path of
 * a Unix socket. Undefined when it is unset or none of these.
 */
export const socketAddress = (given: string | undefined) => {
  const text = given?.trim() ?? "";
  if (text.startsWith(UNIX)) {
    const file = text.slice(UNIX.length);
    // ws's own form for a Unix socket: ws+unix:<file>:<path>. It reads it as a URL, so a file with
    // any other character would become another one.
    return FILE.test(file) ? `ws+unix:${file}:${PATH}` : undefined;
  }
  if (!URL.canParse(text)) {
    return;
  }
  const url = new URL(text);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return;
  }
  return `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}${PATH}`;
};
