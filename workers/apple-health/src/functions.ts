// The worker's functions: each hands its work to the imports service and puts its business key
// on the wide event.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { getImport, importExport, listImports } from "./contracts.ts";
import { Imports } from "./imports.ts";

const importLive = implement(importExport, (request) =>
  Effect.gen(function* importing() {
    const imports = yield* Imports;
    const started = yield* imports.start(request);
    const log = yield* EvlogLogger;
    log.set({
      import: {
        bytes_total: started.size,
        file: started.file,
        from: started.from,
        id: started.id,
      },
    });
    return { import: started.id, status: "running" as const };
  })
);

const getLive = implement(getImport, (request) =>
  Effect.gen(function* getting() {
    const log = yield* EvlogLogger;
    log.set({ import: { id: request.import } });
    const imports = yield* Imports;
    const progress = yield* imports.get(request.import);
    log.set({ import: { status: progress.status } });
    return progress;
  })
);

const listLive = implement(listImports, () =>
  Effect.gen(function* listing() {
    const imports = yield* Imports;
    const all = yield* imports.list;
    const log = yield* EvlogLogger;
    log.set({ imports: { count: all.length } });
    return { imports: all };
  })
);

export const functions = [importLive, getLive, listLive] as const;
