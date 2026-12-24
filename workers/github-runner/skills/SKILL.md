---
name: github-runner
description: >-
  Runs the GitHub Actions jobs of private repositories on the person's own machine, each in a fresh virtual machine. Reach for it when a job waits for a runner, to see which repositories run here and how their last job ended, or to act when a job is over.
---

# github-runner

GitHub Actions jobs of private repositories, without GitHub's paid machines. The worker listens to GitHub's queue with requests out only, and gives each job a virtual machine that is deleted afterwards. It starts jobs by itself when somebody pushes; no function starts one.

## When to Use

- Finding out why a job of a private repository stays queued: `github-runner::status` says whether its repository runs here, whether the machine is busy, and what is wrong while the job is held or the listener failing.
- Telling somebody what to write in a workflow so that its jobs run here: the `label` in the same answer goes into `runs-on`.
- Starting an automation when a job is over: observe `github-runner::on-job-finished`.

## Boundaries

- It cannot start, cancel or repeat a job. The `github` worker does that at GitHub.
- It holds no logs of a job; they are at GitHub, under the run's number.
- Which repositories run here is decided by whoever runs the engine, never by a call. Public repositories never run here; what else is refused, such as a fork's pull request, the virtual machine decides before a job's first step.

## Functions

- `github-runner::status` — the label for `runs-on`, and for each repository its state, why it is held or failing, and its last job.
- `github-runner::on-job-finished` — a job that ran here is over: observe it, never call it.
- `github-runner::on-status-changed` — a repository's state or last job has changed: observe it, never call it.

## Observing events

`github-runner::on-job-finished` carries `repository` (without its owner), `run_id`, `result` (GitHub's word, such as `succeeded` or `failed`) and `event_id`, the same however often a job is told. It is raised only while something observes it, and may come twice; drop repeats by `event_id`.

```ts
worker.registerFunction("ci::on-failed", async ({ input }) => {
  await look(input.repository, input.run_id);
  return null;
});
worker.observe(
  {
    capture: ["input"],
    filters: { "input.result": "failed" },
    function_id: "github-runner::on-job-finished",
  },
  "ci::on-failed"
);
```
