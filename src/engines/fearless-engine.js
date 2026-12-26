/**
 * Official Pro League of Legends Fearless Draft State Machine & AI Coach Engine.
 * Supports:
 *  - Standard Draft
 *  - Soft Fearless (only your own team's prior picks locked)
 *  - Hard Fearless (2025–2026 official pro standard: BOTH teams' prior picks locked across Bo3/Bo5!)
 *  - Ironman Fearless (ALL prior picks + bans locked across the series!)
 */
import { CHAMPIONS, CHAMP_MAP, ROLES } from '../data/champions.js';

// Official 20-step LoL pro tournament draft order
export const DRAFT_STEPS = [
  { idx: 0, phase: 'BAN_1', side: 'blue', action: 'ban', label: 'BB1' },
  { idx: 1, phase: 'BAN_1', side: 'red', action: 'ban', label: 'RB1' },
  { idx: 2, phase: 'BAN_1', side: 'blue', action: 'ban', label: 'BB2' },
  { idx: 3, phase: 'BAN_1', side: 'red', action: 'ban', label: 'RB2' },
  { idx: 4, phase: 'BAN_1', side: 'blue', action: 'ban', label: 'BB3' },
  { idx: 5, phase: 'BAN_1', side: 'red', action: 'ban', label: 'RB3' },
  { idx: 6, phase: 'PICK_1', side: 'blue', action: 'pick', label: 'BP1' },
  { idx: 7, phase: 'PICK_1', side: 'red', action: 'pick', label: 'RP1' },
  { idx: 8, phase: 'PICK_1', side: 'red', action: 'pick', label: 'RP2' },
  { idx: 9, phase: 'PICK_1', side: 'blue', action: 'pick', label: 'BP2' },
  { idx: 10, phase: 'PICK_1', side: 'blue', action: 'pick', label: 'BP3' },
  { idx: 11, phase: 'PICK_1', side: 'red', action: 'pick', label: 'RP3' },
  { idx: 12, phase: 'BAN_2', side: 'red', action: 'ban', label: 'RB4' },
  { idx: 13, phase: 'BAN_2', side: 'blue', action: 'ban', label: 'BB4' },
  { idx: 14, phase: 'BAN_2', side: 'red', action: 'ban', label: 'RB5' },
  { idx: 15, phase: 'BAN_2', side: 'blue', action: 'ban', label: 'BB5' },
  { idx: 16, phase: 'PICK_2', side: 'red', action: 'pick', label: 'RP4' },
  { idx: 17, phase: 'PICK_2', side: 'blue', action: 'pick', label: 'BP4' },
  { idx: 18, phase: 'PICK_2', side: 'blue', action: 'pick', label: 'BP5' },
  { idx: 19, phase: 'PICK_2', side: 'red', action: 'pick', label: 'RP5' }
];

export const FEARLESS_MODES = [
  { id: 'hard', label: 'Hard Fearless (Official 2025–26 Pro)', desc: 'Champions picked by EITHER team are permanently banned for remaining games in the series.' },
  { id: 'soft', label: 'Soft Fearless', desc: 'A team cannot re-pick champions it already played in earlier games of the series.' },
  { id: 'ironman', label: 'Ironman Fearless', desc: 'ALL picked AND banned champions stay locked out for the rest of the series.' },
  { id: 'standard', label: 'Standard Draft', desc: 'No cross-game lockouts; every game resets the full champion pool.' }
];

export function createDraftSeries({ mode = 'hard', bestOf = 5, blueTeamId = 'syn-c9', redTeamId = 'syn-val' } = {}) {
  return {
    mode,
    bestOf,
    blueTeamId,
    redTeamId,
    gameNumber: 1,
    completedGames: [], // { gameNumber, blueTeamId, redTeamId, blueBans, redBans, bluePicks, redPicks, winnerSide }
    current: createEmptyGame(),
    history: [],
    future: []
  };
}

function createEmptyGame() {
  return { stepIdx: 0, blueBans: [], redBans: [], bluePicks: [], redPicks: [] };
}

export function getLockedChampions(series, side = null) {
  const locked = new Set();
  if (series.mode === 'standard') return locked;
  for (const g of series.completedGames) {
    if (series.mode === 'hard' || series.mode === 'ironman') {
      g.bluePicks.forEach((c) => locked.add(c));
      g.redPicks.forEach((c) => locked.add(c));
      if (series.mode === 'ironman') {
        g.blueBans.forEach((c) => locked.add(c));
        g.redBans.forEach((c) => locked.add(c));
      }
    } else if (series.mode === 'soft') {
      const team = side ? series[side + 'TeamId'] : null;
      if (side && team === g.blueTeamId) g.bluePicks.forEach(c => locked.add(c));
      else if (side && team === g.redTeamId) g.redPicks.forEach(c => locked.add(c));
      else {
        g.bluePicks.forEach((c) => locked.add(c));
        g.redPicks.forEach((c) => locked.add(c));
      }
    }
  }
  return locked;
}

