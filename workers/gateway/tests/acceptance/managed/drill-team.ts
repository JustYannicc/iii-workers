import { post } from "./access/http.ts";
import type { DeviceLogin } from "./access/index.ts";
// d1, real Access device sign-in, key issuance, team transfer and revocation
// through the managed relay and the Pools socket.
import type { Run } from "./context.ts";
import { common, logical, marker, summary } from "./drill-lib.ts";
import type { Logical } from "./drill-lib.ts";

const TURN_FIELDS = new Set([
  "team",
  "provider",
  "model",
  "bucket",
  "status",
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "latencyMs",
  "waitMs",
  "generationMs",
  "peakStreams",
  "final",
  "actualUsd",
]);

const attributed = async (
  run: Run,
  label: string,
  socket: string,
  key: string,
  mark: string,
  options: Parameters<typeof logical>[4] = {}
) => {
  let result: Logical | undefined;
  const reads = await run.access.directoryReads(async () => {
    result = await logical(run, socket, key, mark, options);
  });
  if (result === undefined) {
    throw new Error(`${label} did not run`);
  }
  run.check(
    `${label}: no identity-provider reads during model traffic`,
    reads.external === 0,
    reads
  );
  return { result, reads };
};

const positive = (run: Run, label: string, value: Logical, team: string) => {
  const [row] = value.rows;
  run.check(
    `${label}: one successful dispatch and final usage row`,
    value.answer.status === 200 &&
      value.answer.end === "complete" &&
      value.rows.length === 1 &&
      row?.turn.status === "ok" &&
      row.turn.final &&
      row.turn.team === team &&
      value.transmissions.length === 1,
    {
      answer: value.answer.status,
      end: value.answer.end,
      rows: value.rows.map((item) => ({
        status: item.turn.status,
        final: item.turn.final,
        team: item.turn.team,
      })),
      transmissions: value.transmissions.length,
    }
  );
};

const initialAttribution = async (
  run: Run,
  socket: string,
  firstKey: string,
  secondKey: string
) => {
  const first = await attributed(
    run,
    "teamOne",
    socket,
    firstKey,
    marker("one")
  );
  const second = await attributed(
    run,
    "teamTwo",
    socket,
    secondKey,
    marker("two")
  );
  positive(run, "teamOne", first.result, "t-one");
  positive(run, "teamTwo", second.result, "t-two");
  common(run, "teamOne", first.result);
  common(run, "teamTwo", second.result);
  return { first, second };
};

const staleKey = async (
  run: Run,
  label: string,
  socket: string,
  key: string
) => {
  const { result: request } = await attributed(
    run,
    label,
    socket,
    key,
    marker(label)
  );
  run.check(
    `${label}: request is refused before dispatch`,
    request.answer.status === 401 &&
      request.rows.length === 0 &&
      request.transmissions.length === 0,
    { status: request.answer.status, rows: request.rows.length }
  );
  return request;
};

const staleSession = async (run: Run, socket: string, login: DeviceLogin) => {
  const answer = await post(
    socket,
    "/access/v1/keys/issue",
    { kind: "short" },
    login.session
  );
  run.check(
    "a transferred device needs fresh sign-in to issue another key",
    answer.status === 401 && answer.body?.error === "access_denied",
    { status: answer.status }
  );
};

const transferAndRevoke = async (
  run: Run,
  socket: string,
  subject: string,
  previous: DeviceLogin
) => {
  await run.access.move(subject, "t-three");
  await staleKey(run, "stale-transfer", socket, previous.key);
  await staleSession(run, socket, previous);
  const transferred = await run.access.deviceLogin(subject, "t-three");
  const request = await attributed(
    run,
    "transferred",
    socket,
    transferred.key,
    marker("three")
  );
  positive(run, "transferred", request.result, "t-three");
  common(run, "transferred", request.result);

  const administrator = await run.access.adminSignIn("pool-admin", "t-one");
  await run.access.revokeKey(administrator, transferred.credential);
  await staleKey(run, "revoked", socket, transferred.key);
  return { transferred, request };
};

