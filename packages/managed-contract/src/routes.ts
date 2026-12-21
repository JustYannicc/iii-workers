// The managed HTTP handover accepts only POST to one exact request target.
// A reserved target is not proof that a worker serves it.
interface HandoverRoute {
  readonly path: string;
  readonly maxBodyBytes: number;
  readonly maxReplyBytes: number;
  readonly deadlineMs: number;
  readonly bearer: "none" | "session" | "admin" | "tools";
}

export const handoverRoutes = [
  {
    path: "/access/v1/device/start",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "none",
  },
  {
    path: "/access/v1/device/poll",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "none",
  },
  {
    path: "/access/v1/keys/issue",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "session",
  },
  {
    path: "/access/v1/keys/rotate",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "session",
  },
  {
    path: "/access/v1/logout",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "session",
  },
  {
    path: "/access/v1/tools",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 16_384,
    bearer: "tools",
  },
  {
    path: "/access/v1/keys/list",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/access/v1/keys/revoke",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/pool/v1/sign-in/start",
    maxReplyBytes: 16_384,
    deadlineMs: 30_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/pool/v1/sign-in/complete",
    maxReplyBytes: 16_384,
    deadlineMs: 30_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/pool/v1/models/set-enabled",
    maxReplyBytes: 16_384,
    deadlineMs: 15_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/pool/v1/models/policy",
    maxReplyBytes: 65_536,
    deadlineMs: 15_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/access/v1/admin/start",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "none",
  },
  {
    path: "/access/v1/admin/complete",
    maxReplyBytes: 16_384,
    deadlineMs: 10_000,
    maxBodyBytes: 4096,
    bearer: "none",
  },
  {
    path: "/pool/v1/sign-in/status",
    maxReplyBytes: 16_384,
    deadlineMs: 15_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
  {
    path: "/pool/v1/accounts/disconnect",
    maxReplyBytes: 16_384,
    deadlineMs: 150_000,
    maxBodyBytes: 4096,
    bearer: "admin",
  },
] as const satisfies readonly HandoverRoute[];

export type HandoverPath = (typeof handoverRoutes)[number]["path"];
export const handoverRoute = (path: string | undefined) =>
  handoverRoutes.find((route) => route.path === path);
export const isHandoverPath = (
  path: string | undefined
): path is HandoverPath => handoverRoute(path) !== undefined;
