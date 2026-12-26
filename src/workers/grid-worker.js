/**
 * Dedicated Web Worker offloading heavy GRID JSONL parsing & Bo5 Monte Carlo simulations
 * so the broadcast UI stays at a smooth 60 FPS even on large pro match feeds!
 */
import { parseGridJsonl } from '../engines/grid-parser.js';
import { runFearlessMonteCarlo } from '../engines/monte-carlo.js';

self.onmessage = (event) => {
  const { id, task, payload } = event.data || {};
  try {
    if (task === 'parse_jsonl') {
      const report = parseGridJsonl(payload.text);
      self.postMessage({ id, ok: true, result: report });
    } else if (task === 'monte_carlo') {
      const result = runFearlessMonteCarlo(payload);
      self.postMessage({ id, ok: true, result });
    } else {
      self.postMessage({ id, ok: false, error: `Unknown worker task: ${task}` });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
