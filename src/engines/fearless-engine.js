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
  { id: 'hard', label: 'Hard Fearless (Official 2025–26 Pro)', desc: 'Champions picked (NOT banned) by EITHER team stay locked for remaining games in the series.' },
  { id: 'soft', label: 'Soft Fearless', desc: 'A team cannot re-pick champions it already played in earlier games (bans do NOT lock).' },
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

/**
 * Rule-based description of how a pick or ban in the current game affects the next game.
 * Separates guaranteed engine outcomes from events conditional on later picks/bans.
 */
export function evaluateNextGameCarryover(series, champId, action = 'ban') {
  const mode = series?.mode || 'hard';
  const cur = Number(series?.gameNumber) || 1;
  const bo = Number(series?.bestOf) || 5;
  const next = cur + 1;
  const name = CHAMP_MAP.get(champId)?.name || champId || 'Champion';
  const isOver = series ? seriesScore(series).over : false;
  if (isOver || cur >= bo) {
    return {
      applies: false,
      mode,
      action,
      champId,
      champName: name,
      currentGameNumber: cur,
      nextGameNumber: null,
      guaranteedStatus: 'final-game',
      guaranteedLabel: `Final game (G${cur}) — no next game in Bo${bo}.`,
      conditionalLabel: '',
      leavingOpenNote: (otherName) => `No next game after G${cur}.`,
      shortTag: 'Final game'
    };
  }
  if (mode === 'standard') {
    return {
      applies: false,
      mode,
      action,
      champId,
      champName: name,
      currentGameNumber: cur,
      nextGameNumber: next,
      guaranteedStatus: 'stays-legal',
      guaranteedLabel: `Standard: ${name} resets legal in G${next}.`,
      conditionalLabel: 'No picks or bans carry over in Standard.',
      leavingOpenNote: (otherName) => `${otherName} also resets legal in G${next}.`,
      shortTag: `Standard: G${next} resets`
    };
  }
  if (mode === 'hard') {
    if (action === 'ban') {
      return {
        applies: true,
        mode,
        action,
        champId,
        champName: name,
        currentGameNumber: cur,
        nextGameNumber: next,
        guaranteedStatus: 'stays-legal',
        guaranteedLabel: `Guaranteed G${next}: ${name} stays legal (Hard locks picks, not bans).`,
        conditionalLabel: `Depends on later G${cur} picks: any unbanned champ picked locks out of G${next} for both teams.`,
        leavingOpenNote: (otherName) => `${otherName} left open: legal in G${next} only if unpicked in G${cur}.`,
        shortTag: `Ban → G${next} legal (Hard locks picks only)`
      };
    }
    return {
      applies: true,
      mode,
      action,
      champId,
      champName: name,
      currentGameNumber: cur,
      nextGameNumber: next,
      guaranteedStatus: 'locked-both',
      guaranteedLabel: `Guaranteed G${next}: ${name} locked out for BOTH teams.`,
      conditionalLabel: `Remaining unpicked champs stay legal in G${next} unless picked later in G${cur}.`,
      leavingOpenNote: (otherName) => `${otherName} stays legal in G${next} only if unpicked in G${cur}.`,
      shortTag: `Pick → G${next} locked (both teams)`
    };
  }
  if (mode === 'soft') {
    if (action === 'ban') {
      return {
        applies: true,
        mode,
        action,
        champId,
        champName: name,
        currentGameNumber: cur,
        nextGameNumber: next,
        guaranteedStatus: 'stays-legal',
        guaranteedLabel: `Guaranteed G${next}: ${name} stays legal for both teams (Soft locks own picks only).`,
        conditionalLabel: `Depends on later G${cur} picks: a picked champ locks only for the picking team in G${next}.`,
        leavingOpenNote: (otherName) => `${otherName} left open: locked in G${next} only for the team that picks it in G${cur}.`,
        shortTag: `Ban → G${next} legal (Soft locks own picks)`
      };
    }
    return {
      applies: true,
      mode,
      action,
      champId,
      champName: name,
      currentGameNumber: cur,
      nextGameNumber: next,
      guaranteedStatus: 'locked-self',
      guaranteedLabel: `Guaranteed G${next}: ${name} locked for the picking team only (legal for opponent).`,
      conditionalLabel: `Opponent picks lock only for the opponent in G${next}.`,
      leavingOpenNote: (otherName) => `${otherName} locks in G${next} only for whichever team picks it in G${cur}.`,
      shortTag: `Pick → G${next} locked (own team only)`
    };
  }
  // ironman
  if (action === 'ban') {
    return {
      applies: true,
      mode,
      action,
      champId,
      champName: name,
      currentGameNumber: cur,
      nextGameNumber: next,
      guaranteedStatus: 'locked-both',
      guaranteedLabel: `Guaranteed G${next}: ${name} permanently locked (Ironman locks bans too).`,
      conditionalLabel: `Any champ picked or banned later in G${cur} also locks out of G${next}.`,
      leavingOpenNote: (otherName) => `${otherName} left open: legal in G${next} only if neither picked nor banned in G${cur}.`,
      shortTag: `Ban → G${next} locked (Ironman)`
    };
  }
  return {
    applies: true,
    mode,
    action,
    champId,
    champName: name,
    currentGameNumber: cur,
    nextGameNumber: next,
    guaranteedStatus: 'locked-both',
    guaranteedLabel: `Guaranteed G${next}: ${name} permanently locked for BOTH teams (Ironman).`,
    conditionalLabel: `Remaining unbanned champs stay legal in G${next} only if unpicked and unbanned in G${cur}.`,
    leavingOpenNote: (otherName) => `${otherName} stays legal in G${next} only if neither picked nor banned in G${cur}.`,
    shortTag: `Pick → G${next} locked (Ironman)`
  };
}

