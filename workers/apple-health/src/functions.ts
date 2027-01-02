// The worker's functions: each hands its work to the imports service, the ECG reader or the reads
// of export.xml and puts what it may say on the wide event (counts, ids and a hash of the key,
// never a day, a value, a name or the key), and every part of an export another route reaches
// refuses with where to go.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  cancelImport,
  getEcg,
  getImport,
  importExport,
  listClinicalRecords,
  listEcgs,
  listImports,
  listNestedRecords,
  listWorkoutRoutes,
  NOT_OFFERED,
  onImportFinished,
} from "./contracts.ts";
import type { NotOffered } from "./contracts.ts";
import { getEcgIn, listEcgsIn } from "./ecg.ts";
import { Imports } from "./imports.ts";
import { reads } from "./reads.ts";
import { ExportReads } from "./scan.ts";

const onImportFinishedLive = implement(onImportFinished, (event) =>
  Effect.succeed(event)
);

const importLive = implement(importExport, (request) =>
  Effect.gen(function* importing() {
    const imports = yield* Imports;
    const started = yield* imports.start(request);
    const log = yield* EvlogLogger;
    log.set({
      import: {
        bytes_total: started.size,
        id: started.id,
        key_hash: started.keyHash,
      },
    });
    return {
      import: started.id,
      key: request.key,
      key_hash: started.keyHash,
      status: "running" as const,
    };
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
    log.set({
      imports: {
        count: all.imports.length,
        unreadable: all.unreadable_imports,
      },
    });
    return all;
  })
);

const cancelLive = implement(cancelImport, (request) =>
  Effect.gen(function* cancelling() {
    const log = yield* EvlogLogger;
    log.set({ import: { id: request.import } });
    const imports = yield* Imports;
    const progress = yield* imports.cancel(request.import);
    log.set({ import: { status: progress.status } });
    return progress;
  })
);

const listEcgsLive = implement(listEcgs, (request) =>
  Effect.gen(function* listingEcgs() {
    const exportReads = yield* ExportReads;
    const page = yield* exportReads.one(listEcgsIn(request));
    const log = yield* EvlogLogger;
    log.set({
      ecgs: { count: page.ecgs.length, more: page.next_offset !== undefined },
    });
    return page;
  })
);

const getEcgLive = implement(getEcg, (request) =>
  Effect.gen(function* gettingEcg() {
    const exportReads = yield* ExportReads;
    const ecg = yield* exportReads.one(getEcgIn(request));
    const log = yield* EvlogLogger;
    log.set({ ecg: { samples: ecg.voltages.length } });
    return ecg;
  })
);

/** A function that always fails with the NotOffered recorded for it. */
const refuse = <I, O>(contract: FunctionSpec<I, O, NotOffered>) =>
  implement(contract, () =>
    Effect.gen(function* refusing() {
      const log = yield* EvlogLogger;
      log.set({ refused: contract.id });
      const failure = NOT_OFFERED.get(contract.id);
      if (failure === undefined) {
        return yield* Effect.die(`No refusal recorded for ${contract.id}`);
      }
      return yield* Effect.fail(failure);
    })
  );

export const functions = [
  importLive,
  onImportFinishedLive,
  getLive,
  listLive,
  cancelLive,
  listEcgsLive,
  getEcgLive,
  ...reads,
  refuse(listWorkoutRoutes),
  refuse(listClinicalRecords),
  refuse(listNestedRecords),
] as const;
