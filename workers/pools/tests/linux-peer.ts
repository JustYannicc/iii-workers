export const linuxPeer = (uid: number, gid: number) => ({
  platform: "linux" as const,
  uid,
  gid,
});
