/**
 * Streaming Zstandard (.zst) Decompressor + Incremental UTF-8 JSONL Pipeline (v5).
 * Avoids holding entire decompressed match files in memory:
 *  - Reads compressed File via ReadableStream chunks
 *  - Feeds chunks incrementally into fzstd `Decompress` stream
 *  - Decodes UTF-8 incrementally with TextDecoder({ stream: true })
 *  - Emits line-by-line into `onLine(line)` callback
 *  - Enforces configurable `maxDecompressedBytes`, `AbortSignal` cancellation & progress callback!
 */

let cachedModule = null;

async function loadFzstd() {
  if (cachedModule) return cachedModule;
  const mod = await import('../vendor/fzstd/index.js');
  if (typeof mod.Decompress !== 'function' && typeof mod.decompress !== 'function') {
    throw new Error('Unsupported fzstd build (missing Decompress/decompress).');
  }
  cachedModule = mod;
  return mod;
}

export async function streamZstJsonl(file, onLine, {
  maxDecompressedBytes = 250 * 1024 * 1024,
  maxLineBytes = 16 * 1024 * 1024,
  signal = null,
  onProgress = null
} = {}) {
  if (!(maxDecompressedBytes > 0) || !(maxLineBytes > 0)) {
    throw new Error('Expected positive decompressed byte and line limits.');
  }
  const fzstd = await loadFzstd();
  const decoder = new TextDecoder('utf-8');
  const byteEncoder = new TextEncoder();
  const exceedsLineBytes = (str) => str.length * 3 > maxLineBytes && byteEncoder.encode(str).byteLength > maxLineBytes;
  let carry = '';
  let decompressedBytes = 0;
  let compressedRead = 0;
  let lineCount = 0;

  const emitChunk = (chunk, isFinal = false) => {
    decompressedBytes += chunk.byteLength;
    if (decompressedBytes > maxDecompressedBytes) {
      throw new Error(`Decompressed stream exceeded limit (${Math.round(maxDecompressedBytes / 1e6)} MB). Use tools/grid_etl.py for full-match streaming.`);
    }
    const text = carry + decoder.decode(chunk, { stream: !isFinal });
    const lines = text.split(/\r?\n/);
    carry = isFinal ? '' : (lines.pop() || '');
    if (exceedsLineBytes(carry)) {
      throw new Error(`Single JSONL record exceeded line limit (${Math.round(maxLineBytes / 1e6)} MB).`);
    }
    for (const line of lines) {
      if (exceedsLineBytes(line)) {
        throw new Error(`Single JSONL record exceeded line limit (${Math.round(maxLineBytes / 1e6)} MB).`);
      }
      if (line.trim()) {
        lineCount++;
        onLine(line);
      }
    }
  };

  if (typeof fzstd.Decompress === 'function' && file.stream) {
    const stream = new fzstd.Decompress((chunk, final) => emitChunk(chunk, Boolean(final)));
    const reader = file.stream().getReader();
    try {
      while (true) {
        if (signal?.aborted) throw new DOMException('Decompression cancelled.', 'AbortError');
        const { value, done } = await reader.read();
        if (done) break;
        compressedRead += value.byteLength;
        stream.push(value, false);
        if (onProgress) {
          onProgress({
            compressedRead,
            compressedTotal: file.size || 1,
            pct: Math.min(99, Math.round((compressedRead / Math.max(1, file.size)) * 100)),
            decompressedBytes,
            lineCount
          });
        }
      }
      stream.push(new Uint8Array(0), true);
    } finally {
      reader.releaseLock();
    }
  } else {
    throw new Error('Streaming support required. Use the local Python ETL.');
  }

  if (carry.trim()) {
    if (exceedsLineBytes(carry)) {
      throw new Error(`Single JSONL record exceeded line limit (${Math.round(maxLineBytes / 1e6)} MB).`);
    }
    lineCount++;
    onLine(carry);
  }
  if (onProgress) {
    onProgress({ compressedRead: file.size, compressedTotal: file.size, pct: 100, decompressedBytes, lineCount });
  }
  return { compressedBytes: file.size, decompressedBytes, lineCount };
}