const moveDuringStream = async (run: Run, socket: string, key: string) => {
  const mark = marker("mid");
  run.setFaults([
    {
      id: "mid",
      marker: mark,
      fault: "slow",
      chunks: 12,
      delayMs: 250,
      once: true,
    },
  ]);
  let moved = false;
  let move: Promise<number> | undefined;
  const request = await attributed(run, "movedMidStream", socket, key, mark, {
    stream: true,
    onChunk: (n) => {
      if (n === 1 && !moved) {
        moved = true;
        move = run.access
          .move("member-two", "t-four")
          .then(() => Date.now())
          .catch(() => 0);
      }
    },
  });
  const movedAt = await move;
  run.setFaults([]);
  const value = request.result;
  positive(run, "movedMidStream", value, "t-two");
  common(run, "movedMidStream", value);
  run.check(
    "movedMidStream: admitted attempt keeps t-two",
    moved &&
      value.answer.sawDone &&
      value.rows.length === 1 &&
      value.rows[0]?.turn.team === "t-two",
    {
      caller: {
        status: value.answer.status,
        end: value.answer.end,
        sawDone: value.answer.sawDone,
      },
    }
  );
  const lastChunkAt = value.answer.chunks.at(-1)?.at;
  const committedBeforeLastChunk =
    movedAt !== undefined &&
    movedAt > 0 &&
    lastChunkAt !== undefined &&
    movedAt < lastChunkAt;
  run.check(
    "movedMidStream: transfer committed before the stream ended",
    committedBeforeLastChunk,
    { committedBeforeLastChunk }
  );
  return request;
};

const afterTransfer = async (run: Run, socket: string, stale: DeviceLogin) => {
  await staleKey(run, "after-move-stale", socket, stale.key);
  await staleSession(run, socket, stale);
  const moved = await run.access.deviceLogin("member-two", "t-four");
  const request = await attributed(
    run,
    "afterMove",
    socket,
    moved.key,
    marker("after-move")
  );
  positive(run, "afterMove", request.result, "t-four");
  common(run, "afterMove", request.result);
  return request;
};

const removal = async (run: Run, socket: string) => {
  const login = await run.access.deviceLogin("member-three", "t-two");
  await run.access.remove("member-three");
  await staleKey(run, "removed", socket, login.key);
};

export const teamDrill = async (run: Run) => {
  const pool = await run.launch("a");
  await run.ready(pool);
  const first = await run.access.deviceLogin("member-one", "t-one");
  const second = await run.access.deviceLogin("member-two", "t-two");
  const initial = await initialAttribution(
    run,
    pool.socket,
    first.key,
    second.key
  );
  const transfer = await transferAndRevoke(
    run,
    pool.socket,
    "member-one",
    first
  );
  const stream = await moveDuringStream(run, pool.socket, second.key);
  const after = await afterTransfer(run, pool.socket, second);
  await removal(run, pool.socket);

  const { ledger } = await run.deliveries();
  const extra = ledger.flatMap((item) =>
    Object.keys(item.turn).filter((key) => !TURN_FIELDS.has(key))
  );
  run.check(
    "Ledger turns hold no identity beyond the team label",
    extra.length === 0,
    extra
  );
  const teams = ledger.map((item) => item.turn.team).toSorted();
  run.check(
    "Ledger teams are exactly the admitted ones",
    teams.join(",") === "t-four,t-one,t-three,t-two,t-two",
    teams
  );
  return {
    cases: {
      teamOne: {
        result: summary(initial.first.result),
        accessReads: initial.first.reads,
      },
      teamTwo: {
        result: summary(initial.second.result),
        accessReads: initial.second.reads,
      },
      transferred: {
        result: summary(transfer.request.result),
        accessReads: transfer.request.reads,
      },
      movedMidStream: {
        result: summary(stream.result),
        accessReads: stream.reads,
      },
      afterMove: { result: summary(after.result), accessReads: after.reads },
    },
  };
};
