// A stand-in for Spotify on loopback, written from Spotify's published OAuth metadata and Web API
// description: discovery, an authorization code sign-in with PKCE and the client secret in the
// body, renewal that keeps the refresh token, and the Web API paths the worker calls, with real
// list semantics so a reorder visibly reorders. One person, one speaker, a four-track catalog.
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

export const CLIENT_ID = "proof-client";

const OWNER = { display_name: null, id: "proof-person", type: "user" };
const ARTIST = {
  id: "a1",
  name: "Proof Artist",
  type: "artist",
  uri: "spotify:artist:a1",
};
const ALBUM = {
  artists: [ARTIST],
  id: "al1",
  images: [],
  name: "Proof Album",
  release_date: "2026-01-01",
  type: "album",
  uri: "spotify:album:al1",
};
const CATALOG = ["t1", "t2", "t3", "t4"].map((id) => `spotify:track:${id}`);

const secret = () => randomBytes(18).toString("base64url");
const idOf = (uri: string) => uri.split(":")[2] ?? "";
const trackOf = (uri: string) => ({
  album: ALBUM,
  artists: [ARTIST],
  duration_ms: 180_000,
  explicit: false,
  id: idOf(uri),
  name: `Proof Track ${idOf(uri)}`,
  popularity: 1,
  type: "track",
  uri,
});

