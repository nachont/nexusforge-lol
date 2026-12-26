/**
 * Fearless Pool Collapse & Exact Bipartite Role Matching Engine (v6).
 *
 * Guarantees:
 *  - ZERO double-counting: every eligible champion is assigned to AT MOST ONE role.
 *  - Exact maximum-cardinality & balanced full-roster coverage via Kuhn's augmenting-path
 *    bipartite matching (strictly optimal — never trapped by greedy tie-breaking!).
 *  - Side-aware Soft Fearless lockout resolution (`getLockedChampions(series, teamSide)`).
 *  - Explicit heuristic depletion assumptions (NEVER disguised as empirical evidence!).
 *
 * Preserves full backward-compatible API for `analyzePoolPressure` and `evaluatePickPoolImpact`.
 */
import { CHAMPIONS, CHAMP_MAP, ROLES } from '../data/champions.js';
import { getLockedChampions } from './fearless-engine.js';

/**
 * Planning assumptions for cross-game Fearless champion depletion.
 * Explicitly marked `empiricallyValidated: false` until calibrated on authorized match history.
 */
export const DEFAULT_DEPLETION_ASSUMPTIONS = {
  source: 'heuristic-assumption',
  empiricallyValidated: false,
  note: 'Unvalidated planning priors; override via options.depletionRates when empirical rates are available.',
  byMode: {
    standard: { viableBurnPerGame: 0, comfortBurnPerGame: 0, rationale: 'Standard Draft resets champion pool every game.' },
    soft: { viableBurnPerGame: 1.0, comfortBurnPerGame: 1.0, rationale: 'Heuristic: only own team picks (~1/role/game) lock out.' },
    hard: { viableBurnPerGame: 1.7, comfortBurnPerGame: 1.3, rationale: 'Heuristic: both teams lock 1 pick/role/game minus role-flex/off-meta variance.' },
    ironman: { viableBurnPerGame: 2.5, comfortBurnPerGame: 1.8, rationale: 'Heuristic: both teams picks and bans lock permanently across series.' }
  },
  riskThresholds: {
    highViableMax: 2,
    highComfortMax: 1,
    moderateViableMax: 4,
    moderateComfortMax: 2
  }
};

function getDepletionConfig(mode, overrides = null) {
  const safeMode = mode && mode in DEFAULT_DEPLETION_ASSUMPTIONS.byMode ? mode : 'hard';
  const base = DEFAULT_DEPLETION_ASSUMPTIONS.byMode[safeMode];
  const hasOverride = Boolean(overrides && typeof overrides === 'object');
  const viableBurnPerGame = hasOverride && Number.isFinite(overrides.viableBurnPerGame)
    ? Math.max(0, overrides.viableBurnPerGame)
    : base.viableBurnPerGame;
  const comfortBurnPerGame = hasOverride && Number.isFinite(overrides.comfortBurnPerGame)
    ? Math.max(0, overrides.comfortBurnPerGame)
    : base.comfortBurnPerGame;
  return {
    mode: safeMode,
    viableBurnPerGame,
    comfortBurnPerGame,
    rationale: hasOverride ? 'Caller-supplied depletion override.' : base.rationale,
    source: hasOverride && overrides.source ? String(overrides.source) : DEFAULT_DEPLETION_ASSUMPTIONS.source,
    empiricallyValidated: Boolean(hasOverride && overrides.empiricallyValidated === true),
    matchingMethod: 'kuhn-bipartite-exact'
  };
}

function getTeamSide(series, teamObj) {
  if (!series || !teamObj?.id) return null;
  if (teamObj.id === series.blueTeamId) return 'blue';
  if (teamObj.id === series.redTeamId) return 'red';
  return null;
}

/**
 * Exact Kuhn augmenting-path bipartite matching on champion-to-role-slots.
 * Supports expanding role capacities round-by-round WITHOUT freezing prior flex choices:
 *  - Round `k` adds 1 fresh slot per role (`role#k`) and augments using Kuhn's algorithm.
 *  - `exactFullRosters` = largest `k` where ALL `roles.length * k` slots are simultaneously matched.
 *  - Continues augmenting partial rounds until no further champion can match ANY valid role slot,
 *    ensuring balanced non-double-counted distribution of ALL assignable champions!
 *
 * Pure & deterministic: sorts champions by `(eligibleRoles.length, id)` and roles in fixed order.
 */
