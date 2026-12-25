// Register and list through the worker's schemas with the engine's caller name.
import { Effect, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";

import { listServices, registerService } from "../src/contracts.ts";
import type { Service, ServiceDescription } from "../src/contracts.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";

export const SCOPE = "connect.refused-registrations";
export const PAGE = "browser:tab";
export const notes = {
  api: {
    base_url: "https://notes.example.org",
    headers: { "X-Version": "private-version" },
  },
  auth: { in: "header", name: "X-Notes", type: "api_key" },
  id: "notes",
  name: "Notes",
} satisfies Service;
export const bad = { ...notes, name: "Notes, Inc" };

export const caller = (functionId: string, worker: string) =>
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId,
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

export const register = (description: ServiceDescription, worker = "notes") =>
  registerServiceLive
    .handler(Schema.decodeUnknownSync(registerService.input)(description))
    .pipe(caller(registerService.id, worker));

export const refused = (
  description: ServiceDescription = bad,
  worker = "notes"
) => Effect.flip(register(description, worker));

export const rows = (worker = PAGE) =>
  listServicesLive.handler({}).pipe(
    caller(listServices.id, worker),
    Effect.map(
      (result) =>
        Schema.decodeUnknownSync(listServices.output)(result)
          .refused_registrations
    )
  );
