// One deck for both routes. The question tests supply their own connect door, including the API.
import { getAccount } from "connect/contracts";
import { toolReply, toolStandIn, withConnect } from "connect/testing";
import type { ToolReply, ToolSent } from "connect/testing";
import { Route } from "connect/tools";
import { Effect, Layer } from "effect";
import type { Schema } from "effect";
import type { WideEvent } from "evlog";
import { slidesTools as published } from "google-suite/testing/tools";
import { testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { slidesTools as tools } from "../src/tools.ts";
import { served } from "./harness.ts";
import slide from "./tool-slide.json" with { type: "json" };

export const table = (objectId: string, content: string) => ({
  objectId,
  table: {
    tableRows: [
      { tableCells: [{ text: { textElements: [{ textRun: { content } }] } }] },
    ],
  },
});
const page = { objectId: slide.objectId, pageElements: slide.pageElements };
export const deck = {
  presentationId: "deck",
  title: "Quarterly report",
  locale: "en",
  revisionId: "rev",
  layouts: [
    { objectId: "layout", layoutProperties: { displayName: "Two columns" } },
  ],
  slides: [
    { objectId: "first" },
    slide,
    { objectId: "last", pageElements: [table("end", "End")] },
  ],
};

export const answer = ({ tool }: ToolSent) =>
  toolReply.answers({ content: tool === "read_slide_page" ? page : deck });

const smallParts = { slideLimit: 1, elementTextLimit: 8, textLimit: 37 };

export const world = (
  give: (sent: ToolSent) => ToolReply = answer,
  way: "api" | "tools" | "unknown" = "tools",
  presentation: Schema.Json = deck,
  limits: Parameters<typeof served>[0] = smallParts
) => {
  const stand = toolStandIn({ answer: give, published, tools });
  const lookups: unknown[] = [];
  const events: WideEvent[] = [];
  const { run, sent: toApi } = withConnect(
    Layer.mergeAll(served(limits), stand.door),
    ({ path }) => ({
      body: path.includes("/pages/") ? page : presentation,
      status: 200,
    }),
    {
      account: way === "api" ? {} : { agents_use: way },
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId === getAccount.id) {
          lookups.push(payload);
        }
        return proceed;
      },
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  return { ...stand, events, lookups, run, toApi };
};

export const options = {
  answer,
  published,
  tools,
  world: (door: ReturnType<typeof toolStandIn>["door"]) => {
    const layer = Layer.mergeAll(
      served({}).pipe(Layer.provide(Layer.succeed(Route, "tools"))),
      door
    ).pipe(Layer.provideMerge(testLayer()));
    return {
      run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
        await Effect.runPromise(
          Effect.result(effect).pipe(Effect.provide(layer))
        ),
    };
  },
};