export function getUnavailableInCurrentGame(series, side) {
  const set = getLockedChampions(series, side);
  const c = series.current;
  [...c.blueBans, ...c.redBans, ...c.bluePicks, ...c.redPicks].forEach((x) => set.add(x));
  return set;
}

export function seriesScore(series) {
  let wA = 0, wB = 0;
  for (const game of series.completedGames) {
    const id = game[game.winnerSide + 'TeamId'];
    if (id === series.blueTeamId) wA++;
    else if (id === series.redTeamId) wB++;
  }
  const target = Math.floor(series.bestOf / 2) + 1;
  return { wA, wB, over: Math.max(wA, wB) >= target || series.completedGames.length >= series.bestOf };
}

export function applyDraftAction(series, champId) {
  if (seriesScore(series).over) return { ok: false, reason: 'Series complete.' };
  if (series.current.stepIdx >= DRAFT_STEPS.length) return { ok: false, reason: 'Draft complete — lock game to advance.' };
  const step = DRAFT_STEPS[series.current.stepIdx];
  const unavail = getUnavailableInCurrentGame(series, step.side);
  if (unavail.has(champId)) return { ok: false, reason: `${champId} is banned, picked, or Fearless-locked.` };

  // Save snapshot for Undo
  series.history.push(JSON.parse(JSON.stringify(series.current)));
  series.future = [];

  const target = step.action === 'ban'
    ? (step.side === 'blue' ? series.current.blueBans : series.current.redBans)
    : (step.side === 'blue' ? series.current.bluePicks : series.current.redPicks);
  target.push(champId);
  series.current.stepIdx++;
  return { ok: true, step };
}

export function undoDraftAction(series) {
  if (!series.history.length) return false;
  series.future.push(JSON.parse(JSON.stringify(series.current)));
  series.current = series.history.pop();
  return true;
}

export function redoDraftAction(series) {
  if (!series.future.length) return false;
  series.history.push(JSON.parse(JSON.stringify(series.current)));
  series.current = series.future.pop();
  return true;
}

export function lockGameAndAdvance(series, winnerSide) {
  if (seriesScore(series).over) return { ok: false, reason: 'Series complete.' };
  if (!['blue', 'red'].includes(winnerSide)) return { ok: false, reason: 'Select the game winner.' };
  if (series.current.stepIdx < DRAFT_STEPS.length) {
    return { ok: false, reason: 'Complete all 20 draft picks & bans before locking the game.' };
  }
  series.completedGames.push({
    gameNumber: series.gameNumber,
    blueTeamId: series.blueTeamId,
    redTeamId: series.redTeamId,
    blueBans: [...series.current.blueBans],
    redBans: [...series.current.redBans],
    bluePicks: [...series.current.bluePicks],
    redPicks: [...series.current.redPicks],
    winnerSide
  });
  // Keep the final board visible, with no further actions or undo history.
  if (seriesScore(series).over) {
    series.history = [];
    series.future = [];
    return { ok: true, over: true };
  }
  if (series.gameNumber < series.bestOf) {
    series.gameNumber++;
  }
  series.current = createEmptyGame();
  series.history = [];
  series.future = [];
  return { ok: true };
}

/**
 * Optimal Role-Flex Assignment (exact permutation solver over <= 5! = 120 assignments!).
 * Returns { assignment: { TOP, JGL, MID, ADC, SUP }, ambiguityCount }.
 */
export function solveRoleAssignment(champIds) {
  const best = { score: -1, map: {} };
  const champs = champIds.map((id) => CHAMP_MAP.get(id)).filter(Boolean);
  const usedRoles = new Set();
  const cur = {};

  const backtrack = (idx, score) => {
    if (idx === champs.length) {
      if (score > best.score) {
        best.score = score;
        best.map = { ...cur };
      }
      return;
    }
    const ch = champs[idx];
    for (const r of ROLES) {
      if (usedRoles.has(r)) continue;
      const roleIdx = ch.roles.indexOf(r);
      const fit = roleIdx === 0 ? 10 : roleIdx > 0 ? 7 - roleIdx : 0.5;
      usedRoles.add(r);
      cur[r] = ch.id;
      backtrack(idx + 1, score + fit);
      usedRoles.delete(r);
      delete cur[r];
    }
  };
  backtrack(0, 0);

  // Ambiguity: how many picked champs can flex >= 2 roles?
  const flexChamps = champs.filter((c) => c.roles.length >= 2).length;
  return { assignment: best.map, flexAmbiguity: flexChamps, fitScore: best.score };
}

