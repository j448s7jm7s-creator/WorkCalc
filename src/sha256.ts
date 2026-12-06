const constants = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotate = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));

export class SHA256 {
  private state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  private words = new Uint32Array(64);
  private buffer = new Uint8Array(64);
  private used = 0;
  private length = 0;
  private finished = false;

  update(bytes: Uint8Array): void {
    if (this.finished) throw new Error("SHA-256 already finalized");
    this.length += bytes.length;
    let offset = 0;
    if (this.used) {
      const n = Math.min(64 - this.used, bytes.length);
      this.buffer.set(bytes.subarray(0, n), this.used);
      this.used += n;
      if (this.used < 64) return;
      this.compress(new DataView(this.buffer.buffer), 0);
      this.used = 0;
      offset = n;
    }
    const block = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (offset + 64 <= bytes.length) {
      this.compress(block, offset);
      offset += 64;
    }
    const remaining = bytes.subarray(offset);
    this.buffer.set(remaining);
    this.used = remaining.length;
  }

  digest(): string {
    if (this.finished) throw new Error("SHA-256 already finalized");
    this.finished = true;
    const block = new DataView(this.buffer.buffer);
    this.buffer.fill(0, this.used);
    this.buffer[this.used] = 128;
    if (this.used >= 56) {
      this.compress(block, 0);
      this.buffer.fill(0);
    }
    block.setBigUint64(56, BigInt(this.length) * 8n);
    this.compress(block, 0);
    return Array.from(this.state, word => word.toString(16).padStart(8, "0")).join("");
  }

  private compress(block: DataView, offset: number): void {
    const w = this.words;
    for (let i = 0; i < 16; i++) w[i] = block.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
      const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    const h0 = this.state;
    let a = h0[0], b = h0[1], c = h0[2], d = h0[3], e = h0[4], f = h0[5], g = h0[6], h = h0[7];
    for (let i = 0; i < 64; i++) {
      const upper = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
      const lower = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
      const t1 = (h + upper + ((e & f) ^ (~e & g)) + constants[i] + w[i]) | 0;
      const t2 = (lower + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0[0] += a; h0[1] += b; h0[2] += c; h0[3] += d;
    h0[4] += e; h0[5] += f; h0[6] += g; h0[7] += h;
  }
}