export function getUnavailableInCurrentGame(series, side) {
  const set = getLockedChampions(series, side);
  const c = series.current;
  [...c.blueBans, ...c.redBans, ...c.bluePicks, ...c.redPicks].forEach((x) => set.add(x));
  return set;
}

const foldDraftId = (v) => String(v).toLowerCase();
const hasCaseInsensitiveDupes = (arr) => new Set(arr.map(foldDraftId)).size !== arr.length;
const toFoldedSet = (iterable) => {
  const out = new Set();
  for (const x of iterable) out.add(foldDraftId(x));
  return out;
};
const getCanonicalChampId = (v) => {
  if (typeof v !== 'string') return null;
  if (CHAMP_MAP.has(v)) return v;
  const lower = v.toLowerCase();
  for (const c of CHAMPIONS) {
    if (c.id.toLowerCase() === lower) return c.id;
  }
  return null;
};
export const isCanonicalDraftChampId = (v) => {
  if (!isCleanDraftId(v)) return false;
  const canon = getCanonicalChampId(v);
  return !canon || canon === v;
};

export function seriesScore(series) {
  let wA = 0, wB = 0;
  const sBlue = series?.blueTeamId;
  const sRed = series?.redTeamId;
  if (sBlue && sRed && foldDraftId(sBlue) !== foldDraftId(sRed)) {
    for (const game of series.completedGames || []) {
      if (!game || game.valid === false) continue;
      if (game.winnerSide !== 'blue' && game.winnerSide !== 'red') continue;
      const gb = game.blueTeamId;
      const gr = game.redTeamId;
      if (!gb || !gr || foldDraftId(gb) === foldDraftId(gr)) continue;
      const exactPair = (gb === sBlue && gr === sRed) || (gb === sRed && gr === sBlue);
      if (!exactPair) continue;
      const id = game[game.winnerSide + 'TeamId'];
      if (id === sBlue) wA++;
      else if (id === sRed) wB++;
    }
  }
  const target = Math.floor(series.bestOf / 2) + 1;
  return { wA, wB, over: Math.max(wA, wB) >= target || (series.completedGames || []).length >= series.bestOf };
}

