import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { clean, epoch, nonce, started } from "./daemon-fixture.ts";
import { portsFree } from "./ports.ts";
import type { Receipt } from "./ports.ts";
import { registerScans } from "./privacy.ts";
import { runAcceptance } from "./receipt.ts";

test.each(["before", "after"])(
  "a quiet reading past the five-second deadline %s revocation fails",
  async (phase) => {
    const rig = await started();
    rig.writers.push((ms) => {
      if (ms === (phase === "before" ? 500 : 1000)) {
        rig.advance(4600);
      }
    });
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `The test daemon missed the quiet deadline ${phase} revocation (kept ${rig.dir})`,
    });
    assert.equal(existsSync(rig.token), false);
    assert.ok(existsSync(rig.dir));
  }
);

test.each([false, true])(
  "a heartbeat missing after startup fails even if restored (restored %s)",
  async (restore) => {
    const rig = await started();
    const file = `alive.11.${nonce}`;
    rmSync(path.join(rig.state, file));
    rig.stop();
    if (restore) {
      rig.pulse(11);
    }
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `The test daemon lost marker evidence. Daemon markers vanished: ${file} (kept ${rig.dir})`,
    });
    const receipt = await rig.daemon.receipt();
    assert.deepEqual(receipt.vanished, [file]);
    assert.deepEqual(JSON.parse(readFileSync(rig.evidence, "utf-8")), receipt);
    assert.ok(existsSync(rig.dir));
  }
);

test.each(["alive", "intent", "listening"])(
  "an unreadable %s just before stop survives a successful reread",
  async (name) => {
    const rig = await started();
    const suffix = name === "alive" ? "" : ".socks";
    const file = path.join(rig.state, `${name}.11.${nonce}${suffix}`);
    const saved = path.join(rig.state, "saved");
    renameSync(file, saved);
    mkdirSync(file);
    rig.stop();
    rmSync(file, { recursive: true });
    renameSync(saved, file);
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `The test daemon left unreadable heartbeats or markers (kept ${rig.dir})`,
    });
    const receipt = await rig.daemon.receipt();
    assert.equal(receipt.unreadable, true);
    assert.equal(receipt.instances[0]?.heartbeat, epoch);
    assert.ok(existsSync(rig.dir));
  }
);

test.each([900, 1000, 1100])(
  "the final heartbeat advances %i ms after observed worker exit",
  async (last) => {
    const rig = await started();
    rig.advance(3000);
    rig.stop();
    // Disposal can follow the exit event. Writer time advances only by 1 ms.
    rig.advance(200);
    rig.writers.push((ms) => {
      const elapsed = ms - 3000;
      if (elapsed <= last) {
        writeFileSync(
          path.join(rig.state, `alive.11.${nonce}`),
          `${nonce}:${epoch + elapsed / 50}`
        );
      }
    });
    const receipt = await rig.daemon.receipt();
    assert.equal(rig.ticks.at(-1), 3000 + last + 500);
    if (last === 1100) {
      assert.equal(receipt.verdict, "outlived the worker");
      assert.ok(portsFree(receipt));
      await assert.rejects(rig.scope.disposeAsync(), {
        message: `The test daemon outlived the worker (kept ${rig.dir})`,
      });
      assert.ok(existsSync(rig.dir));
    } else {
      assert.equal(receipt.verdict, "exited");
      await rig.scope.disposeAsync();
    }
  }
);

test("the guard leaves cleanup to the caller after confirming the receipt", async () => {
  let presentAtWrite = false;
  const rig = await started({
    afterWrite: (file, dir) => {
      presentAtWrite = existsSync(dir) && existsSync(file);
    },
  });
  assert.throws(rig.daemon.cleanup, /shutdown not confirmed/u);
  await rig.scope.disposeAsync();
  assert.ok(presentAtWrite);
  assert.deepEqual(
    JSON.parse(readFileSync(rig.evidence, "utf-8")),
    await rig.daemon.receipt()
  );
  assert.ok(existsSync(rig.dir));
  rig.daemon.cleanup();
  assert.equal(existsSync(rig.dir), false);
});