export function solveExactRoleCoverage(champList, roles = ROLES) {
  const validRoles = [...new Set((roles || ROLES).filter(Boolean))];
  const roleSet = new Set(validRoles);

  // Deduplicate champions by id and normalize eligible role list deterministically.
  const byId = new Map();
  for (const ch of champList || []) {
    if (!ch?.id || byId.has(ch.id)) continue;
    const eligible = [...new Set((ch.roles || []).filter((r) => roleSet.has(r)))].sort(
      (a, b) => validRoles.indexOf(a) - validRoles.indexOf(b)
    );
    if (!eligible.length) continue;
    byId.set(ch.id, { id: String(ch.id), eligible });
  }

  const champs = [...byId.values()].sort(
    (a, b) => (a.eligible.length - b.eligible.length) || a.id.localeCompare(b.id)
  );
  const champById = new Map(champs.map((c) => [c.id, c]));

  // slots[sIdx] = { role, round, matchedChampId }
  const slots = [];
  const slotsByRole = Object.fromEntries(validRoles.map((r) => [r, []]));
  const champToSlot = new Map(); // champId -> sIdx

  // Augmenting path starting from a specific slot index (tries to assign a champion to `slotIdx`,
  // reassigning existing matched champions to alternate eligible slots if needed).
  function tryAugmentSlot(slotIdx, visitedChamps) {
    const role = slots[slotIdx].role;
    for (const ch of champs) {
      if (visitedChamps.has(ch.id)) continue;
      if (!ch.eligible.includes(role)) continue;
      visitedChamps.add(ch.id);

      const prevSlot = champToSlot.get(ch.id);
      if (prevSlot === undefined || tryAugmentSlot(prevSlot, visitedChamps)) {
        if (prevSlot !== undefined && slots[prevSlot].matchedChampId === ch.id) {
          slots[prevSlot].matchedChampId = null;
        }
        champToSlot.set(ch.id, slotIdx);
        slots[slotIdx].matchedChampId = ch.id;
        return true;
      }
    }
    return false;
  }

  let exactFullRosters = 0;
  let fullPhaseOpen = validRoles.length > 0 && champs.length > 0;
  let round = 0;
  const maxRounds = champs.length + 1;

  // Count how many distinct roles actually contain at least 1 candidate before expanding.
  while (round < maxRounds && champToSlot.size < champs.length) {
    round++;
    let addedMatches = 0;
    let roundSlotsFilled = 0;

    for (const role of validRoles) {
      const sIdx = slots.length;
      slots.push({ role, round, matchedChampId: null });
      slotsByRole[role].push(sIdx);
      if (tryAugmentSlot(sIdx, new Set())) {
        addedMatches++;
        roundSlotsFilled++;
      }
    }

    if (fullPhaseOpen && roundSlotsFilled === validRoles.length) {
      exactFullRosters = round;
    } else {
      fullPhaseOpen = false;
    }

    // Stop once an entire round yields zero augmenting paths (exact maximum reached!).
    if (addedMatches === 0) break;
  }

  // Build unique per-role assignments & identify exact bottleneck roles for roster `exactFullRosters + 1`.
  const assignedByRole = Object.fromEntries(validRoles.map((r) => [r, []]));
  const unmatchedChampIds = [];
  for (const ch of champs) {
    const sIdx = champToSlot.get(ch.id);
    if (sIdx === undefined) {
      unmatchedChampIds.push(ch.id);
    } else {
      assignedByRole[slots[sIdx].role].push(ch.id);
    }
  }
  for (const r of validRoles) assignedByRole[r].sort();

  const counts = Object.fromEntries(validRoles.map((r) => [r, assignedByRole[r].length]));
  const minCount = validRoles.length ? Math.min(...validRoles.map((r) => counts[r])) : 0;
  const bottleneckRoles = validRoles.filter((r) => counts[r] === minCount);

  return {
    method: 'kuhn-bipartite-exact',
    totalEligibleChamps: champs.length,
    totalAssigned: champToSlot.size,
    unmatchedCount: unmatchedChampIds.length,
    unmatchedChampIds,
    exactFullRosters,
    minRoleCount: minCount,
    bottleneckRoles,
    assignedByRole,
    counts,
    // Helper assertion metadata verifying zero double-counting invariant
    uniqueAssignedValid: champToSlot.size === validRoles.reduce((sum, r) => sum + assignedByRole[r].length, 0),
    allEligibleValid: [...champToSlot.entries()].every(([cid, sIdx]) => champById.get(cid).eligible.includes(slots[sIdx].role))
  };
}

