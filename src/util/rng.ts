/** Seedable random numbers (xoshiro128**, seeded through splitmix32), with the numpy-style helpers the
 * desktop app uses: random(), integers(), normal(), permutation(), shuffle(). */
export class Rng {
  private s = new Uint32Array(4);
  private spare: number | null = null;

  constructor(seed?: number | null) {
    if (seed === undefined || seed === null) {
      const a = new Uint32Array(4);
      crypto.getRandomValues(a);
      this.s.set(a);
      if ((a[0] | a[1] | a[2] | a[3]) === 0) this.s[0] = 1;
    } else {
      this.reseed(seed);
    }
  }

  reseed(seed: number) {
    // split a (possibly > 32 bit) seed into two words, then splitmix32 the state
    let lo = seed >>> 0;
    let hi = Math.floor(seed / 4294967296) >>> 0;
    let x = (lo ^ Math.imul(hi, 0x9e3779b9)) >>> 0;
    for (let i = 0; i < 4; i++) {
      x = (x + 0x9e3779b9) >>> 0;
      let z = x;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      z = (z ^ (z >>> 16)) >>> 0;
      this.s[i] = z ^ (i === 1 ? hi : 0);
    }
    if ((this.s[0] | this.s[1] | this.s[2] | this.s[3]) === 0) this.s[0] = 1;
    this.spare = null;
  }

  /** 32 random bits */
  next(): number {
    const s = this.s;
    const r = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return r;
  }

  /** uniform float in [0, 1) with 53 bits */
  random(): number {
    const a = this.next() >>> 5;
    const b = this.next() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }

  /** integers(n) -> [0, n); integers(lo, hi) -> [lo, hi) */
  integers(a: number, b?: number): number {
    const lo = b === undefined ? 0 : a;
    const hi = b === undefined ? a : b;
    const n = hi - lo;
    if (n <= 0) return lo;
    return lo + Math.floor(this.random() * n);
  }

  normal(mu = 0, sigma = 1): number {
    if (this.spare !== null) {
      const v = this.spare;
      this.spare = null;
      return mu + sigma * v;
    }
    let u = 0;
    let v = 0;
    let s = 0;
    do {
      u = this.random() * 2 - 1;
      v = this.random() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this.spare = v * m;
    return mu + sigma * u * m;
  }

  shuffle<T>(arr: T[] | Int8Array | Int32Array): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.integers(i + 1);
      const t = arr[i];
      (arr as any)[i] = arr[j];
      (arr as any)[j] = t;
    }
  }

  permutation(n: number): number[] {
    const a = Array.from({ length: n }, (_, i) => i);
    this.shuffle(a);
    return a;
  }

  /** a fresh 30-bit seed for a child generator */
  seed30(): number {
    return this.integers(1 << 30);
  }
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/** crc32 of a string, as the desktop app uses for text seeds (zlib.crc32 & 0x7FFFFFFF) */
export function crc32(text: string): number {
  const bytes = new TextEncoder().encode(text);
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function randomSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] & 0x7fffffff;
}