const send = (
  response: ServerResponse,
  status: number,
  body?: unknown,
  headers: Readonly<Record<string, string>> = {}
) => {
  response.writeHead(status, {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...headers,
  });
  response.end(body === undefined ? undefined : JSON.stringify(body));
};
const fail = (response: ServerResponse, status: number, message: string) => {
  send(response, status, { error: { message, status } });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const parseBody = (raw: string): Record<string, unknown> => {
  if (raw === "") {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : {};
};
const stringsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
const numberOf = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

const pageOf = <T>(all: readonly T[], url: URL, most: number) => {
  const limit = Number(url.searchParams.get("limit") ?? most);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const items = all.slice(offset, offset + limit);
  const end = offset + items.length;
  return {
    href: url.href,
    items,
    limit,
    next:
      end < all.length
        ? `${url.origin}${url.pathname}?offset=${end}&limit=${limit}`
        : null,
    offset,
    previous: null,
    total: all.length,
  };
};

interface PlaylistRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly public: boolean;
  readonly collaborative: boolean;
  snapshot: number;
  uris: string[];
}

/** One request as a route sees it. */
interface Asked {
  readonly url: URL;
  readonly body: Record<string, unknown>;
  readonly response: ServerResponse;
  /** The playlist named in the path, when the path names one that exists. */
  readonly playlist: PlaylistRecord | undefined;
}

// A change to a playlist's items answers with its new version.
const changed = (asked: Asked, status: number) => {
  if (asked.playlist !== undefined) {
    asked.playlist.snapshot += 1;
    send(asked.response, status, {
      snapshot_id: `snap${asked.playlist.snapshot}`,
    });
  }
};

export interface FakeSpotify {
  readonly base: string;
  readonly clientSecret: string;
  /** Requests that reached the Web API with a valid token, as `METHOD /path`. */
  readonly calls: readonly string[];
  /** Every token it handed out, to look for in logs. */
  readonly tokens: () => string[];
  readonly close: () => Promise<void>;
}

export const startFakeSpotify = async (): Promise<FakeSpotify> => {
  const clientSecret = secret();
  const codes = new Map<
    string,
    { challenge: string; redirect: string; scope: string }
  >();
  const access = new Set<string>();
  const refresh = new Map<string, string>();
  const calls: string[] = [];
  const playlists = new Map<string, PlaylistRecord>();
  const library = new Set<string>();
  const device = {
    id: "proofdevice1",
    is_active: false,
    is_private_session: false,
    is_restricted: false,
    name: "Proof Speaker",
    supports_volume: true,
    type: "Speaker",
    volume_percent: 30,
  };
  const player = {
    context: null as null | { type: string; uri: string },
    is_playing: false,
    item: null as null | string,
    queue: [] as string[],
    repeat: "off",
    shuffle: false,
    started: false,
  };
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;

  const playlistJson = (p: PlaylistRecord) => ({
    collaborative: p.collaborative,
    description: p.description,
    external_urls: {},
    id: p.id,
    images: [],
    items: { href: `${base}/v1/playlists/${p.id}/items`, total: p.uris.length },
    name: p.name,
    owner: OWNER,
    public: p.public,
    snapshot_id: `snap${p.snapshot}`,
    type: "playlist",
    uri: `spotify:playlist:${p.id}`,
  });
  const playbackJson = () => ({
    actions: {},
    context: player.context,
    currently_playing_type: "track",
    device,
    is_playing: player.is_playing,
    item: player.item === null ? null : trackOf(player.item),
    progress_ms: 0,
    repeat_state: player.repeat,
    shuffle_state: player.shuffle,
    timestamp: Date.now(),
  });
  // A command needs a device: the one named, or the active one.
  const onDevice =
    (run: (asked: Asked) => void) =>
    (asked: Asked): void => {
      const named = asked.url.searchParams.get("device_id");
      if (named !== null && named !== device.id) {
        fail(asked.response, 404, "Device not found");
        return;
      }
      if (named === null && !device.is_active) {
        fail(
          asked.response,
          404,
          "Player command failed: No active device found"
        );
        return;
      }
      device.is_active = true;
      run(asked);
      send(asked.response, 204);
    };
  const startPlaying = ({ body }: Asked) => {
    const context =
      typeof body.context_uri === "string" ? body.context_uri : null;
    const uris = stringsOf(body.uris);
    const offset = isRecord(body.offset)
      ? numberOf(body.offset.position)
      : undefined;
    if (context !== null) {
      player.context = { type: context.split(":")[1] ?? "", uri: context };
      player.item = playlists.get(idOf(context))?.uris[offset ?? 0] ?? null;
    } else if (uris.length > 0) {
      player.context = null;
      player.item = uris[0] ?? null;
    }
    player.started = true;
    player.is_playing = true;
  };

  const api: Record<string, (asked: Asked) => void> = {
    "DELETE /v1/me/library": ({ response, url }) => {
      for (const uri of (url.searchParams.get("uris") ?? "").split(",")) {
        library.delete(idOf(uri));
      }
      send(response, 200);
    },
    "DELETE /v1/playlists/:id/items": (asked) => {
      const gone = new Set(
        (Array.isArray(asked.body.items) ? asked.body.items : []).map((item) =>
          isRecord(item) ? item.uri : undefined
        )
      );
      if (asked.playlist !== undefined) {
        asked.playlist.uris = asked.playlist.uris.filter(
          (uri) => !gone.has(uri)
        );
      }
      changed(asked, 200);
    },
    "GET /v1/me": ({ response }) => {
      send(response, 200, { ...OWNER, uri: `spotify:user:${OWNER.id}` });
    },
    "GET /v1/me/player": ({ response }) => {
      if (player.started) {
        send(response, 200, playbackJson());
      } else {
        send(response, 204);
      }
    },
    "GET /v1/me/player/devices": ({ response }) => {
      send(response, 200, { devices: [device] });
    },
    "GET /v1/me/player/queue": ({ response }) => {
      send(response, 200, {
        currently_playing: player.item === null ? null : trackOf(player.item),
        queue: player.queue.map(trackOf),
      });
    },
    "GET /v1/me/playlists": ({ response, url }) => {
      const mine = [...library].flatMap((id) => {
        const found = playlists.get(id);
        return found === undefined ? [] : [playlistJson(found)];
      });
      send(response, 200, pageOf(mine, url, 20));
    },
    "GET /v1/playlists/:id": ({ playlist, response }) => {
      send(response, 200, playlist === undefined ? {} : playlistJson(playlist));
    },
    "GET /v1/playlists/:id/items": ({ playlist, response, url }) => {
      const entries = (playlist?.uris ?? []).map((uri) => ({
        added_at: "2026-12-08T08:00:00Z",
        added_by: OWNER,
        is_local: false,
        item: trackOf(uri),
      }));
      send(response, 200, pageOf(entries, url, 50));
    },
    "GET /v1/search": ({ response, url }) => {
      const types = (url.searchParams.get("type") ?? "").split(",");
      const found = [null, ...[...playlists.values()].map(playlistJson)];
      send(response, 200, {
        ...(types.includes("track")
          ? { tracks: pageOf(CATALOG.map(trackOf), url, 5) }
          : {}),
        ...(types.includes("playlist")
          ? { playlists: pageOf(found, url, 5) }
          : {}),
      });
    },
    "POST /v1/me/player/queue": onDevice(({ url }) => {
      player.queue.push(url.searchParams.get("uri") ?? "");
    }),
    "POST /v1/me/playlists": ({ body, response }) => {
      const made: PlaylistRecord = {
        collaborative: body.collaborative === true,
        description:
          typeof body.description === "string" ? body.description : "",
        id: `pl${randomBytes(6).toString("hex")}`,
        name: typeof body.name === "string" ? body.name : "",
        public: body.public !== false,
        snapshot: 1,
        uris: [],
      };
      playlists.set(made.id, made);
      library.add(made.id);
      send(response, 201, playlistJson(made));
    },
    "POST /v1/playlists/:id/items": (asked) => {
      const target = asked.playlist?.uris ?? [];
      const at = numberOf(asked.body.position) ?? target.length;
      target.splice(at, 0, ...stringsOf(asked.body.uris));
      changed(asked, 201);
    },
    "PUT /v1/me/player/pause": onDevice(() => {
      player.is_playing = false;
    }),
    "PUT /v1/me/player/play": onDevice(startPlaying),
    "PUT /v1/me/player/repeat": onDevice(({ url }) => {
      player.repeat = url.searchParams.get("state") ?? "off";
    }),
    "PUT /v1/me/player/shuffle": onDevice(({ url }) => {
      player.shuffle = url.searchParams.get("state") === "true";
    }),
    "PUT /v1/me/player/volume": onDevice(({ url }) => {
      device.volume_percent = Number(url.searchParams.get("volume_percent"));
    }),
    "PUT /v1/playlists/:id/items": (asked) => {
      const { body, playlist } = asked;
      if (playlist !== undefined && body.range_start === undefined) {
        playlist.uris = stringsOf(body.uris);
      } else if (playlist !== undefined) {
        const start = numberOf(body.range_start) ?? 0;
        const moved = playlist.uris.splice(
          start,
          numberOf(body.range_length) ?? 1
        );
        const before = numberOf(body.insert_before) ?? 0;
        playlist.uris.splice(
          before > start ? before - moved.length : before,
          0,
          ...moved
        );
      }
      changed(asked, 200);
    },
  };

  // The scopes a code or a refresh token stands for; undefined when it stands for nothing.
  const granted = (form: URLSearchParams): string | undefined => {
    if (form.get("grant_type") !== "authorization_code") {
      return refresh.get(form.get("refresh_token") ?? "");
    }
    const code = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const verifier = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    return code?.challenge === verifier &&
      code.redirect === form.get("redirect_uri")
      ? code.scope
      : undefined;
  };

  const signIn: Record<
    string,
    (form: URLSearchParams, response: ServerResponse, url: URL) => void
  > = {
    "GET /.well-known/oauth-authorization-server": (_form, response) => {
      send(response, 200, {
        authorization_endpoint: `${base}/authorize`,
        code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        issuer: base,
        response_types_supported: ["code"],
        token_endpoint: `${base}/api/token`,
        token_endpoint_auth_methods_supported: [
          "none",
          "client_secret_basic",
          "client_secret_post",
        ],
      });
    },
    "GET /authorize": (_form, response, url) => {
      const asked = url.searchParams;
      if (
        asked.get("client_id") !== CLIENT_ID ||
        asked.get("code_challenge_method") !== "S256"
      ) {
        send(response, 400, { error: "invalid_request" });
        return;
      }
      const code = secret();
      codes.set(code, {
        challenge: asked.get("code_challenge") ?? "",
        redirect: asked.get("redirect_uri") ?? "",
        scope: asked.get("scope") ?? "",
      });
      const back = new URL(asked.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", asked.get("state") ?? "");
      send(response, 303, undefined, { location: back.href });
    },
    "POST /api/token": (form, response) => {
      if (
        form.get("client_id") !== CLIENT_ID ||
        form.get("client_secret") !== clientSecret
      ) {
        send(response, 401, {
          error: "invalid_client",
          error_description: "Invalid client secret",
        });
        return;
      }
      const scope = granted(form);
      if (scope === undefined) {
        send(response, 400, {
          error: "invalid_grant",
          error_description: "Invalid authorization code",
        });
        return;
      }
      const issued = secret();
      access.add(issued);
      // A renewal keeps the refresh token and returns none, as Spotify usually does.
      const renew =
        form.get("grant_type") === "authorization_code" ? secret() : undefined;
      if (renew !== undefined) {
        refresh.set(renew, scope);
      }
      send(response, 200, {
        access_token: issued,
        expires_in: 3600,
        ...(renew === undefined ? {} : { refresh_token: renew }),
        scope,
        token_type: "Bearer",
      });
    },
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", base);
    const method = request.method ?? "GET";
    const raw = await text(request);
    if (!url.pathname.startsWith("/v1/")) {
      const route = signIn[`${method} ${url.pathname}`];
      if (route === undefined) {
        send(response, 404, { error: "not_found" });
      } else {
        route(new URLSearchParams(raw), response, url);
      }
      return;
    }
    const bearer = (request.headers.authorization ?? "").replace(
      /^Bearer /u,
      ""
    );
    if (!access.has(bearer)) {
      fail(response, 401, "Invalid access token");
      return;
    }
    calls.push(`${method} ${url.pathname}`);
    const named =
      /^\/v1\/playlists\/(?<id>[A-Za-z0-9]+)(?<rest>\/items)?$/u.exec(
        url.pathname
      );
    const pattern =
      named === null
        ? url.pathname
        : `/v1/playlists/:id${named.groups?.rest ?? ""}`;
    const playlist =
      named === null ? undefined : playlists.get(named.groups?.id ?? "");
    const route = api[`${method} ${pattern}`];
    if (route === undefined || (named !== null && playlist === undefined)) {
      fail(response, 404, `Not found: ${method} ${url.pathname}`);
      return;
    }
    route({ body: parseBody(raw), playlist, response, url });
  };

  const respond = async (
    request: IncomingMessage,
    response: ServerResponse
  ) => {
    try {
      await handle(request, response);
    } catch (error) {
      if (!response.headersSent) {
        fail(response, 500, error instanceof Error ? error.message : "failed");
      }
    }
  };
  server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    void respond(request, response);
  });

  return {
    base,
    calls,
    clientSecret,
    close: async () => {
      server.close();
      await once(server, "close");
    },
    tokens: () => [...access, ...refresh.keys()],
  };
};
