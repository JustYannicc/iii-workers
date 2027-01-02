// Reads what PgClient sends: which statements went out together. One packet is
// one round trip, however many statements it holds.

const zero = (packet: Buffer, from: number) => {
  const end = packet.indexOf(0, from);
  return { text: packet.toString("utf-8", from, end), next: end + 1 };
};

export const packetReader = () => {
  const prepared = new Map<string, string>();
  /** The statements this packet runs, in order. */
  return (packet: Buffer): readonly string[] => {
    const statements: string[] = [];
    let at = 0;
    while (at < packet.length) {
      const kind = String.fromCodePoint(packet.readUInt8(at));
      const body = at + 5;
      if (kind === "P") {
        const name = zero(packet, body);
        prepared.set(name.text, zero(packet, name.next).text);
      } else if (kind === "B") {
        const portal = zero(packet, body);
        const name = zero(packet, portal.next).text;
        statements.push(prepared.get(name) ?? `unknown statement ${name}`);
      } else if (kind === "Q") {
        statements.push(zero(packet, body).text);
      }
      at += 1 + packet.readUInt32BE(at + 1);
    }
    return statements;
  };
};

type Trip = readonly string[];

/** The transactions among these packets, each as its round trips. */
export const transactions = (trips: readonly Trip[]) => {
  const found: Trip[][] = [];
  let open: Trip[] | undefined;
  for (const trip of trips) {
    if (trip[0]?.startsWith("BEGIN") === true) {
      open = [];
      found.push(open);
    }
    open?.push(trip);
    if (trip.some((text) => /^(?:COMMIT|ROLLBACK)$/u.test(text))) {
      open = undefined;
    }
  }
  return found;
};
