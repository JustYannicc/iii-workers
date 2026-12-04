// Effect `Metric`s on the engine: Effect's registry is read into the iii SDK's OpenTelemetry
// meter at each export, so the points leave on the SDK's exporter for `engine::metrics::list`.
import { createNoopMeter, metrics } from "@opentelemetry/api";
import type {
  Attributes,
  BatchObservableCallback,
  BatchObservableResult,
  Meter,
  MetricOptions,
  Observable,
} from "@opentelemetry/api";
import { Effect, Layer, Metric, Schedule } from "effect";
import type { Duration } from "effect";
import type { IIIWorker } from "iii-effect";

type Kind = "counter" | "gauge" | "upDownCounter";

const makers: Record<
  Kind,
  (meter: Meter, name: string, options: MetricOptions) => Observable
> = {
  counter: (meter, name, options) =>
    meter.createObservableCounter(name, options),
  gauge: (meter, name, options) => meter.createObservableGauge(name, options),
  upDownCounter: (meter, name, options) =>
    meter.createObservableUpDownCounter(name, options),
};

/** One OpenTelemetry instrument an Effect metric becomes, with its current points. */
interface Reading {
  readonly kind: Kind;
  readonly name: string;
  readonly points: readonly (readonly [
    value: number,
    attributes: Attributes,
  ])[];
}

const readingsOf = (metric: Metric.Metric.Snapshot): readonly Reading[] => {
  const { id } = metric;
  const at = (value: number | bigint, extra: Attributes = {}) =>
    [Number(value), { ...metric.attributes, ...extra }] as const;
  switch (metric.type) {
    case "Counter": {
      const kind = metric.state.incremental ? "counter" : "upDownCounter";
      return [{ kind, name: id, points: [at(metric.state.count)] }];
    }
    case "Gauge": {
      return [{ kind: "gauge", name: id, points: [at(metric.state.value)] }];
    }
    case "Frequency": {
      const points = [...metric.state.occurrences].map(([key, count]) =>
        at(count, { key })
      );
      return [{ kind: "counter", name: id, points }];
    }
    case "Histogram": {
      const { buckets, count, sum } = metric.state;
      // Effect's buckets are already cumulative: Prometheus' `le`. They end at Infinity only when
      // the boundaries do (`boundariesFromIterable`); otherwise the values above are in `count`.
      const all: readonly (readonly [number, number])[] =
        buckets.at(-1)?.[0] === Infinity
          ? buckets
          : [...buckets, [Infinity, count]];
      return [
        { kind: "counter", name: `${id}.count`, points: [at(count)] },
        { kind: "counter", name: `${id}.sum`, points: [at(sum)] },
        {
          kind: "counter",
          name: `${id}.bucket`,
          points: all.map(([le, inBucket]) =>
            at(inBucket, { le: le === Infinity ? "+Inf" : String(le) })
          ),
        },
      ];
    }
    case "Summary": {
      const { count, quantiles, sum } = metric.state;
      const known = quantiles.flatMap(([quantile, value]) =>
        value === undefined ? [] : [at(value, { quantile: String(quantile) })]
      );
      return [
        { kind: "counter", name: `${id}.count`, points: [at(count)] },
        { kind: "counter", name: `${id}.sum`, points: [at(sum)] },
        { kind: "gauge", name: id, points: known },
      ];
    }
    default: {
      return [];
    }
  }
};

const instrument = (
  meter: Meter,
  { kind, name }: Reading,
  description: string | undefined
): Observable => {
  const options = description === undefined ? {} : { description };
  return makers[kind](meter, name, options);
};

// By kind and id: a counter and a gauge may share an id, and must not hide each other.
const keyOf = ({ id, type }: { readonly id: string; readonly type: string }) =>
  `${type}:${id}`;

/** The instruments one batch callback reports on, and whether its layer is closing. */
interface Batch {
  closing: boolean;
  observing: readonly Observable[];
}

// One batch callback for every instrument, re-added whenever the set grows.
const rebind = (
  meter: Meter,
  callback: BatchObservableCallback,
  batch: Batch,
  observables: readonly Observable[]
) => {
  if (batch.observing.length > 0) {
    meter.removeBatchObservableCallback(callback, [...batch.observing]);
  }
  batch.observing = observables;
  if (observables.length > 0) {
    meter.addBatchObservableCallback(callback, [...observables]);
  }
};

/** Options for {@link layer}. */
export interface MetricsOptions {
  /**
   * How often the registry is checked for metrics used for the first time; a new metric
   * reaches the first export after the check. Values are read at every export. Default 1 second.
   */
  readonly discoverEvery?: Duration.Input;
}

