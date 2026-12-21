export const linuxPeer = (uid: number, gid: number, groups: number[] = []) => ({
  platform: "linux" as const,
  uid,
  gid,
  groups,
});
