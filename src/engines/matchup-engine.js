/**
 * Role-Specific Lane Matchup Engine (v5).
 * Separates champion baseline, player comfort, team/opp strength, direct matchup evidence,
 * patch relevance, and side advantage — using hierarchical smoothing.
 * NEVER fabricates matchup stats when direct evidence is absent!
 */
import { CHAMP_MAP } from '../data/champions.js';
import { estimateWeightedWinRate } from './statistical-confidence.js';

export function computeLaneMatchup(dataset, { role, allyChamp, enemyChamp, allyTeamId = null, enemyTeamId = null, patch = null, side = 'blue', halfLifeDays = 30 }) {
  const obs = [];
  const directGames = [];

  let allMatchedDated = true;
  for (const g of dataset?.games || []) {
    if (!g || g.valid === false) continue;
    const ws = g.winnerSide === 'blue' || g.winnerSide === 'red' ? g.winnerSide : null;
    if (!ws) continue;
    if (g.winnerTeamId != null && g.winnerTeamId !== '' && g.blueTeamId && g.redTeamId && g.blueTeamId !== g.redTeamId) {
      const idSide = String(g.winnerTeamId) === String(g.blueTeamId) ? 'blue' : String(g.winnerTeamId) === String(g.redTeamId) ? 'red' : null;
      if (!idSide || idSide !== ws) continue;
    }
    const bPick = (g.bluePicks || []).find((p) => p?.role === role);
    const rPick = (g.redPicks || []).find((p) => p?.role === role);
    if (!bPick || !rPick) continue;

    const hasAge = Number.isFinite(g.ageDays);
    const age = hasAge ? Math.max(0, g.ageDays) : 0;
    const patchBoost = patch && g.patch === patch ? 1 : 0.7;

    if (bPick.champId === allyChamp && rPick.champId === enemyChamp) {
      if (!hasAge) allMatchedDated = false;
      const won = ws === 'blue';
      obs.push({ won, ageDays: hasAge ? age / patchBoost : null, gameId: g.gameId });
      directGames.push({ gameId: g.gameId, won, side: 'blue', patch: g.patch });
    } else if (rPick.champId === allyChamp && bPick.champId === enemyChamp) {
      if (!hasAge) allMatchedDated = false;
      const won = ws === 'red';
      obs.push({ won, ageDays: hasAge ? age / patchBoost : null, gameId: g.gameId });
      directGames.push({ gameId: g.gameId, won, side: 'red', patch: g.patch });
    }
  }

  const aCh = CHAMP_MAP.get(allyChamp);
  const eCh = CHAMP_MAP.get(enemyChamp);
  const curatedCountersAlly = Boolean(aCh?.counters?.includes(enemyChamp));
  const curatedCountersEnemy = Boolean(eCh?.counters?.includes(allyChamp));
  const baselineEdge = aCh && eCh
    ? ((aCh.stats.early - eCh.stats.early) * 0.015 + (aCh.blindScore - eCh.blindScore) * 0.01)
    : 0;
  const sideEdge = side === 'blue' ? 0.018 : -0.018;

  // Hierarchical prior centered on curated kit edge (NOT fabricated sample counts!)
  const priorCenter = Math.max(0.32, Math.min(0.68, 0.5 + baselineEdge + (curatedCountersEnemy ? 0.06 : 0) - (curatedCountersAlly ? 0.06 : 0) + sideEdge));
  const alpha = Number((priorCenter * 10).toFixed(2));
  const beta = Number(((1 - priorCenter) * 10).toFixed(2));

  const est = estimateWeightedWinRate(obs, { halfLifeDays: allMatchedDated ? halfLifeDays : Infinity, alpha, beta });
  const hasDirectEvidence = obs.length > 0;

  // Optional player/team context separation
  const allyTeam = dataset?.teams?.find((t) => t.id === allyTeamId);
  const enemyTeam = dataset?.teams?.find((t) => t.id === enemyTeamId);
  const allyComfort = Boolean(allyTeam?.roster?.some((p) => p.role === role && p.mains.includes(allyChamp)));
  const enemyComfort = Boolean(enemyTeam?.roster?.some((p) => p.role === role && p.mains.includes(enemyChamp)));

  return {
    role,
    allyChamp,
    enemyChamp,
    available: hasDirectEvidence,
    directGames: obs.length,
    observedWr: hasDirectEvidence ? Number((est.observedWr * 100).toFixed(1)) : null,
    adjustedWr: hasDirectEvidence ? Number((est.adjustedWr * 100).toFixed(1)) : null,
    ciLow: hasDirectEvidence ? Number((est.ciLow * 100).toFixed(1)) : null,
    ciHigh: hasDirectEvidence ? Number((est.ciHigh * 100).toFixed(1)) : null,
    recencyApplied: hasDirectEvidence ? Boolean(est.recencyApplied) : false,
    effectiveN: est.effectiveN,
    confidence: hasDirectEvidence ? est.confidence : 'None (No direct games)',
    components: {
      baselineEdgePct: Number((baselineEdge * 100).toFixed(1)),
      sideEdgePct: Number((sideEdge * 100).toFixed(1)),
      curatedMatchupSignal: curatedCountersEnemy ? 'FAVORABLE' : curatedCountersAlly ? 'UNFAVORABLE' : 'NEUTRAL',
      allyComfort,
      enemyComfort,
      patchMatched: patch ? directGames.filter((d) => d.patch === patch).length : null
    },
    source: hasDirectEvidence ? 'hierarchical-bayesian' : 'no-direct-evidence',
    reason: hasDirectEvidence ? '' : 'No historical games found for this exact role matchup; curated kit edge shown separately.'
  };
}