export function applyDraftAction(series, champId) {
  if (!series || !series.current || seriesScore(series).over) return { ok: false, reason: 'Series complete.' };
  if (series.current.stepIdx >= DRAFT_STEPS.length) return { ok: false, reason: 'Draft complete — lock game to advance.' };
  if (!Array.isArray(series.history)) return { ok: false, reason: 'Invalid draft history stack.' };
  if (!isValidDraftBoardState(series, series.current)) return { ok: false, reason: 'Current draft board failed legality validation.' };
  if (!isCleanDraftId(champId)) return { ok: false, reason: 'Invalid champion ID (leading/trailing or invisible/control chars rejected).' };
  if (!isCanonicalDraftChampId(champId)) {
    return { ok: false, reason: `Non-canonical champion ID alias rejected: ${champId} (use ${getCanonicalChampId(champId)}).` };
  }
  const step = DRAFT_STEPS[series.current.stepIdx];
  const unavail = getUnavailableInCurrentGame(series, step.side);
  if (unavail.has(champId) || toFoldedSet(unavail).has(foldDraftId(champId))) {
    return { ok: false, reason: `${champId} is banned, picked, or Fearless-locked.` };
  }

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
  if (!series || !series.current || seriesScore(series).over) return false;
  if (!Array.isArray(series.history) || !series.history.length) return false;
  if (series.future !== undefined && !Array.isArray(series.future)) return false;
  if (!validateHistoryStacks(series)) return false;
  if (!Array.isArray(series.future)) series.future = [];
  series.future.push(JSON.parse(JSON.stringify(series.current)));
  series.current = series.history.pop();
  return true;
}