/**
 * Exact single-roster maximum cardinality matching:
 * returns largest subset of `roles` simultaneously fillable by distinct champions (0..roles.length).
 */
export function maxSingleRosterMatching(champList, roles = ROLES) {
  const validRoles = [...new Set((roles || ROLES).filter(Boolean))];
  const roleSet = new Set(validRoles);
  const byId = new Map();
  for (const ch of champList || []) {
    if (!ch?.id || byId.has(ch.id)) continue;
    const eligible = [...new Set((ch.roles || []).filter((r) => roleSet.has(r)))].sort(
      (a, b) => validRoles.indexOf(a) - validRoles.indexOf(b)
    );
    if (!eligible.length) continue;
    byId.set(ch.id, { id: String(ch.id), eligible });
  }
  const champs = [...byId.values()].sort(
    (a, b) => (a.eligible.length - b.eligible.length) || a.id.localeCompare(b.id)
  );
  const roleOwner = new Map(); // role -> champId

  function augment(champ, visitedRoles) {
    for (const role of champ.eligible) {
      if (visitedRoles.has(role)) continue;
      visitedRoles.add(role);
      const ownerId = roleOwner.get(role);
      if (!ownerId || augment(byId.get(ownerId), visitedRoles)) {
        roleOwner.set(role, champ.id);
        return true;
      }
    }
    return false;
  }

  for (const ch of champs) augment(ch, new Set());
  const assignment = Object.fromEntries([...roleOwner.entries()].sort((a, b) => validRoles.indexOf(a[0]) - validRoles.indexOf(b[0])));
  return {
    method: 'kuhn-bipartite-exact',
    size: roleOwner.size,
    complete: roleOwner.size === validRoles.length,
    assignment
  };
}

/**
 * Compute maximum feasible role coverage without double-counting flex champs.
 * Returns per-role effective viable counts, exact full-roster counts, and projected Game 5 pressure!
 */
export function analyzePoolPressure(series, teamObj, hypotheticalPick = null, options = {}) {
  const roles = options.roles || ROLES;
  const catalog = options.champions || CHAMPIONS;
  const teamSide = getTeamSide(series, teamObj);
  const locked = getLockedChampions(series, teamSide);
  const usedNow = new Set([
    ...(series?.current?.blueBans || []),
    ...(series?.current?.redBans || []),
    ...(series?.current?.bluePicks || []),
    ...(series?.current?.redPicks || [])
  ]);
  if (hypotheticalPick) usedNow.add(hypotheticalPick);

  const gamesRemaining = Math.max(0, (series?.bestOf || 5) - (series?.gameNumber || 1));
  const depletion = getDepletionConfig(series?.mode, options.depletionRates);
  const thresholds = DEFAULT_DEPLETION_ASSUMPTIONS.riskThresholds;

  const rosterByRole = Object.fromEntries(
    (teamObj?.roster || []).map((p) => [p.role, [...new Set(p.mains || [])]])
  );

  // Meta S/A available champions -> exact Kuhn balanced bipartite matching (zero double-counting!)
  const allAvailMeta = catalog.filter(
    (c) => (c.metaTier === 'S' || c.metaTier === 'A') && !locked.has(c.id) && !usedNow.has(c.id)
  );
  const metaCoverage = solveExactRoleCoverage(allAvailMeta, roles);

  // Exclusive single-role viable champion count per role (cannot be flexed elsewhere)
  const exclusiveByRole = Object.fromEntries(roles.map((r) => [r, 0]));
  for (const ch of allAvailMeta) {
    const elig = (ch.roles || []).filter((r) => roles.includes(r));
    if (elig.length === 1) exclusiveByRole[elig[0]]++;
  }

  // Player-specific comfort union -> exact Kuhn matching WITHOUT double-counting shared flex mains!
  const comfortEligibility = new Map();
  for (const r of roles) {
    for (const cid of rosterByRole[r] || []) {
      if (locked.has(cid) || usedNow.has(cid)) continue;
      if (!comfortEligibility.has(cid)) comfortEligibility.set(cid, new Set());
      comfortEligibility.get(cid).add(r);
    }
  }
  const comfortChamps = [...comfortEligibility.entries()].map(([id, rSet]) => ({ id, roles: [...rSet] }));
  const comfortCoverage = solveExactRoleCoverage(comfortChamps, roles);

  const projectedBurn = Math.round(gamesRemaining * depletion.viableBurnPerGame);
  const projectedComfortBurn = gamesRemaining * depletion.comfortBurnPerGame;

  return roles.map((role) => {
    const currentViable = metaCoverage.counts[role] ?? 0;
    const comfortLeft = (rosterByRole[role] || []).filter((cid) => !locked.has(cid) && !usedNow.has(cid)).length;
    const comfortAssigned = comfortCoverage.counts[role] ?? 0;
    const projectedG5Comfort = Math.max(0, comfortAssigned - projectedComfortBurn);
    const projectedG5Viable = Math.max(0, currentViable - projectedBurn);

    const risk = (projectedG5Viable <= thresholds.highViableMax || projectedG5Comfort <= thresholds.highComfortMax)
      ? 'HIGH'
      : (projectedG5Viable <= thresholds.moderateViableMax || projectedG5Comfort <= thresholds.moderateComfortMax)
        ? 'MODERATE'
        : 'LOW';

    return {
      role,
      currentViable,
      comfortLeft,
      comfortAssigned,
      exclusiveCount: exclusiveByRole[role] ?? 0,
      projectedG5Viable,
      projectedG5Comfort: Number(projectedG5Comfort.toFixed(1)),
      gamesRemaining,
      risk,
      exactFullRosters: metaCoverage.exactFullRosters,
      exactComfortFullRosters: comfortCoverage.exactFullRosters,
      feasibleNow: metaCoverage.exactFullRosters >= 1,
      isBottleneck: metaCoverage.bottleneckRoles.includes(role),
      assignedChamps: metaCoverage.assignedByRole[role] || [],
      assumptions: {
        ...depletion,
        totalViableBurnAssumed: projectedBurn,
        totalComfortBurnAssumed: Number(projectedComfortBurn.toFixed(1)),
        thresholds: { ...thresholds },
        comfortFlexOverlapDetected: comfortLeft !== comfortAssigned
      }
    };
  });
}

