// Each iii Compose service starts its own process.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => process.exit(0));
}
if (process.argv.includes("--egress")) {
  await import("./egress_worker.ts");
} else {
  await import("./vault_worker.ts");
}