export function redoDraftAction(series) {
  if (!series || !series.current || seriesScore(series).over) return false;
  if (!Array.isArray(series.future) || !series.future.length) return false;
  if (series.history !== undefined && !Array.isArray(series.history)) return false;
  if (!validateHistoryStacks(series)) return false;
  if (!Array.isArray(series.history)) series.history = [];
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
  if (!isValidDraftBoardState(series, series.current)) {
    return { ok: false, reason: 'Current draft board failed legality validation.' };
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
function hasVerifiedRoleEvidence(ch) {
  return Boolean(ch && ch.roleSource !== 'unknown' && Array.isArray(ch.roles) && ch.roles.some((r) => ROLES.includes(r)));
}

function getVerifiedRoles(ch) {
  return hasVerifiedRoleEvidence(ch) ? ch.roles.filter((r) => ROLES.includes(r)) : [];
}

function canAssignDistinctEligibleRoles(champList) {
  if (!champList.length) return true;
  const ordered = [...champList]
    .map((c) => getVerifiedRoles(c))
    .sort((a, b) => a.length - b.length);
  if (ordered.some((roles) => roles.length === 0)) return false;
  const used = new Set();
  const dfs = (idx) => {
    if (idx === ordered.length) return true;
    for (const r of ordered[idx]) {
      if (used.has(r)) continue;
      used.add(r);
      if (dfs(idx + 1)) return true;
      used.delete(r);
    }
    return false;
  };
  return dfs(0);
}

function getFeasibleOpenRoles(allyChamps) {
  if (!allyChamps.length || allyChamps.length >= ROLES.length) return [];
  if (!canAssignDistinctEligibleRoles(allyChamps)) return [];
  // Roles that can remain unfilled while every committed ally pick fits a distinct eligible role.
  const open = [];
  for (const candRole of ROLES) {
    const allowed = ROLES.filter((r) => r !== candRole);
    const restricted = allyChamps.map((c) => getVerifiedRoles(c).filter((r) => allowed.includes(r)));
    if (restricted.some((rs) => rs.length === 0)) continue;
    const ordered = restricted.sort((a, b) => a.length - b.length);
    const used = new Set();
    const dfs = (idx) => {
      if (idx === ordered.length) return true;
      for (const r of ordered[idx]) {
        if (used.has(r)) continue;
        used.add(r);
        if (dfs(idx + 1)) return true;
        used.delete(r);
      }
      return false;
    };
    if (allyChamps.length === ROLES.length - 1 && dfs(0)) open.push(candRole);
  }
  return open;
}

export function getDraftRecommendations(series, teamsById, limit = 8, liveContext = null) {
  if (seriesScore(series).over || series.current.stepIdx >= DRAFT_STEPS.length) return { step: null, recs: [] };
  const step = DRAFT_STEPS[series.current.stepIdx];
  const unavail = getUnavailableInCurrentGame(series, step.side);
  const unavailFolded = toFoldedSet(unavail);
  const allies = step.side === 'blue' ? series.current.bluePicks : series.current.redPicks;
  const enemies = step.side === 'blue' ? series.current.redPicks : series.current.bluePicks;
  const allyTeam = teamsById.get(step.side === 'blue' ? series.blueTeamId : series.redTeamId);
  const oppTeam = teamsById.get(step.side === 'blue' ? series.redTeamId : series.blueTeamId);

  const allyObjs = allies.map((id) => CHAMP_MAP.get(id));
  const allyHasUnknownEvidence = allyObjs.some((ch) => !hasVerifiedRoleEvidence(ch));
  const openRolesNow = !allyHasUnknownEvidence && allies.length === ROLES.length - 1
    ? getFeasibleOpenRoles(allyObjs)
    : [];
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
    if (unavail.has(c.id) || unavailFolded.has(foldDraftId(c.id))) continue;

    let score = 0;
    let roleFitStatus = null;
    const reasons = [];

    if (step.action === 'pick') {
      // Meta base
      const metaPts = c.metaTier === 'S' ? 22 : c.metaTier === 'A' ? 16 : 10;
      score += metaPts;
      // Exact eligible-role compatibility check (handles flex reassignment & unknown evidence honestly!)
      if (allyHasUnknownEvidence || !hasVerifiedRoleEvidence(c)) {
        roleFitStatus = 'unknown';
        reasons.push('Role eligibility unknown (N/A)');
      } else {
        const fitsWithAllies = canAssignDistinctEligibleRoles([...allyObjs, c]);
        const opensPrimary = !filledRoles.has(c.primaryRole);
        const opensSecondary = c.roles.some((r) => !filledRoles.has(r));
        if (!fitsWithAllies) {
          score -= 28;
          roleFitStatus = 'conflict';
          reasons.push(openRolesNow.length === 1 ? `Role conflict (single open slot: ${openRolesNow[0]})` : 'Role conflict');
        } else if (opensPrimary) {
          score += 26;
          roleFitStatus = 'primary';
          reasons.push(`Fills ${c.primaryRole}`);
        } else if (opensSecondary) {
          score += 14;
          roleFitStatus = 'flex';
          reasons.push('Flex role fill');
        } else {
          score += 14;
          roleFitStatus = 'flex-reassign';
          reasons.push('Flex reassignment fits 5 roles');
        }
      }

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
      const aDecided = aRec?.decidedGames ?? aRec?.games ?? 0;
      const aWr = aRec?.adjWinRate ?? aRec?.winRate ?? null;
      if (aRec && aDecided >= 2 && typeof aWr === 'number') {
        const wrBonus = Math.round((aWr - 50) * 0.25);
        score += Math.max(-8, Math.min(12, wrBonus));
        reasons.push(`Team ${aWr}% ${aRec.adjWinRate != null ? 'adj ' : ''}WR (${aDecided}g)`);
      }
      // Fearless lookahead denial bonus (denying opponent's thin role pool early in Bo5!)
      // Uses role-attributed `mainsByRole` when present so multi-role picks never leak across roles.
      if (series.mode !== 'standard' && oppComfort.has(c.id) && gamesLeft > 0) {
        const oppRoleSet = new Set();
        for (const p of oppTeam?.roster || []) {
          if (p?.mainsByRole && typeof p.mainsByRole === 'object') {
            for (const r of c.roles) for (const cid of p.mainsByRole[r] || []) oppRoleSet.add(cid);
          } else if (c.roles.includes(p?.role)) {
            for (const cid of p?.mains || []) oppRoleSet.add(cid);
          }
        }
        const oppRolePool = oppRoleSet.size || 6;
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
      const oDecided = oRec?.decidedGames ?? oRec?.games ?? 0;
      const oWr = oRec?.adjWinRate ?? oRec?.winRate ?? null;
      if (oRec && oDecided >= 2 && typeof oWr === 'number' && oWr >= 53) {
        score += Math.min(14, Math.round((oWr - 50) * 0.45));
        reasons.push(`Opp ${oWr}% ${oRec.adjWinRate != null ? 'adj ' : ''}WR (${oDecided}g${oRec.confidence ? `, ${oRec.confidence}` : ''})`);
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
      reasons: reasons.slice(0, 3),
      roleFitStatus,
      openRolesNow
    });
  }

  scored.sort((a, b) => (b.score - a.score) || a.champ.id.localeCompare(b.champ.id));
  return { step, recs: scored.slice(0, limit) };
}

/**
 * Validate structural & Fearless legality of a draft series (for #draft= hash & Vault load).
 * Preserves legal side swaps while rejecting slot-count mismatches, duplicate champs,
 * invalid/mismatched completed-game teams, and cross-game Fearless lock violations.
 */
export function inspectCompletedHistoryCompleteness(series) {
  const completed = Array.isArray(series?.completedGames) ? series.completedGames : [];
  let completeGames = 0;
  let partialGames = 0;
  let missingPicksTotal = 0;
  let missingBansTotal = 0;
  const perGame = completed.map((g, idx) => {
    const bp = Array.isArray(g?.bluePicks) ? g.bluePicks.length : 0;
    const rp = Array.isArray(g?.redPicks) ? g.redPicks.length : 0;
    const bb = Array.isArray(g?.blueBans) ? g.blueBans.length : 0;
    const rb = Array.isArray(g?.redBans) ? g.redBans.length : 0;
    const picks = bp + rp;
    const bans = bb + rb;
    const isComplete = bp === 5 && rp === 5 && bb === 5 && rb === 5;
    if (isComplete) completeGames++;
    else {
      partialGames++;
      missingPicksTotal += Math.max(0, 10 - picks);
      missingBansTotal += Math.max(0, 10 - bans);
    }
    return { gameNumber: g?.gameNumber ?? (idx + 1), picks, bans, isComplete };
  });
  const isPartial = partialGames > 0;
  const missingLocksWarning = isPartial && series?.mode !== 'standard';
  const summary = isPartial
    ? `Partial history (${partialGames}/${completed.length} game(s) incomplete — missing ${missingPicksTotal} pick(s) / ${missingBansTotal} ban(s) lock data).${missingLocksWarning ? ' Fearless lockouts are incomplete for simulation.' : ''}`
    : '';
  return {
    totalGames: completed.length,
    completeGames,
    partialGames,
    isPartial,
    missingPicksTotal,
    missingBansTotal,
    missingLocksWarning,
    perGame,
    summary
  };
}

/**
 * Validate draft-local identifiers strictly (rejects empty strings, leading/trailing spaces,
 * tabs, CR/LF, NBSP, zero-width/ZWNJ/ZWJ/bidi/word-joiner/BOM, and control chars while keeping
 * single internal ASCII spaces such as "Lee Sin" or "Jarvan IV").
 */
export const isCleanDraftId = (v) => (
  typeof v === 'string' &&
  v.length > 0 &&
  v.trim() === v &&
  !/[\u0000-\u001F\u007F-\u009F\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u180E\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\u3164\uFEFF]/.test(v)
);

export function isValidDraftBoardState(series, board) {
  if (!board || typeof board !== 'object' || Array.isArray(board)) return false;
  const isStrList = (a, max = 5) => Array.isArray(a) && a.length <= max && a.every(isCanonicalDraftChampId);
  if (!isStrList(board.blueBans) || !isStrList(board.redBans) || !isStrList(board.bluePicks) || !isStrList(board.redPicks)) return false;
  if (typeof board.stepIdx !== 'number' || !Number.isInteger(board.stepIdx) || board.stepIdx < 0 || board.stepIdx > DRAFT_STEPS.length) return false;
  const exp = { bb: 0, rb: 0, bp: 0, rp: 0 };
  for (let i = 0; i < board.stepIdx; i++) {
    const st = DRAFT_STEPS[i];
    if (st.side === 'blue' && st.action === 'ban') exp.bb++;
    else if (st.side === 'red' && st.action === 'ban') exp.rb++;
    else if (st.side === 'blue' && st.action === 'pick') exp.bp++;
    else exp.rp++;
  }
  if (board.blueBans.length !== exp.bb || board.redBans.length !== exp.rb || board.bluePicks.length !== exp.bp || board.redPicks.length !== exp.rp) return false;
  const all = [...board.blueBans, ...board.redBans, ...board.bluePicks, ...board.redPicks];
  if (hasCaseInsensitiveDupes(all)) return false;
  if (series && series.mode && series.mode !== 'standard' && Array.isArray(series.completedGames)) {
    const curBlueLocks = toFoldedSet(getLockedChampions(series, 'blue'));
    const curRedLocks = toFoldedSet(getLockedChampions(series, 'red'));
    if (board.bluePicks.some((x) => curBlueLocks.has(foldDraftId(x))) || board.redPicks.some((x) => curRedLocks.has(foldDraftId(x)))) return false;
    if ((series.mode === 'hard' || series.mode === 'ironman') && (board.blueBans.some((x) => curBlueLocks.has(foldDraftId(x))) || board.redBans.some((x) => curRedLocks.has(foldDraftId(x))))) return false;
  }
  return true;
}

const SLOT_KEYS = ['blueBans', 'redBans', 'bluePicks', 'redPicks'];
const stepSlotKey = (st) => st.action === 'ban'
  ? (st.side === 'blue' ? 'blueBans' : 'redBans')
  : (st.side === 'blue' ? 'bluePicks' : 'redPicks');
const sameExactArray = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function isValidSingleStepTransition(prev, next) {
  if (!prev || !next || !Number.isInteger(prev.stepIdx) || !Number.isInteger(next.stepIdx)) return false;
  if (prev.stepIdx < 0 || prev.stepIdx >= DRAFT_STEPS.length) return false;
  if (next.stepIdx !== prev.stepIdx + 1) return false;
  const activeKey = stepSlotKey(DRAFT_STEPS[prev.stepIdx]);
  for (const k of SLOT_KEYS) {
    const a = prev[k];
    const b = next[k];
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (k === activeKey) {
      if (b.length !== a.length + 1) return false;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
      }
    } else if (!sameExactArray(a, b)) {
      return false;
    }
  }
  return true;
}

export function validateHistoryStacks(series) {
  if (!series || typeof series !== 'object') return false;
  if (series.history !== undefined && !Array.isArray(series.history)) return false;
  if (series.future !== undefined && !Array.isArray(series.future)) return false;
  const hist = Array.isArray(series.history) ? series.history : [];
  const fut = Array.isArray(series.future) ? series.future : [];
  if (seriesScore(series).over) return hist.length === 0 && fut.length === 0;
  if (!isValidDraftBoardState(series, series.current)) return false;
  const curStep = series.current.stepIdx;
  if (hist.length > curStep || hist.length > DRAFT_STEPS.length) return false;
  if (fut.length > DRAFT_STEPS.length - curStep) return false;
  for (let i = 0; i < hist.length; i++) {
    if (!isValidDraftBoardState(series, hist[i])) return false;
    if (i > 0 && !isValidSingleStepTransition(hist[i - 1], hist[i])) return false;
  }
  if (hist.length > 0 && !isValidSingleStepTransition(hist[hist.length - 1], series.current)) return false;
  // future is LIFO: future[future.length - 1] is step current.stepIdx + 1, future[0] is furthest forward.
  for (let i = fut.length - 1; i >= 0; i--) {
    if (!isValidDraftBoardState(series, fut[i])) return false;
    const prev = i === fut.length - 1 ? series.current : fut[i + 1];
    if (!isValidSingleStepTransition(prev, fut[i])) return false;
  }
  return true;
}

export function validateSeriesIntegrity(series) {
  if (!series || typeof series !== 'object' || !series.current || !Array.isArray(series.completedGames)) return false;
  if (!FEARLESS_MODES.some((m) => m.id === series.mode)) return false;
  const isExactInt = (v) => typeof v === 'number' && Number.isInteger(v);
  const bo = series.bestOf;
  if (!isExactInt(bo) || ![1, 3, 5].includes(bo)) return false;
  if (!isCleanDraftId(series.blueTeamId) || !isCleanDraftId(series.redTeamId) || foldDraftId(series.blueTeamId) === foldDraftId(series.redTeamId)) return false;
  const gn = series.gameNumber;
  if (!isExactInt(gn) || gn < 1 || gn > bo) return false;
  if (series.completedGames.length > bo) return false;

  const isStrList = (a, max = 5) => Array.isArray(a) && a.length <= max && a.every(isCanonicalDraftChampId);
  const sameArr = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const c = series.current;
  if (!isValidDraftBoardState(null, c)) return false;

  const target = Math.floor(bo / 2) + 1;
  let winsBlueAnchor = 0;
  let winsRedAnchor = 0;
  const priorGames = [];
  for (let idx = 0; idx < series.completedGames.length; idx++) {
    // Reject extra games recorded after the series had already closed early
    if (winsBlueAnchor >= target || winsRedAnchor >= target) return false;
    const g = series.completedGames[idx];
    if (!g || typeof g !== 'object' || g.valid === false) return false;
    if (!isStrList(g.blueBans) || !isStrList(g.redBans) || !isStrList(g.bluePicks) || !isStrList(g.redPicks)) return false;
    // Reject phantom wins with empty picks on either side (preserves compatible partial histories with >=1 pick per side, e.g. Azir/Ahri)
    if (g.bluePicks.length === 0 || g.redPicks.length === 0) return false;
    if (!isCleanDraftId(g.blueTeamId) || !isCleanDraftId(g.redTeamId) || foldDraftId(g.blueTeamId) === foldDraftId(g.redTeamId)) return false;
    const exactPair = (g.blueTeamId === series.blueTeamId && g.redTeamId === series.redTeamId) || (g.blueTeamId === series.redTeamId && g.redTeamId === series.blueTeamId);
    if (!exactPair) return false;
    if (g.winnerSide !== 'blue' && g.winnerSide !== 'red') return false;
    // Strict contiguous game order: 1, 2, ..., completedGames.length
    if (!isExactInt(g.gameNumber) || g.gameNumber !== idx + 1) return false;
    const gAll = [...g.blueBans, ...g.redBans, ...g.bluePicks, ...g.redPicks];
    if (hasCaseInsensitiveDupes(gAll)) return false;
    if (series.mode !== 'standard') {
      const priorView = { mode: series.mode, blueTeamId: g.blueTeamId, redTeamId: g.redTeamId, completedGames: priorGames };
      const bLock = toFoldedSet(getLockedChampions(priorView, 'blue'));
      const rLock = toFoldedSet(getLockedChampions(priorView, 'red'));
      if (g.bluePicks.some((x) => bLock.has(foldDraftId(x))) || g.redPicks.some((x) => rLock.has(foldDraftId(x)))) return false;
      if ((series.mode === 'hard' || series.mode === 'ironman') && (g.blueBans.some((x) => bLock.has(foldDraftId(x))) || g.redBans.some((x) => rLock.has(foldDraftId(x))))) return false;
    }
    const winnerId = g[g.winnerSide + 'TeamId'];
    if (winnerId === series.blueTeamId) winsBlueAnchor++;
    else if (winnerId === series.redTeamId) winsRedAnchor++;
    priorGames.push(g);
  }

  const seriesClosed = Math.max(winsBlueAnchor, winsRedAnchor) >= target || series.completedGames.length >= bo;
  if (seriesClosed) {
    // Closed series keeps the final completed game board visible in `current` (must match identically)
    if (series.completedGames.length !== gn) return false;
    const lastG = series.completedGames[series.completedGames.length - 1];
    if (!lastG || c.stepIdx !== DRAFT_STEPS.length) return false;
    if (series.blueTeamId !== lastG.blueTeamId || series.redTeamId !== lastG.redTeamId) return false;
    if (!sameArr(c.blueBans, lastG.blueBans) || !sameArr(c.redBans, lastG.redBans)) return false;
    if (!sameArr(c.bluePicks, lastG.bluePicks) || !sameArr(c.redPicks, lastG.redPicks)) return false;
    return true;
  }

  // Active series in progress: gameNumber must immediately follow completedGames (no empty skipped games)
  if (series.completedGames.length !== gn - 1) return false;

  // Active game must also obey Fearless locks from completedGames
  if (!isValidDraftBoardState(series, c)) return false;
  return true;
}
