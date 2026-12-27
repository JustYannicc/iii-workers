// What this process's last check with CloakHQ found, per platform, whether it was kept (a launch)
// or not (a status call, the hourly look): when it was made (what holds those to one a minute), the
// build it accepted and the problem it ran into.
import { Context, Layer, Ref } from "effect";

import type { BuildProblem, Verified } from "./builds.ts";

export interface LastCheck {
  readonly at: number;
  readonly found: Verified | undefined;
  readonly problem: BuildProblem | undefined;
}

export class Recent extends Context.Service<
  Recent,
  Ref.Ref<ReadonlyMap<string, LastCheck>>
>()("cloakbrowser/Recent") {}

export const recentLayer = Layer.effect(
  Recent,
  Ref.make<ReadonlyMap<string, LastCheck>>(new Map())
);