/**
 * Send Effect's `Metric`s to the engine, where `engine::metrics::list` returns them (an internal
 * function: `engine::functions::list` shows it only with `include_internal: true`). Every metric
 * in the registry is read when the SDK exports, every 60 seconds; each kind arrives as:
 *
 * - counter: an OpenTelemetry counter (an up-down counter when not `incremental`); gauge: a gauge.
 * - frequency: a counter with one point per key, under the attribute `key`.
 * - histogram: counters `<name>.count`, `<name>.sum` and cumulative `<name>.bucket` per `le`
 *   (`+Inf` last), since OpenTelemetry has no observable histogram.
 * - summary: a gauge `<name>` per `quantile`, and counters `<name>.count` and `<name>.sum`.
 * - Effect's fiber metrics, when `Metric.enableRuntimeMetricsLayer` is provided, as counters and gauges.
 *
 * A metric's attributes, from its options, `Metric.withAttributes` or
 * `Metric.CurrentMetricAttributes`, become the point's attributes; bigint values become numbers.
 * A name that another kind already took (a gauge `x.count` beside a histogram `x`) is not sent,
 * with one warning logged. A metric removed with `Metric.remove` keeps its last value until the
 * process ends: the SDK repeats cumulative values that are no longer observed.
 * The engine keeps metrics in memory only: by default one entry per name per export, 10,000
 * entries across all workers, for one hour, gone when it restarts. When the worker stops, the
 * SDK's shutdown exports the last values (twice: it collects on flush and again on shutdown). With
 * `OTEL_ENABLED=false` (or `OTEL_METRICS_ENABLED=false`) nothing is exported and this layer does
 * nothing. Provide it once per process, inside the worker's `layer`: a second copy reads the same
 * registry into the same instruments, which costs a second read per export but does not double a
 * value.
 */
export const layer = (
  options: MetricsOptions = {}
): Layer.Layer<never, never, IIIWorker> =>
  Layer.effectDiscard(
    Effect.gen(function* exportMetrics() {
      // Requiring the worker builds this after the connection, which installs the SDK's meter
      // provider, and closes it before the SDK's shutdown; nothing is read from the worker.
      const context = yield* Effect.context<IIIWorker>();
      const meter = metrics.getMeter("effect");
      if (meter === createNoopMeter()) {
        return;
      }
      const registry = yield* Metric.MetricRegistry;
      const instruments = new Map<
        string,
        { readonly kind: Kind; readonly observable: Observable }
      >();
      const seen = new Set<string>();
      const batch: Batch = { closing: false, observing: [] };
      // One read of the registry per export, shared by every instrument.
      const observe = (result: BatchObservableResult) => {
        for (const metric of Metric.snapshotUnsafe(context)) {
          for (const { kind, name, points } of readingsOf(metric)) {
            const target = instruments.get(name);
            // A name another metric took with another kind is skipped, not mixed.
            if (target?.kind === kind) {
              for (const [value, attributes] of points) {
                result.observe(target.observable, value, attributes);
              }
            }
          }
        }
        if (batch.closing) {
          // After the SDK's collection loop: removing a callback inside it skips the next one.
          queueMicrotask(() => {
            rebind(meter, observe, batch, []);
          });
        }
      };
      const unseen = () => {
        for (const metric of registry.values()) {
          if (!seen.has(keyOf(metric))) {
            return true;
          }
        }
        return false;
      };
      // A check costs one set lookup per series; values are read only when a new id appears.
      // Returns the names that another kind already took, once per metric.
      const discover = (): readonly string[] => {
        if (!unseen()) {
          return [];
        }
        const taken: string[] = [];
        for (const metric of Metric.snapshotUnsafe(context)) {
          if (!seen.has(keyOf(metric))) {
            seen.add(keyOf(metric));
            for (const reading of readingsOf(metric)) {
              const known = instruments.get(reading.name);
              if (known === undefined) {
                const observable = instrument(
                  meter,
                  reading,
                  metric.description
                );
                instruments.set(reading.name, {
                  kind: reading.kind,
                  observable,
                });
              } else if (known.kind !== reading.kind) {
                taken.push(reading.name);
              }
            }
          }
        }
        rebind(
          meter,
          observe,
          batch,
          [...instruments.values()].map(({ observable }) => observable)
        );
        return taken;
      };
      const check = Effect.suspend(() => {
        const taken = discover();
        return taken.length === 0
          ? Effect.void
          : Effect.logWarning(
              `metrics not sent: another metric kind already uses the name ${taken.join(", ")}`
            );
      });

      // The SDK's shutdown exports twice after this; the callback stays for the first of them,
      // so the last values arrive without an export of its own.
      yield* Effect.addFinalizer(() =>
        Effect.andThen(
          check,
          Effect.sync(() => {
            batch.closing = true;
          })
        )
      );
      yield* check;
      yield* Effect.forkScoped(
        check.pipe(
          Effect.repeat(Schedule.spaced(options.discoverEvery ?? "1 second"))
        )
      );
    })
  );
