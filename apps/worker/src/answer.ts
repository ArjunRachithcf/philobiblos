// The answer a job's child sends the worker on its descriptor 3 (a pipe; gate round 2): the result as JSON and the
// output's bytes, each after its length, read within a cap so a child cannot make the worker hold more than one job's
// worth of bytes. Shared by main.ts (reads) and child.ts (writes).
import { MEDIA_LIMITS, type MediaResult } from '@philobiblos/contracts/media';

/** What a job's child answers on its descriptor 3: its result, and the output bytes (a JPEG, or a video's frames back to back). */
export interface ChildAnswer { r: MediaResult; data?: Buffer }

/** The most output bytes a job may give back (an image's JPEG, or every frame of a video). */
export const MAX_DATA = Math.max(MEDIA_LIMITS.maxOutput, MEDIA_LIMITS.framesMax * MEDIA_LIMITS.frameMaxBytes);

/** The most a child's answer may be: its result's JSON, the output bytes and two lengths. */
export const MAX_FRAME = 8 + MEDIA_LIMITS.maxResult + MAX_DATA;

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
 * The child's answer once all of it has come (null until then): a result for this job, and bytes within the cap;
 * anything else is failed. Lengths over the caps fail at once, before their bytes are waited for.
 */
export function readAnswer(buf: Buffer, id: string): ChildAnswer | null {
  const failed: ChildAnswer = { r: { id, ok: false, error: 'failed' } };
  if (buf.length < 4) return null;
  const n = buf.readUInt32BE(0);
  if (n > MEDIA_LIMITS.maxResult) return failed;
  if (buf.length < 8 + n) return null;
  const m = buf.readUInt32BE(4 + n);
  if (m > MAX_DATA) return failed;
  if (buf.length < 8 + n + m) return null;
  if (buf.length > 8 + n + m) return failed; // more than one answer
  let r: unknown;
  try { r = JSON.parse(buf.subarray(4, 4 + n).toString('utf8')); } catch { return failed; }
  if (!r || typeof r !== 'object' || (r as { id?: unknown }).id !== id) return failed;
  return m ? { r: r as MediaResult, data: Buffer.from(buf.subarray(8 + n, 8 + n + m)) } : { r: r as MediaResult };
}