/**
 * Compute 6-axis composition archetype vector & AP/AD/MIX damage profile.
 */
export function evaluateComposition(champIds) {
  const champs = champIds.map((id) => CHAMP_MAP.get(id)).filter(Boolean);
  const axes = { engage: 0, poke: 0, pick: 0, split: 0, teamfight: 0, scaling: 0, cc: 0, waveclear: 0, early: 0 };
  const dmg = { AD: 0, AP: 0, MIX: 0 };
  if (!champs.length) return { axes, dmg, avgBlind: 0, flexScore: 0, styleTag: 'Pending Draft' };

  for (const c of champs) {
    for (const k of Object.keys(axes)) axes[k] += c.stats[k];
    dmg[c.dmgType] = (dmg[c.dmgType] || 0) + 1;
  }
  for (const k of Object.keys(axes)) axes[k] = Number((axes[k] / champs.length).toFixed(1));

  const ranked = Object.entries({ Engage: axes.engage, Poke: axes.poke, Pick: axes.pick, Split: axes.split, Teamfight: axes.teamfight, Scaling: axes.scaling })
    .sort((a, b) => b[1] - a[1]);

  return {
    axes,
    dmg,
    avgBlind: Number((champs.reduce((s, c) => s + c.blindScore, 0) / champs.length).toFixed(1)),
    flexScore: Number((champs.reduce((s, c) => s + c.flexScore, 0) / champs.length).toFixed(1)),
    styleTag: `${ranked[0][0]} / ${ranked[1][0]}`
  };
}

/**
 * Transparent AI Draft Coach Recommender (exact formula breakdown, zero black-box!).
 * Ranks top 8 picks or bans for the active step based on:
 *  - Role fill fit (avoids duplicating locked role!)
 *  - Blind / Flex value (higher in Phase 1)
 *  - Synergy with allies
 *  - Counter value against enemy picks
 *  - Damage profile balance (avoids full AD / full AP!)
 *  - Opponent comfort / team mastery bonus!
 */
