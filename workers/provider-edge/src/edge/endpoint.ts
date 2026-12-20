// Where Edge's read-aloud service is and how a request to it introduces itself: what the Edge
// browser sends, as edge-tts 7.4.2 sends it. A service, so tests point it at a local stand-in.
import { Context, Layer } from "effect";

/** The public client token Edge's read-aloud feature ships with; not a credential. */
export const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";

const BASE = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR = CHROMIUM_FULL_VERSION.split(".")[0] ?? "143";

export const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;

const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`;

const BASE_HEADERS = {
  "Accept-Encoding": "gzip, deflate, br, zstd",
  "Accept-Language": "en-US,en;q=0.9",
  "User-Agent": USER_AGENT,
};

export const SOCKET_HEADERS = {
  ...BASE_HEADERS,
  "Cache-Control": "no-cache",
  Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
  Pragma: "no-cache",
};

export const VOICE_LIST_HEADERS = {
  ...BASE_HEADERS,
  Accept: "*/*",
  Authority: "speech.platform.bing.com",
  "Sec-CH-UA": `" Not;A Brand";v="99", "Microsoft Edge";v="${CHROMIUM_MAJOR}", "Chromium";v="${CHROMIUM_MAJOR}"`,
  "Sec-CH-UA-Mobile": "?0",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "none",
};

/** The two addresses the worker talks to, without their per-request query. */
export class EdgeEndpoint extends Context.Service<
  EdgeEndpoint,
  { readonly socket: string; readonly voices: string }
>()("provider-edge/EdgeEndpoint") {}

export const microsoft = Layer.succeed(EdgeEndpoint, {
  socket: `wss://${BASE}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`,
  voices: `https://${BASE}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`,
});
