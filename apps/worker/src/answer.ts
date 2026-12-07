// The answer a job's child sends the worker on its descriptor 3 (a pipe; gate round 2): the result as JSON and the
// output's bytes, each after its length, read within a cap so a child cannot make the worker hold more than one job's
// worth of bytes. Shared by main.ts (reads) and child.ts (writes).
import { MEDIA_LIMITS, type MediaResult } from '@philobiblos/contracts/media';

/** What a job's child answers on its descriptor 3: its result, and the output bytes (a JPEG, or a video's frames back to back). */
export interface ChildAnswer { r: MediaResult; data?: Buffer }

/** The most output bytes a job may give back (an image's JPEG, or every frame of a video). */
export const MAX_DATA = Math.max(MEDIA_LIMITS.maxOutput, MEDIA_LIMITS.framesMax * MEDIA_LIMITS.frameMaxBytes);


/** A child's answer as it sends it on descriptor 3: the result's JSON, then the output, each after its length (u32 BE). */
export function frameAnswer(a: { r: unknown; data?: Uint8Array }): Buffer {
  const json = Buffer.from(JSON.stringify(a.r));
  const data = a.data ? Buffer.from(a.data.buffer, a.data.byteOffset, a.data.length) : Buffer.alloc(0);
  const n = Buffer.alloc(4);
  const m = Buffer.alloc(4);
  n.writeUInt32BE(json.length);
  m.writeUInt32BE(data.length);
  return Buffer.concat([n, json, m, data]);
}

/**
 * Reads a child's answer as it arrives (gate round 3: joining every chunk again was quadratic): the result's length and
 * JSON first, then the output's length, then its bytes into a buffer of exactly that size. Lengths over the caps fail
 * at once, before their bytes are waited for; more than one answer fails.
 */
export class AnswerReader {
  private head = Buffer.alloc(0);
  private json: Buffer | null = null;
  private data: Buffer | null = null;
  private filled = 0;
  private result: ChildAnswer | 'failed' | null = null;
  constructor(private readonly id: string) {}
  private failed(): ChildAnswer { return { r: { id: this.id, ok: false, error: 'failed' } }; }
  /** The answer once complete, a failed one for anything malformed, null while more is to come. */
  feed(chunk: Buffer): ChildAnswer | null {
    if (this.result) return this.failed(); // anything after the answer, or after a failure
    let d = chunk;
    while (d.length) {
      if (!this.json) {
        // The result's length and JSON: at most 4 + maxResult bytes, kept in `head`.
        this.head = Buffer.concat([this.head, d]);
        if (this.head.length < 4) return null;
        const n = this.head.readUInt32BE(0);
        if (n > MEDIA_LIMITS.maxResult) return this.fail();
        if (this.head.length < 8 + n) return null;
        this.json = this.head.subarray(4, 4 + n);
        const m = this.head.readUInt32BE(4 + n);
        if (m > MAX_DATA) return this.fail();
        this.data = Buffer.allocUnsafe(m);
        d = this.head.subarray(8 + n);
        this.head = Buffer.alloc(0);
      } else {
        const take = Math.min(d.length, this.data!.length - this.filled);
        d.copy(this.data!, this.filled, 0, take);
        this.filled += take;
        if (take < d.length) return this.fail(); // more than one answer
        d = Buffer.alloc(0);
      }
      if (this.json && this.filled === this.data!.length) {
        if (d.length) return this.fail();
        let r: unknown;
        try { r = JSON.parse(this.json.toString('utf8')); } catch { return this.fail(); }
        if (!r || typeof r !== 'object' || (r as { id?: unknown }).id !== this.id) return this.fail();
        const a: ChildAnswer = this.data!.length ? { r: r as MediaResult, data: this.data! } : { r: r as MediaResult };
        this.result = a;
        return a;
      }
    }
    return null;
  }
  private fail(): ChildAnswer { this.result = 'failed'; return this.failed(); }
}

/** The answer in one buffer (tests): as AnswerReader reads it. */
export function readAnswer(buf: Buffer, id: string): ChildAnswer | null {
  return new AnswerReader(id).feed(buf);
}
