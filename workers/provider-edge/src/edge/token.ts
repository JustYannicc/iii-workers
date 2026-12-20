/* oxlint-disable no-bitwise -- a binary format and a hash: their fields and arithmetic are bits. */
// The Sec-MS-GEC token Edge's read-aloud service has asked for since October 2026 (version 2): a
// CS64 digest and a SHA-256 digest, from a precomputed state, of the current five-minute window
// in Windows file time and the service's public client token. Ported from edge-tts 7.4.2
// (https://github.com/rany2/edge-tts, src/edge_tts/drm.py), which documents the algorithm; the
// tests hold it to values edge-tts itself produced.
import { TRUSTED_CLIENT_TOKEN } from "./endpoint.ts";

/** Seconds between 1601-01-01 (Windows file time) and 1970-01-01. */
const WIN_EPOCH = 11_644_473_600;
const WINDOW_SECONDS = 300;
const TICKS_PER_SECOND = 10_000_000n;

const SHA256_INITIAL = [
  0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
  0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
];
const SHA256_STATE = [
  0xfd_9f_be_a2, 0x91_24_3c_e7, 0xbe_49_90_94, 0xcd_2e_1e_0a, 0x6c_00_6f_49,
  0x04_bd_35_ab, 0xfe_b0_a7_e4, 0x03_ef_fb_d2,
];
const SHA256_SCHEDULE = [
  0xeb_24_bf_9e, 0x15_58_69_1f, 0xa0_c0_9e_e2, 0x0c_fa_32_ba, 0xa6_22_ee_8c,
  0xd1_dd_94_91, 0xc0_dd_25_a0, 0xf9_e7_0a_b6, 0xf0_c3_15_73, 0x70_58_ce_4e,
  0x71_88_e6_06, 0x00_e5_ab_33, 0xd2_58_b0_60, 0x72_76_65_64,
];
const K = [
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
];
const SHA256_ADJUSTMENT = 0xc9_dc_06_a7;
const BLOCK_K = K.map((value, index) =>
  index === 14 ? SHA256_ADJUSTMENT : value
);
const SIGMA0_ADJUSTMENT = 0x05_9c_0b_80;
const SIGMA1_ADJUSTMENT = 0x00_0b_92_c0;

const CS64_COEFFICIENTS: readonly (readonly [number, number])[] = [
  [0xe8_2e_91_b1, 0xb3_27_00_d0],
  [0x44_de_24_c6, 0x88_df_f5_1d],
  [0x3b_eb_65_bc, 0x29_51_40_38],
  [0xc8_9c_59_33, 0xb3_28_cb_df],
  [0x8d_1e_c2_11, 0xd4_05_b4_d5],
  [0x31_4e_f5_d5, 0x26_e5_5f_3c],
  [0xe9_24_91_b1, 0x60_78_01_c6],
  [0xf0_a5_b9_d5, 0x82_b2_c1_fb],
  [0x06_06_4c_f3, 0xfa_51_a3_da],
  [0xda_79_fa_60, 0x20_7c_c4_64],
  [0xbe_d2_05_60, 0x3c_3c_74_f3],
  [0x89_f9_c9_f8, 0xd2_d1_4b_61],
  [0x35_fa_38_c6, 0xbb_04_a2_c1],
  [0xcb_49_e3_c6, 0xc5_62_61_67],
];
const CS64_FACTOR = 0x82_89_39_33;
const CS64_ADJUSTMENT0 = 0xf2_f9_0b_1a;
const CS64_ADJUSTMENT1 = 0x0b_1a_00_00;

const u32 = (value: number) => value >>> 0;
const rotr = (value: number, bits: number) =>
  u32((value >>> bits) | (value << (32 - bits)));
const rol16 = (value: number) => u32((value << 16) | (value >>> 16));
const mul = (a: number, b: number) => u32(Math.imul(a, b));

const sigma0 = (v: number) =>
  u32((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3));
const sigma1 = (v: number) =>
  u32((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10));

const expand = (words: number[], first: number) => {
  for (let index = first; index < 64; index += 1) {
    words.push(
      u32(
        sigma1(words[index - 2] ?? 0) +
          (words[index - 7] ?? 0) +
          sigma0(words[index - 15] ?? 0) +
          (words[index - 16] ?? 0)
      )
    );
  }
};

/** SHA-256's compression rounds from `first` on, with the round constants `constants`. */
const rounds = (
  state: readonly number[],
  words: readonly number[],
  first: number,
  constants: readonly number[]
): number[] => {
  let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = state;
  for (let index = first; index < 64; index += 1) {
    const t1 = u32(
      h +
        (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
        (g ^ (e & (f ^ g))) +
        (constants[index] ?? 0) +
        (words[index] ?? 0)
    );
    const t2 = u32(
      (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) | (c & (a | b)))
    );
    h = g;
    g = f;
    f = e;
    e = u32(d + t1);
    d = c;
    c = b;
    b = a;
    a = u32(t1 + t2);
  }
  return [a, b, c, d, e, f, g, h];
};

const readBe = (bytes: Uint8Array, from: number, length: number) => {
  let value = 0;
  for (let index = from; index < from + length; index += 1) {
    value = u32(value * 256 + (bytes[index] ?? 0));
  }
  return value;
};