test.each(["exercise failure", "scan failure", "success"])(
  "evidence after clean shutdown and %s",
  async (outcome) => {
    let dir = "";
    let reports: Receipt[] = [];
    const scans: string[] = [];
    const result = runAcceptance(async (scope, directory) => {
      dir = directory;
      const read = (source: string) => () => {
        scans.push(source);
        assert.ok(existsSync(dir));
        assert.deepEqual(
          JSON.parse(readFileSync(`${dir}.egress.json`, "utf-8")),
          reports[0]
        );
        return source === "worker" && outcome === "scan failure"
          ? "sample"
          : "";
      };
      registerScans(
        scope,
        {
          worker: read("worker"),
          postgres: read("postgres"),
          spans: read("spans"),
          logs: read("logs"),
        },
        { response: "sample" }
      );
      const rig = await started({ dir }, scope);
      ({ reports } = rig);
      if (outcome === "exercise failure") {
        assert.fail("exercise failed");
      }
      return rig.daemon.cleanup;
    });
    if (outcome === "success") {
      await result;
      assert.equal(existsSync(dir), false);
    } else {
      await assert.rejects(result, (error: Error) => {
        assert.equal(error.message, `Egress acceptance failed (kept ${dir})`);
        assert.ok(error.cause instanceof Error);
        assert.equal(
          error.cause.message,
          outcome === "exercise failure"
            ? "exercise failed"
            : "worker retained the response canary"
        );
        return true;
      });
      assert.ok(existsSync(dir));
    }
    assert.deepEqual(scans, ["worker", "postgres", "spans", "logs"]);
    const [receipt] = reports;
    assert.ok(receipt);
    assert.equal(receipt.verdict, "exited");
    assert.deepEqual(receipt.worker, clean);
    assert.ok(portsFree(receipt));
  }
);

test.each(["clean", "outlived"])(
  "a blocked receipt write keeps the %s run",
  async (outcome) => {
    const rig = await started();
    if (outcome === "outlived") {
      rig.pulseWhile((ms) => ms <= 1100);
    }
    writeFileSync(rig.evidence, "existing");
    const prior =
      outcome === "outlived" ? "The test daemon outlived the worker. " : "";
    await assert.rejects(rig.scope.disposeAsync(), {
      message: `${prior}Could not write or confirm the egress receipt (kept ${rig.dir})`,
    });
    assert.equal(readFileSync(rig.evidence, "utf-8"), "existing");
    assert.ok(existsSync(rig.dir));
  }
);

test.each(["{", "{}"])(
  "a receipt replaced with %j cannot authorize deletion",
  async (value) => {
    const rig = await started({
      afterWrite: (file) => {
        writeFileSync(file, value);
      },
    });
    await assert.rejects(
      rig.scope.disposeAsync(),
      /confirm the egress receipt/u
    );
    assert.ok(existsSync(rig.dir));
  }
);

test("a nonzero worker exit keeps the directory even when the daemon exited", async () => {
  const rig = await started({ worker: () => ({ ...clean, code: 1 }) });
  await assert.rejects(rig.scope.disposeAsync(), {
    message: `worker exited with 1/null (kept ${rig.dir})`,
  });
  assert.ok(existsSync(rig.dir));
});

test("failed token removal still observes a second window, probes and saves a receipt", async () => {
  const probes: number[] = [];
  const rig = await started({
    probe: (_host, port) => {
      probes.push(port);
      return "free";
    },
  });
  rig.timer.onStop = () => {
    rmSync(rig.token);
    mkdirSync(rig.token);
  };
  await assert.rejects(rig.scope.disposeAsync(), (error: Error) => {
    assert.match(error.message, /Failed to revoke run token/u);
    assert.ok(error.message.endsWith(`(kept ${rig.dir})`));
    return true;
  });
  assert.equal(rig.timer.renew, undefined);
  assert.equal(rig.ticks.at(-1), 1000);
  assert.deepEqual(probes, [8000, 8001]);
  const receipt = await rig.daemon.receipt();
  assert.ok(receipt.revocationError !== undefined);
  assert.ok(receipt.revocationError.includes(rig.token));
  assert.deepEqual(JSON.parse(readFileSync(rig.evidence, "utf-8")), receipt);
  assert.ok(existsSync(rig.dir));
});
