// A fake of the Google Photos Picker API for the stand-in (packages/google-suite/live/stand-in.ts):
// in memory, per account, in the shapes Google documents. A new session is waiting for the
// person; the second time it is read, the person has picked two items. Made-up data only.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";

interface Session {
  id: string;
  reads: number;
}

const sessions = new Map<string, Map<string, Session>>();
let next = 1;

const of = (account: string) => {
  const kept = sessions.get(account) ?? new Map<string, Session>();
  sessions.set(account, kept);
  return kept;
};

const ok = (body: unknown) => ({ body, status: 200 });
const missing = {
  body: {
    error: {
      code: 404,
      message: "Requested entity was not found.",
      status: "NOT_FOUND",
    },
  },
  status: 404,
};

const shown = (session: Session) => {
  const picked = session.reads >= 2;
  return {
    expireTime: "2026-12-08T23:59:00Z",
    id: session.id,
    mediaItemsSet: picked,
    pickerUri: `https://photos.google.com/picker/${session.id}`,
    ...(picked
      ? {}
      : { pollingConfig: { pollInterval: "5s", timeoutIn: "1800s" } }),
  };
};

const items = (account: string) => [
  {
    createTime: "2026-07-14T18:02:11Z",
    id: `${account}-photo-1`,
    mediaFile: {
      baseUrl: `https://lh3.googleusercontent.com/${account}-photo-1`,
      filename: "IMG_0001.jpg",
      mediaFileMetadata: { height: 3024, width: 4032 },
      mimeType: "image/jpeg",
    },
    type: "PHOTO",
  },
  {
    createTime: "2026-08-02T09:15:00Z",
    id: `${account}-video-2`,
    mediaFile: {
      baseUrl: `https://lh3.googleusercontent.com/${account}-video-2`,
      filename: "VID_0002.mp4",
      mediaFileMetadata: {
        height: 1080,
        videoMetadata: { fps: 30, processingStatus: "READY" },
        width: 1920,
      },
      mimeType: "video/mp4",
    },
    type: "VIDEO",
  },
];

const fake: Fake = {
  answer: ({ account, method, path, query }) => {
    const kept = of(account);
    if (method === "POST" && path === "/v1/sessions") {
      const session = { id: `session-${next}`, reads: 0 };
      next += 1;
      kept.set(session.id, session);
      return ok(shown(session));
    }
    if (method === "GET" && path === "/v1/mediaItems") {
      const session = kept.get(query?.sessionId ?? "");
      if (session === undefined) {
        return missing;
      }
      return session.reads >= 2
        ? ok({ mediaItems: items(account) })
        : {
            body: {
              error: {
                code: 400,
                message: "The user has not picked media items yet.",
                status: "FAILED_PRECONDITION",
              },
            },
            status: 400,
          };
    }
    const id = /^\/v1\/sessions\/(?<id>[^/]+)$/u.exec(path)?.groups?.id;
    const session = kept.get(id ?? "");
    if (session === undefined) {
      return id === undefined ? undefined : missing;
    }
    if (method === "DELETE") {
      kept.delete(session.id);
      return ok({});
    }
    session.reads += 1;
    return ok(shown(session));
  },
  service: "google-photos",
};

export default fake;
