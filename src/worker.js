"use strict";

function decodeBinary(base64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64);
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index);
  }
  return bytes;
}

self.addEventListener("message", async ({ data: { size, binary } }) => {
  const buffer = new Uint8Array(128 * 1024);
  let used = 0;
  let header;
  let lastPercent = -1;
  let readFailed = false;

  function flushChunk() {
    if (!used) return;
    const bytes = buffer.slice(0, used).buffer;
    self.postMessage({ type: "chunk", bytes }, [bytes]);
    used = 0;
  }

  try {
    const engine = await createAudioEngine({
      wasmBinary: decodeBinary(binary),
      async readInput(offset, length) {
        const bytes = await new Promise((resolve) => {
          self.addEventListener("message", ({ data }) => resolve(data), { once: true });
          self.postMessage({ type: "read", offset, length });
        });
        if (bytes?.byteLength === length) return bytes;
        readFailed = true;
        return null;
      },
      writeOutput(bytes) {
        while (bytes.length) {
          const count = Math.min(buffer.length - used, bytes.length);
          buffer.set(bytes.subarray(0, count), used);
          used += count;
          bytes = bytes.subarray(count);
          if (used === buffer.length) flushChunk();
        }
      },
      writeHeader(bytes) {
        header = bytes.slice().buffer;
      },
      reportProgress(ratio) {
        const percent = Math.min(99, Math.max(0, Math.floor(ratio * 100)));
        if (percent > lastPercent) {
          lastPercent = percent;
          self.postMessage({ type: "progress", percent });
        }
      },
    });

    const code = await engine.ccall("convert", "number", ["number"], [size], { async: true });
    if (readFailed || code !== 0) {
      self.postMessage({ type: "error", code: readFailed ? "read" : code });
      return;
    }

    flushChunk();
    self.postMessage({ type: "done", header }, header ? [header] : []);
  } catch {
    self.postMessage({ type: "error", code: readFailed ? "read" : "engine" });
  }
}, { once: true });