/** The state after the first block, whose first 57 bytes are fixed: only seven are the data's. */
const initialState = (data: Uint8Array): number[] => {
  const words = Array.from({ length: 14 }, () => 0);
  words.push(readBe(data, 0, 3), readBe(data, 3, 4));
  for (let index = 16; index < 30; index += 1) {
    let value = SHA256_SCHEDULE[index - 16] ?? 0;
    if (index - 2 >= 14) {
      const s1 = sigma1(words[index - 2] ?? 0);
      value += index === 16 ? u32(s1 ^ SIGMA1_ADJUSTMENT) : s1;
    }
    if (index - 7 >= 14) {
      value += words[index - 7] ?? 0;
    }
    if (index - 15 >= 14) {
      const s0 = sigma0(words[index - 15] ?? 0);
      value += index === 29 ? u32(s0 ^ SIGMA0_ADJUSTMENT) : s0;
    }
    words.push(u32(value));
  }
  words.push(
    u32(
      sigma1(words[28] ?? 0) +
        (words[23] ?? 0) +
        sigma0(words[15] ?? 0) +
        (words[14] ?? 0) +
        SHA256_ADJUSTMENT -
        (K[14] ?? 0)
    )
  );
  expand(words, 31);
  const working = rounds(SHA256_STATE, words, 14, BLOCK_K);
  return SHA256_INITIAL.map((value, index) =>
    u32(value + (working[index] ?? 0))
  );
};

const sha256 = (data: Uint8Array): Uint8Array => {
  const length = 57 + data.length;
  const zeros = (((55 - length) % 64) + 64) % 64;
  const padded = new Uint8Array(data.length - 7 + 1 + zeros + 8);
  padded.set(data.subarray(7));
  padded[data.length - 7] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(length * 8));
  let state = initialState(data);
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = Array.from({ length: 16 }, (_, index) =>
      view.getUint32(offset + index * 4)
    );
    expand(words, 16);
    const working = rounds(state, words, 0, K);
    state = state.map((value, index) => u32(value + (working[index] ?? 0)));
  }
  const digest = new Uint8Array(32);
  const out = new DataView(digest.buffer);
  for (const [index, value] of state.entries()) {
    out.setUint32(index * 4, value);
  }
  return digest;
};

/** Little-endian 32-bit words, zero-padded to an even count. */
const wordsLe = (data: Uint8Array): number[] => {
  const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
  padded.set(data);
  const view = new DataView(padded.buffer);
  const words = Array.from({ length: padded.length / 4 }, (_, index) =>
    view.getUint32(index * 4, true)
  );
  if (words.length % 2 === 1) {
    words.push(0);
  }
  return words;
};

const cs64 = (data: Uint8Array, digest: Uint8Array): [number, number] => {
  const keys = new DataView(digest.buffer, digest.byteOffset);
  const keyA = u32(keys.getUint32(0, true) | 1);
  const keyB = u32(keys.getUint32(4, true) | 1);
  const factors = [mul(keyA, CS64_FACTOR), mul(keyB, CS64_FACTOR)] as const;
  const terms = CS64_COEFFICIENTS.map(([coefficient], index) =>
    mul(coefficient, factors[index % 2] ?? 0)
  );
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);
  const prefixed = new Uint8Array(data.length + 1);
  prefixed.set(data, 1);
  for (const [index, word] of wordsLe(prefixed).entries()) {
    const even = index % 2 === 0;
    let term = mul(word, even ? keyA : keyB);
    let offset = mul(rol16(word), even ? 0xef_05_69_fb : 0xc3_17_13_db);
    if (index === 0) {
      term = u32(term + mul(CS64_ADJUSTMENT0, factors[0]));
      offset = u32(offset + CS64_ADJUSTMENT1);
    }
    terms.push(term);
    offsets.push(offset);
  }
  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index] ?? 0;
    const y = terms[index + 1] ?? 0;
    let t = rol16(u32((offsets[index] ?? 0) + x));
    let q = mul(t, 0x76_f5_0f_34);
    swapAcc = u32(swapAcc + u32(mul(rol16(q), 0xc3_ef_ea_97) + q));
    t = rol16(u32((offsets[index + 1] ?? 0) + y));
    q = mul(t, 0x18_81_ce_3c);
    swapLast = u32(mul(rol16(q), 0x35_bd_1e_c9) + q);
    swapAcc = u32(swapAcc + swapLast);

    state = u32(mul(state, keyA) + x);
    state = mul(rol16(state), 0xcf_98_b1_11);
    state = mul(rol16(state), 0x87_08_5b_9f);
    state = mul(rol16(state), 0x12_ce_b9_6d);
    state = mul(rol16(state), 0x25_7e_1d_83);
    acc = u32(acc + state);
    t = u32(mul(state, keyB) + y);
    t = mul(rol16(t), 0xa2_74_16_f5);
    t = mul(rol16(t), 0xd3_83_96_ff);
    state = mul(rol16(mul(rol16(t), 0x7c_93_2b_89)), 0xbf_a4_9f_69);
    acc = u32(acc + state);
  }
  return [u32(swapLast ^ state), u32(swapAcc ^ acc)];
};

const hex = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("hex").toUpperCase();

/** The token for the five-minute window holding `unixSeconds` (already corrected for skew). */
export const secMsGec = (unixSeconds: number): string => {
  let seconds = Math.floor(unixSeconds) + WIN_EPOCH;
  seconds -= seconds % WINDOW_SECONDS;
  const ticks = BigInt(seconds) * TICKS_PER_SECOND;
  const data = new TextEncoder().encode(`${ticks}${TRUSTED_CLIENT_TOKEN}`);
  const digest = sha256(data);
  const [first, second] = cs64(data, digest);
  const words = new Uint8Array(8);
  const view = new DataView(words.buffer);
  view.setUint32(0, first, true);
  view.setUint32(4, second, true);
  return `${hex(words)}-${hex(digest)}`;
};
