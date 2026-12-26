/**
 * URL Hash Shareable Draft State Encoder/Decoder.
 * Encodes an entire Bo5 Fearless Draft series into `#draft=<base64url>` so coaches
 * share a single link on Discord that opens the exact same Game 4 draft state!
 */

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
const isStrArr = (a) => Array.isArray(a) && a.length <= 10 && a.every((x) => typeof x === 'string');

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
    if (!isStrArr(obj.c.blueBans) || !isStrArr(obj.c.redBans) || !isStrArr(obj.c.bluePicks) || !isStrArr(obj.c.redPicks)) return null;
    const stepIdx = Number(obj.c.stepIdx ?? 0);
    if (!Number.isInteger(stepIdx) || stepIdx < 0 || stepIdx > 20) return null;
    const bo = Number(obj.bo ?? 5);
    const gameNumber = Number(obj.g ?? 1);
    if (!VALID_BO.has(bo) || !Number.isInteger(gameNumber) || gameNumber < 1 || gameNumber > bo) return null;
    const validCg = obj.cg.length <= bo && obj.cg.every((g) => g && typeof g === 'object' && isStrArr(g.blueBans) && isStrArr(g.redBans) && isStrArr(g.bluePicks) && isStrArr(g.redPicks));
    if (!validCg) return null;
    const mode = VALID_MODES.has(obj.m) ? obj.m : 'hard';
    return {
      mode,
      bestOf: bo,
      blueTeamId: typeof obj.b === 'string' ? obj.b : undefined,
      redTeamId: typeof obj.r === 'string' ? obj.r : undefined,
      gameNumber,
      completedGames: obj.cg.map((g) => ({
        gameNumber: Number.isInteger(Number(g.gameNumber)) ? Number(g.gameNumber) : 1,
        blueTeamId: typeof g.blueTeamId === 'string' ? g.blueTeamId : '',
        redTeamId: typeof g.redTeamId === 'string' ? g.redTeamId : '',
        blueBans: [...g.blueBans],
        redBans: [...g.redBans],
        bluePicks: [...g.bluePicks],
        redPicks: [...g.redPicks],
        winnerSide: g.winnerSide === 'blue' || g.winnerSide === 'red' ? g.winnerSide : null
      })),
      current: {
        stepIdx,
        blueBans: [...obj.c.blueBans],
        redBans: [...obj.c.redBans],
        bluePicks: [...obj.c.bluePicks],
        redPicks: [...obj.c.redPicks]
      },
      history: [],
      future: []
    };
  } catch {
    return null;
  }
}
