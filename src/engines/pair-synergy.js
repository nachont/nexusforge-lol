/**
 * Bot-Lane Duo (ADC+SUP) & Mid-Jungle 2v2 Synergy Matrix Engine (v6).
 *
 * Hardening:
 *  - Skips invalid games (`g.valid === false`) and malformed pick rows.
 *  - Cross-checks `winnerSide` vs `winnerTeamId`; contradictory or missing outcomes become `null` (unknown).
 *  - Validates `Number.isFinite(g.gd15)` (never lets `NaN`/`Infinity`/`null` corrupt averages into 0/NaN).
 *  - Computes Bayesian adjusted win rate, Kish `effectiveN`, confidence tier, unknown count,
 *    and explicit side-balance / side-bias telemetry (`blueGames`, `redGames`, `sideBiasFlag`).
 *  - Full backward compatibility for `computePairSynergies(dataset, teamId = null)`.
 */
import { CHAMP_MAP } from '../data/champions.js';
import { estimateWeightedWinRate } from './statistical-confidence.js';

function resolveSideOutcome(game, side) {
  const ws = game?.winnerSide === 'blue' || game?.winnerSide === 'red' ? game.winnerSide : null;
  let idSide = null;
  const hasWinnerId = game?.winnerTeamId !== null && game?.winnerTeamId !== undefined && game?.winnerTeamId !== '';
  if (hasWinnerId && game.blueTeamId && game.redTeamId && game.blueTeamId !== game.redTeamId) {
    if (String(game.winnerTeamId) === String(game.blueTeamId)) idSide = 'blue';
    else if (String(game.winnerTeamId) === String(game.redTeamId)) idSide = 'red';
  }
  // Contradictory winner metadata is treated as unknown rather than silently trusted.
  if (ws && idSide && ws !== idSide) return null;
  const winnerSide = ws || idSide;
  if (!winnerSide) return null;
  return winnerSide === side;
}

export function computePairSynergies(dataset, teamId = null, options = {}) {
  const minGames = Number.isInteger(options.minGames) && options.minGames >= 1 ? options.minGames : 2;
  const limit = Number.isInteger(options.limit) && options.limit >= 1 ? options.limit : 10;
  const halfLifeDays = options.halfLifeDays ?? Infinity;
  const prior = options.prior || { alpha: 5, beta: 5 };
  const sideBiasThreshold = Number.isFinite(options.sideBiasThreshold) ? options.sideBiasThreshold : 0.8;

  const games = (dataset?.games || [])
    .filter((g) => {
      if (!g || g.valid === false) return false;
      if (g.blueTeamId && g.redTeamId && g.blueTeamId === g.redTeamId) return false;
      if (!teamId) return true;
      return g.blueTeamId === teamId || g.redTeamId === teamId || (Array.isArray(g.teamIds) && g.teamIds.includes(teamId));
    })
    .slice()
    .sort((a, b) => {
      const aOk = Number.isFinite(a.ageDays);
      const bOk = Number.isFinite(b.ageDays);
      if (aOk && bOk && a.ageDays !== b.ageDays) return b.ageDays - a.ageDays;
      return String(a.gameId || '').localeCompare(String(b.gameId || ''));
    });

  const botPairs = new Map();
  const midJglPairs = new Map();

  const record = (map, c1, c2, won, gd15, side, ageDays, gameId) => {
    if (!c1 || !c2) return;
    const key = [String(c1), String(c2)].sort().join(' + ');
    if (!map.has(key)) {
      map.set(key, {
        pair: key, c1: String(c1), c2: String(c2),
        games: 0, decided: 0, unknownOutcomes: 0, wins: 0,
        obs: [], gd15Sum: 0, gd15N: 0,
        blueGames: 0, redGames: 0
      });
    }
    const st = map.get(key);
    st.games++;
    if (side === 'blue') st.blueGames++;
    else if (side === 'red') st.redGames++;

    if (won !== null) {
      st.decided++;
      if (won) st.wins++;
      st.obs.push({ won, ageDays: Number.isFinite(ageDays) ? Math.max(0, ageDays) : 0, gameId });
    } else {
      st.unknownOutcomes++;
    }

    if (gd15 !== null && Number.isFinite(gd15)) {
      st.gd15Sum += gd15;
      st.gd15N++;
    }
  };

  for (const g of games) {
    const entries = g.blueTeamId && g.redTeamId
      ? (teamId ? [{ side: g.blueTeamId === teamId ? 'blue' : 'red', tid: teamId }] : [{ side: 'blue', tid: g.blueTeamId }, { side: 'red', tid: g.redTeamId }])
      : (Array.isArray(g.teamIds) && g.teamIds.length === 2 && g.teamIds[0] !== g.teamIds[1]
        ? (teamId ? [{ side: null, tid: teamId }] : g.teamIds.map((tid) => ({ side: null, tid })))
        : []);
    for (const { side, tid } of entries) {
      const picks = (side === 'blue' ? g.bluePicks : side === 'red' ? g.redPicks : g.teamPicksById?.[tid]) || [];
      const byRole = {};
      for (const p of picks) {
        if (p && typeof p.role === 'string' && p.role !== 'Unknown' && p.champId && !(p.role in byRole)) {
          byRole[p.role] = p.champId;
        }
      }
      const won = side
        ? resolveSideOutcome(g, side)
        : (g.winnerTeamId && g.teamIds?.includes(g.winnerTeamId) ? g.winnerTeamId === tid : null);
      const gd = (side && Number.isFinite(g.gd15)) ? (side === 'blue' ? g.gd15 : -g.gd15) : null;
      record(botPairs, byRole.ADC, byRole.SUP, won, gd, side, g.ageDays, g.gameId);
      record(midJglPairs, byRole.MID, byRole.JGL, won, gd, side, g.ageDays, g.gameId);
    }
  }

  const format = (map) => [...map.values()]
    .filter((p) => p.games >= minGames)
    .map((p) => {
      const est = estimateWeightedWinRate(p.obs, { halfLifeDays, alpha: prior.alpha, beta: prior.beta });
      const maxSideShare = p.games ? Math.max(p.blueGames, p.redGames) / p.games : 0;
      const sideBiasFlag = p.games >= 3 && maxSideShare >= sideBiasThreshold;
      const dominantSide = p.blueGames === p.redGames ? null : (p.blueGames > p.redGames ? 'blue' : 'red');
      return {
        pair: `${CHAMP_MAP.get(p.c1)?.name || p.c1} + ${CHAMP_MAP.get(p.c2)?.name || p.c2}`,
        games: p.games,
        decided: p.decided,
        unknownOutcomes: p.unknownOutcomes,
        winRate: p.decided ? Math.round((p.wins / p.decided) * 100) : null,
        adjWinRate: p.decided ? Number((est.adjustedWr * 100).toFixed(1)) : null,
        effectiveN: est.effectiveN,
        confidence: est.confidence,
        avgGd15: p.gd15N ? Math.round(p.gd15Sum / p.gd15N) : null,
        gd15SampleSize: p.gd15N,
        blueGames: p.blueGames,
        redGames: p.redGames,
        dominantSide,
        sideBiasFlag
      };
    })
    .sort((a, b) => (b.games - a.games) || ((b.adjWinRate ?? -1) - (a.adjWinRate ?? -1)) || a.pair.localeCompare(b.pair))
    .slice(0, limit);

  return { botDuos: format(botPairs), midJglDuos: format(midJglPairs) };
}
