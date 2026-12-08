/**
 * QR encoder: byte mode, error correction level M, versions 1 to 13 (P2 spec, "QR code").
 *
 * Origin: ISO/IEC 18004 as described by Project Nayuki's "Creating a QR Code step by step" and its generator; the tests compare every module
 * with the reference library `uqr` (`qr.test.ts`). The tables are the level-M columns of the standard for versions 1 to 13.
 * Rationale: no third-party code in the online chunk, which runs in the origin that holds every key (ADR 0006, "Actors and trust assumptions").
 * Limits: one mode, one level, 13 versions: an input above 331 bytes throws RangeError. The quiet zone and the drawing are the caller's.
 */

export interface QrCode {
  version: number;
  size: number;
  mask: number;
  /** `size × size` entries, row by row, 1 for a dark module. */
  modules: Uint8Array;
}

const MAX_VERSION = 13;
/** Level M, versions 1 to 13: error correction codewords per block, and the number of blocks. */
const ECC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9];
const FORMAT_BITS_M = 0;

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    result -= (25 * align - 10) * align - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}
function dataCodewords(version: number): number {
  return Math.floor(rawDataModules(version) / 8) - ECC_PER_BLOCK[version - 1]! * BLOCKS[version - 1]!;
}
/** Bytes that fit: 4 mode bits, then the character count (8 bits up to version 9, else 16), then 8 bits each. */
function capacity(version: number): number {
  const countBits = version <= 9 ? 8 : 16;
  return Math.floor((dataCodewords(version) * 8 - 4 - countBits) / 8);
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}
function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j]!, root);
      if (j + 1 < degree) result[j] = result[j]! ^ result[j + 1]!;
    }
    root = gfMul(root, 0x02);
  }
  return result;
}
function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] = result[i]! ^ gfMul(coef, factor);
    });
  }
  return result;
}

const bit = (x: number, i: number): boolean => ((x >>> i) & 1) !== 0;

function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < n; pos -= step) result.splice(1, 0, pos);
  return result;
}

const MASK_TESTS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

class Grid {
  readonly size: number;
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];
  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  private fn(x: number, y: number, dark: boolean): void {
    this.modules[y]![x] = dark;
    this.isFunction[y]![x] = true;
  }
  drawFunctionPatterns(): void {
    const { size } = this;
    for (let i = 0; i < size; i++) {
      this.fn(6, i, i % 2 === 0);
      this.fn(i, 6, i % 2 === 0);
    }
    this.finder(3, 3);
    this.finder(size - 4, 3);
    this.finder(3, size - 4);
    const pos = alignmentPositions(this.version);
    const last = pos.length - 1;
    for (let i = 0; i <= last; i++) {
      for (let j = 0; j <= last; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.fn(pos[i]! + dx, pos[j]! + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
    this.drawFormat(0); // reserves the format area; drawn again with the final mask
    this.drawVersion();
  }
  private finder(x: number, y: number): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < this.size && yy >= 0 && yy < this.size) this.fn(xx, yy, dist !== 2 && dist !== 4);
      }
    }
  }
  drawFormat(mask: number): void {
    const data = (FORMAT_BITS_M << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const { size } = this;
    for (let i = 0; i <= 5; i++) this.fn(8, i, bit(bits, i));
    this.fn(8, 7, bit(bits, 6));
    this.fn(8, 8, bit(bits, 7));
    this.fn(7, 8, bit(bits, 8));
    for (let i = 9; i < 15; i++) this.fn(14 - i, 8, bit(bits, i));
    for (let i = 0; i < 8; i++) this.fn(size - 1 - i, 8, bit(bits, i));
    for (let i = 8; i < 15; i++) this.fn(8, size - 15 + i, bit(bits, i));
    this.fn(8, size - 8, true); // the always-dark module
  }
  private drawVersion(): void {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (this.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.fn(a, b, bit(bits, i));
      this.fn(b, a, bit(bits, i));
    }
  }
  drawCodewords(data: number[]): void {
    const { size } = this;
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!this.isFunction[y]![x] && i < data.length * 8) {
            this.modules[y]![x] = bit(data[i >>> 3]!, 7 - (i & 7));
            i++;
          }
        }
      }
    }
  }
  applyMask(mask: number): void {
    const test = MASK_TESTS[mask]!;
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) if (!this.isFunction[y]![x] && test(x, y)) this.modules[y]![x] = !this.modules[y]![x];
  }
  penalty(): number {
    const { size, modules } = this;
    let result = 0;
    const addHistory = (run: number, hist: number[]) => {
      if (hist[0] === 0) run += size;
      hist.pop();
      hist.unshift(run);
    };
    const countPatterns = (hist: number[]): number => {
      const n = hist[1]!;
      const core = n > 0 && hist[2] === n && hist[3] === n * 3 && hist[4] === n && hist[5] === n;
      return (core && hist[0]! >= n * 4 && hist[6]! >= n ? 1 : 0) + (core && hist[6]! >= n * 4 && hist[0]! >= n ? 1 : 0);
    };
    const terminateAndCount = (color: boolean, run: number, hist: number[]): number => {
      if (color) {
        addHistory(run, hist);
        run = 0;
      }
      addHistory(run + size, hist);
      return countPatterns(hist);
    };
    const scan = (at: (a: number, b: number) => boolean) => {
      for (let a = 0; a < size; a++) {
        let color = false;
        let run = 0;
        const hist = [0, 0, 0, 0, 0, 0, 0];
        for (let b = 0; b < size; b++) {
          if (at(a, b) === color) {
            run++;
            if (run === 5) result += 3;
            else if (run > 5) result++;
          } else {
            addHistory(run, hist);
            if (!color) result += countPatterns(hist) * 40;
            color = at(a, b);
            run = 1;
          }
        }
        result += terminateAndCount(color, run, hist) * 40;
      }
    };
    scan((y, x) => modules[y]![x]!);
    scan((x, y) => modules[y]![x]!);
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = modules[y]![x]!;
        if (c === modules[y]![x + 1] && c === modules[y + 1]![x] && c === modules[y + 1]![x + 1]) result += 3;
      }
    }
    let dark = 0;
    for (const row of modules) for (const m of row) if (m) dark++;
    const total = size * size;
    result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return result;
  }
}

