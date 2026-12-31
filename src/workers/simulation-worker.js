/**
 * Dedicated Bo5 Monte Carlo Simulation Web Worker (v5).
 * Supports progress reporting, cancellation, stale-request rejection (`requestId`),
 * and 500 / 2,000 / 5,000 / 10,000 reproducible seeded runs!
 */
import { runFearlessMonteCarlo } from '../engines/monte-carlo.js';

let cancelledIds = new Set();

function recordCancel(id) {
  if (!id) return;
  if (cancelledIds.size >= 100) {
    cancelledIds.delete(cancelledIds.values().next().value);
  }
  cancelledIds.add(id);
}

self.onmessage = (ev) => {
  const { id, type, payload } = ev.data || {};
  if (type === 'cancel') {
    recordCancel(id);
    return;
  }
  if (type !== 'simulate') return;

  try {
    const result = runFearlessMonteCarlo({
      ...payload,
      onProgress: (p) => {
        if (cancelledIds.has(id)) throw new Error('CANCELLED');
        self.postMessage({ id, type: 'progress', progress: p });
      }
    });
    if (cancelledIds.has(id)) {
      cancelledIds.delete(id);
      self.postMessage({ id, type: 'cancelled' });
      return;
    }
    self.postMessage({ id, type: 'done', result });
  } catch (err) {
    if (err?.message === 'CANCELLED') {
      cancelledIds.delete(id);
      self.postMessage({ id, type: 'cancelled' });
    } else {
      self.postMessage({ id, type: 'error', error: err?.message || String(err) });
    }
  }
};