/**
 * Compute exact delta caused by picking `champId` right now ("After selecting Varus: 10 -> 9").
 */
export function evaluatePickPoolImpact(series, teamObj, champId, options = {}) {
  const before = analyzePoolPressure(series, teamObj, null, options);
  const after = analyzePoolPressure(series, teamObj, champId, options);
  const catalogMap = options.champions ? new Map(options.champions.map((c) => [c.id, c])) : CHAMP_MAP;
  const ch = catalogMap.get(champId);
  const primaryRole = ch?.primaryRole || ch?.roles?.[0] || 'MID';
  const bRole = before.find((r) => r.role === primaryRole) || before[0];
  const aRole = after.find((r) => r.role === primaryRole) || after[0];
  const roleDeltas = rolesOrDefault(before, after);
  return {
    champId,
    name: ch?.name || champId,
    role: primaryRole,
    currentViable: bRole?.currentViable ?? 0,
    afterPickViable: aRole?.currentViable ?? 0,
    projectedG5Viable: aRole?.projectedG5Viable ?? 0,
    comfortBefore: bRole?.comfortLeft ?? 0,
    comfortAfter: aRole?.comfortLeft ?? 0,
    risk: aRole?.risk || 'LOW',
    allRolesAfter: after,
    roleDeltas,
    fullRostersBefore: bRole?.exactFullRosters ?? 0,
    fullRostersAfter: aRole?.exactFullRosters ?? 0,
    comfortFullRostersBefore: bRole?.exactComfortFullRosters ?? 0,
    comfortFullRostersAfter: aRole?.exactComfortFullRosters ?? 0,
    matchingMethod: 'kuhn-bipartite-exact',
    assumptions: aRole?.assumptions || null
  };
}

function rolesOrDefault(before, after) {
  const afterByRole = new Map(after.map((r) => [r.role, r]));
  const deltas = [];
  for (const b of before) {
    const a = afterByRole.get(b.role);
    const viableDelta = (a?.currentViable ?? 0) - b.currentViable;
    const comfortDelta = (a?.comfortAssigned ?? 0) - b.comfortAssigned;
    if (viableDelta !== 0 || comfortDelta !== 0) {
      deltas.push({ role: b.role, viableDelta, comfortDelta });
    }
  }
  return deltas;
}
