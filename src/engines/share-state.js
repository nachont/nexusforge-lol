/**
 * URL Hash Shareable Draft State Encoder/Decoder.
 * Encodes an entire Bo5 Fearless Draft series into `#draft=<base64url>` so coaches
 * share a single link on Discord that opens the exact same Game 4 draft state!
 */

import { isCanonicalDraftChampId, isCleanDraftId, validateSeriesIntegrity } from './fearless-engine.js';

export function encodeDraftHash(series) {
  const compact = {
    v: 1,
    m: series.mode,
    bo: series.bestOf,
    b: series.blueTeamId,
    r: series.redTeamId,
    g: series.gameNumber,
    cg: series.completedGames,
    c: series.current
  };
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return '#draft=' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const VALID_MODES = new Set(['hard', 'soft', 'ironman', 'standard']);
const VALID_BO = new Set([1, 3, 5]);
const isChampArr = (a) => Array.isArray(a) && a.length <= 10 && a.every(isCanonicalDraftChampId);

export function decodeDraftHash(hashStr = location.hash) {
  if (!hashStr || !hashStr.startsWith('#draft=') || hashStr.length > 20000) return null;
  try {
    const raw = hashStr.slice(7).replace(/-/g, '+').replace(/_/g, '/');
    const pad = raw.length % 4 ? '='.repeat(4 - (raw.length % 4)) : '';
    const bin = atob(raw + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const obj = JSON.parse(new TextDecoder().decode(bytes));
    if (!obj || typeof obj !== 'object' || obj.v !== 1 || !obj.c || typeof obj.c !== 'object' || !Array.isArray(obj.cg)) return null;
    if (!isCleanDraftId(obj.b) || !isCleanDraftId(obj.r) || obj.b.toLowerCase() === obj.r.toLowerCase()) return null;
    if (!isChampArr(obj.c.blueBans) || !isChampArr(obj.c.redBans) || !isChampArr(obj.c.bluePicks) || !isChampArr(obj.c.redPicks)) return null;
    const allCur = [...obj.c.blueBans, ...obj.c.redBans, ...obj.c.bluePicks, ...obj.c.redPicks];
    if (new Set(allCur.map((x) => x.toLowerCase())).size !== allCur.length) return null;
    if (!VALID_MODES.has(obj.m)) return null;
    if (!Number.isInteger(obj.bo) || !VALID_BO.has(obj.bo)) return null;
    if (!Number.isInteger(obj.g) || obj.g < 1 || obj.g > obj.bo) return null;
    if (!Number.isInteger(obj.c.stepIdx) || obj.c.stepIdx < 0 || obj.c.stepIdx > 20 || obj.c.stepIdx !== allCur.length) return null;
    const validCg = obj.cg.length <= obj.bo && obj.cg.every((g) => {
      if (!g || typeof g !== 'object' || g.valid === false) return false;
      if (!Number.isInteger(g.gameNumber)) return false;
      if (g.winnerSide !== 'blue' && g.winnerSide !== 'red') return false;
      if (!isChampArr(g.blueBans) || !isChampArr(g.redBans) || !isChampArr(g.bluePicks) || !isChampArr(g.redPicks)) return false;
      if (g.bluePicks.length === 0 || g.redPicks.length === 0) return false;
      if (!isCleanDraftId(g.blueTeamId) || !isCleanDraftId(g.redTeamId) || g.blueTeamId.toLowerCase() === g.redTeamId.toLowerCase()) return false;
      return (g.blueTeamId === obj.b && g.redTeamId === obj.r) || (g.blueTeamId === obj.r && g.redTeamId === obj.b);
    });
    if (!validCg) return null;
    const candidate = {
      mode: obj.m,
      bestOf: obj.bo,
      blueTeamId: obj.b,
      redTeamId: obj.r,
      gameNumber: obj.g,
      completedGames: obj.cg.map((g) => ({
        gameNumber: g.gameNumber,
        blueTeamId: g.blueTeamId,
        redTeamId: g.redTeamId,
        blueBans: [...g.blueBans],
        redBans: [...g.redBans],
        bluePicks: [...g.bluePicks],
        redPicks: [...g.redPicks],
        winnerSide: g.winnerSide
      })),
      current: {
        stepIdx: obj.c.stepIdx,
        blueBans: [...obj.c.blueBans],
        redBans: [...obj.c.redBans],
        bluePicks: [...obj.c.bluePicks],
        redPicks: [...obj.c.redPicks]
      },
      history: [],
      future: []
    };
    return validateSeriesIntegrity(candidate) ? candidate : null;
  } catch {
    return null;
  }
}
