// A picture goes to the address the home layer gives, a signed address of iii's storage, with an
// HTTP PUT: it never crosses the engine. Home Assistant's token never goes there, no redirect is
// followed, and the address is never told back: it signs a write.
import { Effect } from "effect";
import { Unavailable } from "smart-home/errors";

const UPLOAD_SECONDS = 30;

const isWebAddress = (text: string) => {
  try {
    const { protocol } = new URL(text);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

/** The address for a picture's type, with the Content-Type it was signed for; null for a type
 * storage does not take here. Home Assistant answers `image/jpg` for many cameras: it is JPEG. */
export const addressFor = (
  upload: {
    readonly gif: string;
    readonly jpeg: string;
    readonly png: string;
    readonly webp: string;
  },
  mimeType: string
) => {
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const byType = new Map([
    ["image/jpeg", { contentType: "image/jpeg", url: upload.jpeg }],
    ["image/jpg", { contentType: "image/jpeg", url: upload.jpeg }],
    ["image/png", { contentType: "image/png", url: upload.png }],
    ["image/webp", { contentType: "image/webp", url: upload.webp }],
    ["image/gif", { contentType: "image/gif", url: upload.gif }],
  ]);
  return byType.get(type) ?? null;
};

/** Put `bytes` at `url`; its size goes back. */
export const putPicture = (url: string, bytes: Uint8Array, mimeType: string) =>
  isWebAddress(url)
    ? Effect.tryPromise({
        catch: () =>
          new Unavailable({
            reason: "the picture could not be put into storage",
          }),
        try: async (interrupted) => {
          const response = await fetch(url, {
            body: bytes,
            headers: { "content-type": mimeType },
            method: "PUT",
            redirect: "error",
            signal: AbortSignal.any([
              interrupted,
              AbortSignal.timeout(UPLOAD_SECONDS * 1000),
            ]),
          });
          await response.body?.cancel();
          if (!response.ok) {
            throw new Error(`storage answered ${response.status}`);
          }
          return bytes.length;
        },
      })
    : Effect.fail(
        new Unavailable({
          reason: "the address to put the picture at is not http or https",
        })
      );
