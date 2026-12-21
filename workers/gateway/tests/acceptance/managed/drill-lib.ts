// Shared by the drills: one logical request and the tickets it produced.
// Requests run one at a time, so the attempts recorded between a request's start
// and its settlement are exactly that request's tickets. The proxy wire carries
// no ticket id, so the stub's transmissions are matched to a request by its proof
// marker, and to tickets by count.
import { randomBytes } from "node:crypto";

import { Schema } from "effect";
import { Turn as TurnSchema } from "ledger/contracts";
import type { Turn } from "ledger/contracts";

import type { Run } from "./context.ts";
import { send } from "./pools.ts";
import type { Answer } from "./pools.ts";

export interface Row {
  readonly delivery: string;
  readonly turn: Turn;
  readonly where: "ledger" | "outbox";
}

const TransmissionSchema = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  bytes: Schema.optionalKey(Schema.Int),
  marker: Schema.optionalKey(Schema.NullOr(Schema.String)),
  outcome: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  seq: Schema.optionalKey(Schema.Int),
});

export type Transmission = typeof TransmissionSchema.Type;

export const transmissions = (run: Run): Transmission[] =>
  run
    .transmissions()
    .map((transmission) =>
      Schema.decodeUnknownSync(TransmissionSchema)(transmission)
    );

export const allRows = async (run: Run): Promise<Row[]> => {
  const { ledger, outbox } = await run.deliveries();
  return [
    ...ledger.map((r) => ({
      delivery: r.delivery,
      turn: Schema.decodeUnknownSync(TurnSchema)(r.turn),
      where: "ledger" as const,
    })),
    ...outbox.map((r) => ({
      delivery: r.delivery,
      turn: Schema.decodeUnknownSync(TurnSchema)(r.turn),
      where: "outbox" as const,
    })),
  ];
};

export const marker = (label: string) =>
  `${label}-${randomBytes(4).toString("hex")}`;

export const chatBody = (run: Run, mark: string, stream: boolean) => ({
  model: "proof-model",
  stream,
  prompt_cache_key: run.canaries.session,
  messages: [
    {
      role: "user",
      name: "proof_user",
      content: `${run.canaries.prompt} (${run.canaries.name}) proof-marker:${mark}`,
    },
  ],
});

export interface Logical {
  readonly marker: string;
  readonly answer: Answer;
  readonly rows: Row[];
  readonly transmissions: Transmission[];
}

export const logical = async (
  run: Run,
  socket: string,
  key: string,
  mark: string,
  options: {
    stream?: boolean;
    onChunk?: (n: number, bytes: number) => void;
    settle?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<Logical> => {
  const currentRows = await allRows(run);
  const before = new Set(currentRows.map((r) => r.delivery));
  const answer = await send(socket, {
    path: "/v1/chat/completions",
    key,
    body: chatBody(run, mark, options.stream === true),
    onChunk: options.onChunk,
    timeoutMs: options.timeoutMs ?? 90_000,
  });
  if (options.settle !== false) {
    await run.flushed();
  }
  const afterRows = await allRows(run);
  const rows = afterRows.filter((r) => !before.has(r.delivery));
  const sent = transmissions(run);
  const requestTransmissions = sent.filter((t) => t.marker === mark);
  return { marker: mark, answer, rows, transmissions: requestTransmissions };
};

// What every request must show, whatever its fault.
export const common = (run: Run, label: string, l: Logical) => {
  const dispatched = l.rows.filter((r) => r.turn.status !== "denied").length;
  run.check(
    `${label}: one upstream transmission per dispatched ticket`,
    l.transmissions.length === dispatched,
    {
      transmissions: l.transmissions.length,
      dispatchedTickets: dispatched,
      tickets: l.rows.length,
    }
  );
  run.check(
    `${label}: exactly one final row for the logical request`,
    l.rows.filter((r) => r.turn.final).length === 1,
    l.rows.map((r) => ({
      status: r.turn.status,
      final: r.turn.final,
      where: r.where,
    }))
  );
};

export const summary = (l: Logical): Schema.JsonObject =>
  Schema.decodeUnknownSync(Schema.JsonObject)({
    marker: l.marker,
    caller: {
      status: l.answer.status,
      end: l.answer.end,
      sawDone: l.answer.sawDone,
      bytes: l.answer.bytes,
    },
    rows: l.rows.map((r) => ({
      delivery: r.delivery,
      where: r.where,
      status: r.turn.status,
      final: r.turn.final,
      team: r.turn.team,
      input: r.turn.input,
      output: r.turn.output,
    })),
    transmissions: l.transmissions.map((t) => ({
      seq: t.seq ?? null,
      account: t.account ?? null,
      outcome: t.outcome ?? null,
      bytes: t.bytes ?? null,
    })),
  });
