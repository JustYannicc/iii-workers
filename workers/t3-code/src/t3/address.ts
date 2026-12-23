// Where T3 is. The machine says so (`T3_CODE_URL`), never a setting: whoever may change settings
// would otherwise choose where the token goes.
import { PROTOCOL } from "./wire.ts";

const PATH = `/ws?orchestrationProtocol=${PROTOCOL}`;
const UNIX = "unix:";

/**
 * The address of T3's socket for `T3_CODE_URL`: an http or https address, or `unix:` and the path of
 * a Unix socket. Undefined when it is unset or none of these.
 */
export const socketAddress = (given: string | undefined) => {
  const text = given?.trim() ?? "";
  if (text.startsWith(`${UNIX}/`)) {
    // ws's own form for a Unix socket: ws+unix:<file>:<path>.
    return `ws+unix:${text.slice(UNIX.length)}:${PATH}`;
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