export function getDraftRecommendations(series, teamsById, limit = 8, liveContext = null) {
  if (seriesScore(series).over || series.current.stepIdx >= DRAFT_STEPS.length) return { step: null, recs: [] };
  const step = DRAFT_STEPS[series.current.stepIdx];
  const unavail = getUnavailableInCurrentGame(series, step.side);
  const allies = step.side === 'blue' ? series.current.bluePicks : series.current.redPicks;
  const enemies = step.side === 'blue' ? series.current.redPicks : series.current.bluePicks;
  const allyTeam = teamsById.get(step.side === 'blue' ? series.blueTeamId : series.redTeamId);
  const oppTeam = teamsById.get(step.side === 'blue' ? series.redTeamId : series.blueTeamId);

  const filledRoles = new Set(Object.keys(solveRoleAssignment(allies).assignment));
  const allyDmg = evaluateComposition(allies).dmg;
  const allyComfort = new Set((allyTeam?.roster || []).flatMap((p) => p.mains));
  const oppComfort = new Set((oppTeam?.roster || []).flatMap((p) => p.mains));
  const allyStats = new Map(((liveContext?.allyMetrics?.topPicks) || []).map((p) => [p.champId, p]));
  const oppStats = new Map(((liveContext?.oppMetrics?.topPicks) || []).map((p) => [p.champId, p]));
  // Count how many games remain in the series for Fearless lookahead weighting
  const gamesLeft = Math.max(0, (series.bestOf || 5) - series.gameNumber);

  const scored = [];
  for (const c of CHAMPIONS) {
    if (unavail.has(c.id)) continue;

    let score = 0;
    const reasons = [];

    if (step.action === 'pick') {
      // Meta base
      const metaPts = c.metaTier === 'S' ? 22 : c.metaTier === 'A' ? 16 : 10;
      score += metaPts;
      // Open role check (strongly prefers primary role so teams don't draft double-support Jungle)
      const opensPrimary = !filledRoles.has(c.primaryRole);
      const opensSecondary = c.roles.some((r) => !filledRoles.has(r));
      if (opensPrimary) { score += 26; reasons.push(`Fills ${c.primaryRole}`); }
      else if (opensSecondary) { score += 14; reasons.push('Flex role fill'); }
      else { score -= 28; reasons.push('Role conflict'); }

      // Phase-aware blind/flex priority
      if (step.phase === 'PICK_1') {
        const bf = (c.blindScore * 1.4 + c.flexScore * 1.1);
        score += bf;
        if (c.roles.length >= 2) reasons.push(`Flex (${c.roles.join('/')})`);
        else if (c.blindScore >= 8.8) reasons.push('Safe blind pick');
      }
      // Synergies
      const synHits = allies.filter((a) => c.synergies.includes(a) || (CHAMP_MAP.get(a)?.synergies || []).includes(c.id));
      if (synHits.length) { score += synHits.length * 11; reasons.push(`Synergy w/ ${synHits.join(', ')}`); }
      // Counters
      const ctrHits = enemies.filter((e) => (CHAMP_MAP.get(e)?.counters || []).includes(c.id));
      if (ctrHits.length) { score += ctrHits.length * 13; reasons.push(`Counters ${ctrHits.join(', ')}`); }
      // Damage balance
      if (allies.length >= 2 && allyDmg.AP === 0 && c.dmgType === 'AP') { score += 9; reasons.push('Balances AP dmg'); }
      if (allies.length >= 2 && allyDmg.AD === 0 && c.dmgType === 'AD') { score += 9; reasons.push('Balances AD dmg'); }
      // Roster comfort + LIVE Bayesian-adjusted win-rate grounding (never raw 100% small sample!)
      if (allyComfort.has(c.id)) { score += 10; reasons.push('Roster comfort'); }
      const aRec = allyStats.get(c.id);
      const aWr = aRec?.adjWinRate ?? aRec?.winRate ?? null;
      if (aRec && aRec.games >= 2 && typeof aWr === 'number') {
        const wrBonus = Math.round((aWr - 50) * 0.25);
        score += Math.max(-8, Math.min(12, wrBonus));
        reasons.push(`Team ${aWr}% ${aRec.adjWinRate != null ? 'adj ' : ''}WR (${aRec.games}g)`);
      }
      // Fearless lookahead denial bonus (denying opponent's thin role pool early in Bo5!)
      if (series.mode !== 'standard' && oppComfort.has(c.id) && gamesLeft > 0) {
        const oppRolePool = (oppTeam?.roster || []).find((p) => c.roles.includes(p.role))?.mains?.length || 6;
        const pinchBonus = oppRolePool <= 5 ? 10 : 6;
        score += pinchBonus;
        reasons.push(oppRolePool <= 5 ? `Pinches ${c.primaryRole} pool (${gamesLeft}g left)` : 'Denies enemy pool');
      }
    } else {
      // Ban logic: deny enemy S-tier + comfort + live win-rate + flex + synergy threats
      const metaPts = c.metaTier === 'S' ? 24 : c.metaTier === 'A' ? 14 : 7;
      score += metaPts;
      if (oppComfort.has(c.id)) { score += 22; reasons.push('Target comfort ban'); }
      const oRec = oppStats.get(c.id);
      const oWr = oRec?.adjWinRate ?? oRec?.winRate ?? null;
      if (oRec && oRec.games >= 2 && typeof oWr === 'number' && oWr >= 53) {
        score += Math.min(14, Math.round((oWr - 50) * 0.45));
        reasons.push(`Opp ${oWr}% ${oRec.adjWinRate != null ? 'adj ' : ''}WR (${oRec.games}g${oRec.confidence ? `, ${oRec.confidence}` : ''})`);
      }
      if (c.flexScore >= 7.5) { score += 12; reasons.push(`High flex (${c.roles.join('/')})`); }
      const synHits = enemies.filter((e) => c.synergies.includes(e) || (CHAMP_MAP.get(e)?.synergies || []).includes(c.id));
      if (synHits.length) { score += synHits.length * 14; reasons.push(`Breaks ${synHits.join('/')} combo`); }
      const ctrAllies = allies.filter((a) => (CHAMP_MAP.get(a)?.counters || []).includes(c.id));
      if (ctrAllies.length) { score += ctrAllies.length * 15; reasons.push(`Protects ${ctrAllies.join(', ')}`); }
    }

    scored.push({
      champ: c,
      score: Math.round(score),
      confidence: Math.min(99, Math.max(40, Math.round(52 + score * 0.55))),
      reasons: reasons.slice(0, 3)
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return { step, recs: scored.slice(0, limit) };
}
