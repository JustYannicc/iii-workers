// The shared examples for item pages, in order.
export const cases = [
  {
    name: "a conflict, whatever its older checks say",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 1, failed: 1, running: 0 },
      review: { state: "changes_requested" },
      merge: { state: "conflict" },
    },
    word: "conflict",
  },
  {
    name: "a failed check comes before everything but a conflict",
    item: {
      state: { category: "draft" },
      checks: { total: 2, passed: 0, failed: 1, running: 1 },
      review: { state: "changes_requested" },
      merge: { state: "blocked" },
    },
    word: "failed_checks",
  },
  {
    name: "a check has failed that nobody requires",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 1, failed: 1, running: 0 },
      review: { state: "approved" },
      merge: { state: "ready" },
    },
    word: "failed_checks",
  },
  {
    name: "changes are asked for, in a draft too",
    item: {
      state: { category: "draft" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "changes_requested" },
      merge: { state: "blocked" },
    },
    word: "changes_requested",
  },
  {
    name: "a draft, though its checks still run",
    item: {
      state: { category: "draft" },
      checks: { total: 2, passed: 1, failed: 0, running: 1 },
      review: { state: "waiting", wants_me: true },
      merge: { state: "blocked" },
    },
    word: "draft",
  },
  {
    name: "my review, though its checks still run",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 1, failed: 0, running: 1 },
      review: { state: "waiting", wants_me: true },
      merge: { state: "blocked" },
    },
    word: "my_review",
  },
  {
    name: "its checks run before anybody else reviews",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 1, failed: 0, running: 1 },
      review: { state: "waiting" },
      merge: { state: "blocked" },
    },
    word: "running_checks",
  },
  {
    name: "a review is missing",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "waiting" },
      merge: { state: "blocked" },
    },
    word: "review",
  },
  {
    name: "its branch has to be updated",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "blocked" },
    },
    behind: true,
    word: "behind",
  },
  {
    name: "a missing review comes before the update",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "waiting" },
      merge: { state: "blocked" },
    },
    behind: true,
    word: "review",
  },
  {
    name: "its turn in the queue",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "waiting", queue: { position: 2, state: "queued" } },
    },
    word: "queue",
  },
  {
    name: "checks that have not begun",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "waiting" },
    },
    word: "checks",
  },
  {
    name: "nothing is missing",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "ready" },
    },
    word: "ready",
  },
  {
    name: "nobody asks for a review",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "none" },
      merge: { state: "ready" },
    },
    word: "ready",
  },
  {
    name: "refused for a reason the service keeps",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "blocked" },
    },
    word: "blocked",
  },
  {
    name: "not worked out yet",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "unknown" },
    },
    word: null,
  },
  {
    name: "not worked out yet, and a check has failed",
    item: {
      state: { category: "open" },
      checks: { total: 2, passed: 1, failed: 1, running: 0 },
      review: { state: "approved" },
      merge: { state: "unknown" },
    },
    word: "failed_checks",
  },
  {
    name: "not worked out yet, and a draft",
    item: {
      state: { category: "draft" },
      checks: { total: 2, passed: 2, failed: 0, running: 0 },
      review: { state: "approved" },
      merge: { state: "unknown" },
    },
    word: "draft",
  },
] as const;
