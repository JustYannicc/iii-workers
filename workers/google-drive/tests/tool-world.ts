import { getAccount, listAccounts, request } from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent, toolReply, toolStandIn } from "connect/testing";
import type { Sent, ToolSent, ToolReply } from "connect/testing";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { driveTools as published } from "google-suite/testing/tools";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { driveTools as tools } from "../src/tools.ts";
import { served } from "./harness.ts";

const account = (name: string): Account => ({
  account: name,
  connected_at: "2026-01-01T00:00:00Z",
  default: name === "work",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services: ["google-drive"],
  sign_in_url: "https://engine.example.com/connect/start",
  status: "connected",
});

const world = (door: Layer.Layer<never, never, IIIWorker>, mixed = false) => {
  const asked: string[] = [];
  const events: WideEvent[] = [];
  const layer = Layer.mergeAll(
    door,
    served,
    serve(
      implement(getAccount, ({ account: name = "work" }) =>
        Effect.sync(() => {
          asked.push(name);
          return {
            ...account(name),
            ...((!mixed || name === "work") && {
              agents_use: "tools" as const,
            }),
          };
        })
      ),
      implement(listAccounts, () =>
        Effect.succeed({ accounts: [account("home"), account("work")] })
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  return {
    asked,
    events,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        Effect.result(effect).pipe(Effect.provide(layer))
      ),
  };
};

export const file = {
  id: "f1",
  mimeType: "application/vnd.google-apps.document",
  modifiedTime: "2026-12-02T11:10:00Z",
  title: "Plan",
  viewUrl: "https://drive.example.com/f1",
};
export const metadata = {
  ...file,
  owner: "work@example.com",
  lastModifyingUserEmail: "work@example.com",
  downloadRestriction: { restrictedReader: true },
  parentId: "p1",
  readOnly: false,
  starred: true,
  trashed: false,
  writersCanShare: false,
};
export const permission = {
  id: "p1",
  type: "user",
  role: "reader",
  emailAddress: "a@example.com",
};
export const revision = {
  id: "v1",
  mimeType: "text/plain",
  modifiedTime: file.modifiedTime,
  pinned: false,
};
export const answer = (sent: ToolSent): ToolReply => {
  switch (sent.tool) {
    case "search_files": {
      return toolReply.answers({ files: [file] });
    }
    case "get_file_metadata": {
      return toolReply.answers(
        sent.arguments.fileId === "shortcut"
          ? {
              id: "shortcut",
              mimeType: "application/vnd.google-apps.shortcut",
              shortcutDetails: { targetFileId: file.id },
            }
          : metadata
      );
    }
    case "read_file_content": {
      return toolReply.answers({ fileContent: "a😀bc" });
    }
    case "get_file_permissions": {
      return toolReply.answers({ permissions: [permission] });
    }
    case "list_file_revisions": {
      return toolReply.answers({ revisions: [revision] });
    }
    default: {
      return toolReply.http(404);
    }
  }
};

export const steps = {
  answer,
  tools,
  published,
  world: (door: Layer.Layer<never, never, IIIWorker>) => world(door),
};

export const byTools = (respond = answer, mixed = false) => {
  const stand = toolStandIn({ answer: respond, published, tools });
  const toApi: Sent[] = [];
  const api = serve(
    implement(request, (given) =>
      Effect.sync(() => {
        const sent = asSent(given);
        toApi.push(sent);
        return {
          account: sent.account ?? "work",
          body: { files: [] },
          status: 200,
        };
      })
    )
  );
  return { ...stand, ...world(Layer.merge(stand.door, api), mixed), toApi };
};