/** Encodes `text` (as UTF-8) at level M in the smallest of versions 1 to 13. `opts.mask` forces a mask (0 to 7); the default is the lowest penalty. */
export function encodeQr(text: string, opts: { mask?: number } = {}): QrCode {
  const forced = opts.mask;
  if (forced !== undefined && !(Number.isInteger(forced) && forced >= 0 && forced <= 7)) throw new RangeError('mask must be 0 to 7');
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MAX_VERSION && bytes.length > capacity(version)) version++;
  if (version > MAX_VERSION) throw new RangeError(`input of ${bytes.length} bytes does not fit version ${MAX_VERSION} at level M`);

  // data bits: mode 0100, character count, the bytes, terminator, padding to a byte, then 0xEC 0x11 until full
  const bits: number[] = [];
  const push = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capBits = dataCodewords(version) * 8;
  push(0, Math.min(4, capBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataCodewords(version); pad ^= 0xec ^ 0x11) data.push(pad);

  // blocks, error correction, interleaving
  const numBlocks = BLOCKS[version - 1]!;
  const eccLen = ECC_PER_BLOCK[version - 1]!;
  const raw = Math.floor(rawDataModules(version) / 8);
  const numShort = numBlocks - (raw % numBlocks);
  const shortLen = Math.floor(raw / numBlocks);
  const divisor = rsDivisor(eccLen);
  const blocks: number[][] = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, divisor);
    if (i < numShort) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const all: number[] = [];
  for (let i = 0; i < blocks[0]!.length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortLen - eccLen || j >= numShort) all.push(block[i]!);
    });
  }

  const grid = new Grid(version);
  grid.drawFunctionPatterns();
  grid.drawCodewords(all);
  let mask = forced ?? 0;
  if (forced === undefined) {
    let best = Infinity;
    for (let m = 0; m < 8; m++) {
      grid.applyMask(m);
      grid.drawFormat(m);
      const p = grid.penalty();
      if (p < best) {
        mask = m;
        best = p;
      }
      grid.applyMask(m); // undo
    }
  }
  grid.applyMask(mask);
  grid.drawFormat(mask);
  const modules = new Uint8Array(grid.size * grid.size);
  for (let y = 0; y < grid.size; y++) for (let x = 0; x < grid.size; x++) modules[y * grid.size + x] = grid.modules[y]![x] ? 1 : 0;
  return { version, size: grid.size, mask, modules };
}
