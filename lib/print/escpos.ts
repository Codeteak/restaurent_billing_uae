/** Minimal ESC/POS text encoder with chunked BLE-friendly writes. */

const ESC = 0x1b;
const GS = 0x1d;

export function encodeEscPos(text: string): Uint8Array {
  const init = [ESC, 0x40]; // initialize
  const alignLeft = [ESC, 0x61, 0x00];
  const body = new TextEncoder().encode(text);
  const cut = [GS, 0x56, 0x00];
  const out = new Uint8Array(init.length + alignLeft.length + body.length + cut.length + 2);
  let o = 0;
  out.set(init, o); o += init.length;
  out.set(alignLeft, o); o += alignLeft.length;
  out.set(body, o); o += body.length;
  out.set([0x0a, 0x0a], o); o += 2;
  out.set(cut, o);
  return out;
}

export async function writeChunks(
  write: (chunk: BufferSource) => Promise<void>,
  data: Uint8Array,
  chunkSize = 80,
  delayMs = 30
) {
  for (let i = 0; i < data.length; i += chunkSize) {
    const chunk = data.slice(i, i + chunkSize);
    await write(chunk);
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
}
