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
import { getLockedChampions, evaluateNextGameCarryover } from './fearless-engine.js';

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
  const lockedFolded = new Set([...locked].map((x) => String(x).toLowerCase()));
  const usedNow = new Set([
    ...(series?.current?.blueBans || []),
    ...(series?.current?.redBans || []),
    ...(series?.current?.bluePicks || []),
    ...(series?.current?.redPicks || [])
  ].map((x) => String(x).toLowerCase()));
  if (hypotheticalPick) usedNow.add(String(hypotheticalPick).toLowerCase());
  const isBlocked = (cid) => {
    const k = String(cid).toLowerCase();
    return lockedFolded.has(k) || usedNow.has(k);
  };

  const gamesRemaining = Math.max(0, (series?.bestOf || 5) - (series?.gameNumber || 1));
  const depletion = getDepletionConfig(series?.mode, options.depletionRates);
  const thresholds = DEFAULT_DEPLETION_ASSUMPTIONS.riskThresholds;

  // Build per-role comfort pools strictly from role-attributed observations (`mainsByRole` when present)
  // so a multi-role player's MID pick is NEVER attributed to TOP comfort (or vice versa)!
  const rosterByRole = Object.fromEntries(roles.map((r) => [r, []]));
  const rosterRoleSets = Object.fromEntries(roles.map((r) => [r, new Set()]));
  for (const p of teamObj?.roster || []) {
    if (p?.mainsByRole && typeof p.mainsByRole === 'object') {
      for (const r of roles) {
        for (const cid of p.mainsByRole[r] || []) {
          if (cid && !rosterRoleSets[r].has(cid)) {
            rosterRoleSets[r].add(cid);
            rosterByRole[r].push(cid);
          }
        }
      }
    } else if (p?.role && roles.includes(p.role)) {
      for (const cid of p.mains || []) {
        if (cid && !rosterRoleSets[p.role].has(cid)) {
          rosterRoleSets[p.role].add(cid);
          rosterByRole[p.role].push(cid);
        }
      }
    }
  }

  // Meta S/A available champions -> exact Kuhn balanced bipartite matching (zero double-counting!)
  const allAvailMeta = catalog.filter(
    (c) => (c.metaTier === 'S' || c.metaTier === 'A') && !isBlocked(c.id)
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
      if (isBlocked(cid)) continue;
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
    const comfortLeft = (rosterByRole[role] || []).filter((cid) => !isBlocked(cid)).length;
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

function canonicalizeRoles(roles) {
  const rank = (r) => {
    const idx = ROLES.indexOf(r);
    return idx >= 0 ? idx : 1000;
  };
  return [...new Set((roles || ROLES).filter(Boolean))].sort((a, b) => (rank(a) - rank(b)) || String(a).localeCompare(String(b)));
}

/**
 * Exact inclusion-minimal Hall deficient subsets for capacity `targetPerRole` per role:
 * returns every minimal non-empty role subset S with |N(S)| < targetPerRole * |S|.
 * Strictly invariant to champion and role array order.
 */
export function findMinimalHallDeficitSubsets(champList, roles = ROLES, targetPerRole = 1) {
  const validRoles = canonicalizeRoles(roles);
  const k = Math.max(1, Math.trunc(Number(targetPerRole) || 1));
  const m = validRoles.length;
  if (!m) return [];

  const roleSet = new Set(validRoles);
  const byId = new Map();
  for (const ch of champList || []) {
    if (!ch?.id) continue;
    const id = String(ch.id);
    if (byId.has(id)) continue;
    const eligible = canonicalizeRoles((ch.roles || []).filter((r) => roleSet.has(r)));
    if (!eligible.length) continue;
    byId.set(id, { id, name: ch.name || id, eligible });
  }
  const champs = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  const roleMasks = new Map(validRoles.map((r, i) => [r, 1 << i]));
  const champMasks = champs.map((c) => ({
    ...c,
    mask: c.eligible.reduce((acc, r) => acc | (roleMasks.get(r) || 0), 0)
  }));

  if (m > 12) return []; // Safety bound (LoL uses 5 roles -> 31 subsets).

  const candidates = [];
  const totalMasks = 1 << m;
  for (let mask = 1; mask < totalMasks; mask++) {
    let size = 0;
    for (let i = 0; i < m; i++) if (mask & (1 << i)) size++;
    const required = k * size;
    let count = 0;
    for (const c of champMasks) if (c.mask & mask) count++;
    if (count < required) {
      const subRoles = [];
      for (let i = 0; i < m; i++) if (mask & (1 << i)) subRoles.push(validRoles[i]);
      candidates.push({ mask, size, count, required, subRoles });
    }
  }
  candidates.sort((a, b) => a.size - b.size || a.subRoles.join('+').localeCompare(b.subRoles.join('+')));

  const minimal = [];
  for (const cand of candidates) {
    if (minimal.some((prev) => (prev.mask & cand.mask) === prev.mask)) continue;
    minimal.push(cand);
  }

  return minimal.map((w) => {
    const matched = champMasks.filter((c) => c.mask & w.mask);
    const sharedChamps = matched
      .map((c) => {
        const rolesInSub = w.subRoles.filter((r) => c.eligible.includes(r));
        return { id: c.id, name: c.name, roles: rolesInSub };
      })
      .filter((c) => c.roles.length >= 2)
      .sort((a, b) => b.roles.length - a.roles.length || a.id.localeCompare(b.id));
    return {
      roles: w.subRoles,
      candidateIds: matched.map((c) => c.id),
      candidateNames: matched.map((c) => c.name),
      candidateCount: w.count,
      requiredCount: w.required,
      deficit: w.required - w.count,
      sharedChamps
    };
  });
}

function formatHallWitness(w) {
  const rTxt = w.roles.join('+');
  const poolTxt = w.sharedChamps.length
    ? `share ${w.sharedChamps.slice(0, 4).map((c) => c.name).join(', ')}`
    : w.candidateNames.length
      ? `only ${w.candidateNames.slice(0, 4).join(', ')}`
      : '0 eligible candidates';
  return `${rTxt} ${poolTxt} (${w.candidateCount} candidate${w.candidateCount === 1 ? '' : 's'} for ${w.requiredCount} slot${w.requiredCount === 1 ? '' : 's'})`;
}

/**
 * Exact completion check for a side's ALREADY-COMMITTED picks + remaining legal pool.
 * Leaves flex picks reassignable across all their eligible roles:
 * tries every distinct injection of `ownPickObjs` into `validRoles` and checks
 * `maxSingleRosterMatching(remainingPool, unfilledRoles)` so we NEVER claim
 * a 5-role draft is completable when fixed picks collide (e.g. 2 MID-only picks!).
 */
function findMinimalFixedPickConflict(ownPickObjs) {
  const n = ownPickObjs.length;
  if (n < 2 || n > 10) return null;
  const sorted = [...ownPickObjs].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const totalMasks = 1 << n;
  const candidates = [];
  for (let mask = 1; mask < totalMasks; mask++) {
    const picks = [];
    const roleUnion = new Set();
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) {
        picks.push(sorted[i]);
        for (const r of sorted[i].roles) roleUnion.add(r);
      }
    }
    if (roleUnion.size < picks.length) {
      candidates.push({ picks, roles: canonicalizeRoles([...roleUnion]) });
    }
  }
  candidates.sort((a, b) =>
    a.picks.length - b.picks.length ||
    a.roles.length - b.roles.length ||
    a.roles.join('+').localeCompare(b.roles.join('+')) ||
    a.picks.map((p) => String(p.id)).join(',').localeCompare(b.picks.map((p) => String(p.id)).join(','))
  );
  return candidates[0] || null;
}

function solveCurrentComposition(ownPickObjs, remainingPool, validRoles) {
  if (!ownPickObjs.length) {
    const base = maxSingleRosterMatching(remainingPool, validRoles);
    return {
      complete: base.complete,
      size: base.size,
      ownPickConflict: false,
      ownPicksMatched: 0,
      ownPicksTotal: 0,
      assignment: base.assignment
    };
  }
  const ownMatch = maxSingleRosterMatching(ownPickObjs, validRoles);
  if (ownMatch.size < ownPickObjs.length) {
    return {
      complete: false,
      size: ownMatch.size,
      ownPickConflict: true,
      ownPicksMatched: ownMatch.size,
      ownPicksTotal: ownPickObjs.length,
      assignment: ownMatch.assignment
    };
  }
  // Sort most-constrained fixed picks first for fast exact backtracking (<=5 picks!).
  const ordered = [...ownPickObjs].sort((a, b) => a.roles.length - b.roles.length || String(a.id).localeCompare(String(b.id)));
  const usedRoles = new Set();
  const fixedAssign = {};
  let best = null;

  function dfs(idx) {
    if (best?.complete) return;
    if (idx === ordered.length) {
      const remRoles = validRoles.filter((r) => !usedRoles.has(r));
      const remMatch = maxSingleRosterMatching(remainingPool, remRoles);
      const totalSize = ordered.length + remMatch.size;
      const merged = { ...fixedAssign, ...remMatch.assignment };
      if (!best || totalSize > best.size) {
        best = {
          complete: totalSize === validRoles.length,
          size: totalSize,
          ownPickConflict: false,
          ownPicksMatched: ordered.length,
          ownPicksTotal: ordered.length,
          assignment: merged
        };
      }
      return;
    }
    const ch = ordered[idx];
    for (const r of ch.roles) {
      if (usedRoles.has(r)) continue;
      usedRoles.add(r);
      fixedAssign[r] = String(ch.id);
      dfs(idx + 1);
      delete fixedAssign[r];
      usedRoles.delete(r);
      if (best?.complete) return;
    }
  }
  dfs(0);
  return best || {
    complete: false,
    size: ownMatch.size,
    ownPickConflict: false,
    ownPicksMatched: ownMatch.size,
    ownPicksTotal: ownPickObjs.length,
    assignment: ownMatch.assignment
  };
}

export function analyzeSimultaneousRoleCoverage(series, teamObj, hypotheticalChamp = null, options = {}) {
  const validRoles = canonicalizeRoles(options.roles || ROLES);
  const catalog = Array.isArray(options.champions) ? options.champions : CHAMPIONS;
  const metaTiersOnly = options.metaTiersOnly !== false;
  const hypotheticalAction = options.hypotheticalAction === 'pick' || options.hypotheticalAction === 'ban' ? options.hypotheticalAction : null;
  const teamSide = options.side || getTeamSide(series, teamObj);
  const roleSet = new Set(validRoles);

  const validCatalog = catalog.filter((c) => c && typeof c === 'object' && c.id);
  const unknownEligibilityCount = validCatalog.filter(
    (c) => c.roleSource === 'unknown' || !Array.isArray(c.roles) || !c.roles.some((r) => roleSet.has(r))
  ).length;
  const evidenced = validCatalog.filter(
    (c) => c.roleSource !== 'unknown' && Array.isArray(c.roles) && c.roles.some((r) => roleSet.has(r))
  );
  const evidencedByFoldedId = new Map(evidenced.map((c) => [String(c.id).toLowerCase(), {
    id: String(c.id),
    name: c.name || String(c.id),
    metaTier: c.metaTier,
    roles: canonicalizeRoles(c.roles.filter((r) => roleSet.has(r)))
  }]));

  if (!validRoles.length || !evidenced.length) {
    return {
      available: false,
      status: 'INSUFFICIENT_DATA',
      cause: 'no-evidence',
      compositionStatus: 'INSUFFICIENT_DATA',
      compositionCause: 'no-evidence',
      reserveStatus: 'INSUFFICIENT_DATA',
      reserveCause: 'no-evidence',
      reserveBottleneckRoles: [...validRoles],
      conflictPicks: [],
      conflictRoles: [],
      teamId: teamObj?.id ?? null,
      side: teamSide,
      unknownEligibilityCount,
      rolesWithoutEvidence: [...validRoles],
      rolesWithoutMetaTier: [],
      naivePerRoleCounts: {},
      disjointPerRoleCounts: {},
      overestimatedRoles: [],
      overestimatedByNaive: false,
      prohibitedByRole: {},
      singleRoster: { method: 'kuhn-bipartite-exact', size: 0, complete: false, assignment: {} },
      currentComposition: { available: false, complete: false, size: 0, ownPickConflict: false, missingEvidencePickIds: [], assignment: {} },
      exactFullRosters: 0,
      singleRosterDeficits: [],
      singleRosterBottleneckRoles: [...validRoles],
      nextLineupDeficits: [],
      nextLineupBottleneckRoles: [...validRoles],
      bottleneckRoles: [...validRoles],
      sharedReplacements: [],
      scope: { metaTiersOnly, tiersChecked: metaTiersOnly ? ['S', 'A'] : 'ALL', allTiersLegalComplete: false, allTiersLegalSize: 0, lowerTierFallbackAvailable: false, lowerTierFallbackIds: [], doesNotBlockDraft: true, doesNotGuaranteeNextGameLock: true },
      temporalScope: { confirmedFearlessLockedCount: 0, currentGameBansCount: 0, currentGamePicksCount: 0, activePicksAlreadyAssigned: { blue: [], red: [] }, hypothetical: null },
      summary: 'N/A — insufficient verified role-eligibility data.'
    };
  }

  const universe = evidenced.filter((c) => !metaTiersOnly || c.metaTier === 'S' || c.metaTier === 'A');
  const locked = getLockedChampions(series, teamSide);
  const lockedFolded = new Set([...locked].map((x) => String(x).toLowerCase()));
  const curBans = [...(series?.current?.blueBans || []), ...(series?.current?.redBans || [])];
  const curBluePicks = [...(series?.current?.bluePicks || [])];
  const curRedPicks = [...(series?.current?.redPicks || [])];
  const curPicks = [...curBluePicks, ...curRedPicks];
  const usedNow = new Set([...curBans, ...curPicks].map((x) => String(x).toLowerCase()));
  const hypoFolded = hypotheticalChamp ? String(hypotheticalChamp).toLowerCase() : null;
  const alreadyAssignedInCurrentGame = Boolean(hypoFolded && curPicks.some((p) => String(p).toLowerCase() === hypoFolded));
  const alreadyBannedInCurrentGame = Boolean(hypoFolded && curBans.some((b) => String(b).toLowerCase() === hypoFolded));
  if (hypoFolded) usedNow.add(hypoFolded);

  const availUniverse = universe.filter((c) => {
    const k = String(c.id).toLowerCase();
    return !lockedFolded.has(k) && !usedNow.has(k);
  });
  // Unfiltered legal pool across all evidenced tiers (distinguishes S/A shortage from true draft impossibility!).
  const allTiersAvail = evidenced.filter((c) => {
    const k = String(c.id).toLowerCase();
    return !lockedFolded.has(k) && !usedNow.has(k);
  });

  // Evaluate active side's fixed picks (incl. hypothetical pick if legally eligible), keeping flex picks reassignable!
  const ownPicksRaw = teamSide === 'blue' ? curBluePicks : teamSide === 'red' ? curRedPicks : [];
  const effectiveOwnPickIds = [...ownPicksRaw];
  if (
    hypotheticalChamp && hypotheticalAction === 'pick' && teamSide &&
    !alreadyAssignedInCurrentGame && !alreadyBannedInCurrentGame && !lockedFolded.has(hypoFolded)
  ) {
    effectiveOwnPickIds.push(String(hypotheticalChamp));
  }
  const missingEvidencePickIds = [];
  const ownPickObjs = [];
  const ownSeen = new Set();
  for (const pid of effectiveOwnPickIds) {
    const k = String(pid).toLowerCase();
    if (ownSeen.has(k)) continue;
    ownSeen.add(k);
    const obj = evidencedByFoldedId.get(k);
    if (!obj) missingEvidencePickIds.push(String(pid));
    else ownPickObjs.push(obj);
  }

  // Separate truly UNKNOWN role evidence (absent from `evidenced`) from S/A META ABSENCE (present only in lower tiers)!
  const rolesWithoutEvidence = [];
  const rolesWithoutMetaTier = [];
  const naivePerRoleCounts = {};
  const prohibitedByRole = {};
  for (const r of validRoles) {
    const inEvidenced = evidenced.filter((c) => c.roles.includes(r));
    if (!inEvidenced.length) rolesWithoutEvidence.push(r);
    const inRole = universe.filter((c) => c.roles.includes(r));
    if (metaTiersOnly && inEvidenced.length > 0 && !inRole.length) rolesWithoutMetaTier.push(r);
    let lockedCount = 0;
    let usedNowCount = 0;
    let availCount = 0;
    for (const c of inRole) {
      const k = String(c.id).toLowerCase();
      if (lockedFolded.has(k)) lockedCount++;
      else if (usedNow.has(k)) usedNowCount++;
      else availCount++;
    }
    naivePerRoleCounts[r] = availCount;
    prohibitedByRole[r] = { locked: lockedCount, usedNow: usedNowCount, totalProhibited: lockedCount + usedNowCount };
  }

  const cov = solveExactRoleCoverage(availUniverse, validRoles);
  const single = maxSingleRosterMatching(availUniverse, validRoles);
  const allTiersSingle = metaTiersOnly ? maxSingleRosterMatching(allTiersAvail, validRoles) : single;

  // Check current-composition feasibility including ALL committed picks of `teamSide` (NEVER extrapolate reserves alone!).
  const hasMissingOwnPickEvidence = missingEvidencePickIds.length > 0;
  const compMeta = hasMissingOwnPickEvidence
    ? { complete: false, size: 0, ownPickConflict: false, ownPicksMatched: 0, ownPicksTotal: effectiveOwnPickIds.length, assignment: {} }
    : solveCurrentComposition(ownPickObjs, availUniverse, validRoles);
  const compAllTiers = hasMissingOwnPickEvidence
    ? { complete: false, size: 0, ownPickConflict: false, ownPicksMatched: 0, ownPicksTotal: effectiveOwnPickIds.length, assignment: {} }
    : (metaTiersOnly ? solveCurrentComposition(ownPickObjs, allTiersAvail, validRoles) : compMeta);

  const lowerTierFallbackAvailable = Boolean(
    metaTiersOnly && !hasMissingOwnPickEvidence && !compMeta.complete && compAllTiers.complete
  );
  const lowerTierFallbackIds = lowerTierFallbackAvailable
    ? Object.values(compAllTiers.assignment).filter((id) => {
      const k = String(id).toLowerCase();
      if (ownSeen.has(k)) return false;
      const ch = evidencedByFoldedId.get(k);
      return ch && ch.metaTier !== 'S' && ch.metaTier !== 'A';
    }).sort()
    : [];
  const nextGameEffect = hypotheticalChamp && hypotheticalAction
    ? evaluateNextGameCarryover(series, hypotheticalChamp, hypotheticalAction)
    : null;
  const temporalScope = {
    confirmedFearlessLockedCount: lockedFolded.size,
    currentGameBansCount: curBans.length,
    currentGamePicksCount: curPicks.length,
    activePicksAlreadyAssigned: { blue: curBluePicks, red: curRedPicks },
    hypothetical: hypotheticalChamp ? {
      champId: String(hypotheticalChamp),
      action: hypotheticalAction,
      alreadyAssignedInCurrentGame,
      alreadyBannedInCurrentGame,
      carriesToNextGame: Boolean(nextGameEffect && nextGameEffect.guaranteedStatus !== 'stays-legal' && nextGameEffect.guaranteedStatus !== 'final-game'),
      nextGameEffect
    } : null
  };
  const currentComposition = {
    available: !hasMissingOwnPickEvidence && rolesWithoutEvidence.length === 0,
    ...compMeta,
    allTiersComplete: compAllTiers.complete,
    allTiersSize: compAllTiers.size,
    allTiersAssignment: compAllTiers.assignment,
    missingEvidencePickIds
  };
  const scope = {
    metaTiersOnly,
    tiersChecked: metaTiersOnly ? ['S', 'A'] : 'ALL',
    allTiersLegalComplete: compAllTiers.complete,
    allTiersLegalSize: compAllTiers.size,
    lowerTierFallbackAvailable,
    lowerTierFallbackIds,
    doesNotBlockDraft: compAllTiers.complete,
    doesNotGuaranteeNextGameLock: true
  };
  const disjointPerRoleCounts = { ...cov.counts };
  const overestimatedRoles = validRoles.filter((r) => naivePerRoleCounts[r] > (disjointPerRoleCounts[r] ?? 0));
  const zeroAvailRoles = validRoles.filter((r) => naivePerRoleCounts[r] === 0);

  // Exact order-invariant Hall witness separation:
  //  - singleRosterDeficits: minimal subsets blocking 1 legal lineup (|N(S)| < |S|)
  //  - nextLineupDeficits:   minimal subsets limiting additional lineup k+1 (|N(S)| < (k+1)*|S|)
  const singleRosterDeficits = single.complete ? [] : findMinimalHallDeficitSubsets(availUniverse, validRoles, 1);
  const singleRosterBottleneckRoles = canonicalizeRoles(singleRosterDeficits.flatMap((w) => w.roles));
  const nextLineupDeficits = findMinimalHallDeficitSubsets(availUniverse, validRoles, cov.exactFullRosters + 1);
  const nextLineupBottleneckRoles = canonicalizeRoles(nextLineupDeficits.flatMap((w) => w.roles));

  // Shared replacements: deduplicated union of sharedChamps from Hall deficits (when incomplete) or overestimated roles.
  const sharedMap = new Map();
  if (!single.complete) {
    for (const w of singleRosterDeficits) {
      for (const sc of w.sharedChamps) {
        if (!sharedMap.has(sc.id)) sharedMap.set(sc.id, sc);
      }
    }
  } else {
    const overSet = new Set(overestimatedRoles);
    for (const c of availUniverse) {
      const rolesClean = canonicalizeRoles(c.roles.filter((r) => roleSet.has(r)));
      if (rolesClean.length >= 2 && rolesClean.some((r) => overSet.has(r))) {
        sharedMap.set(String(c.id), { id: String(c.id), name: c.name || String(c.id), roles: rolesClean });
      }
    }
  }
  const sharedReplacements = [...sharedMap.values()].sort((a, b) => a.roles.length - b.roles.length || a.id.localeCompare(b.id));
  const overestimatedByNaive = overestimatedRoles.length > 0 || (!single.complete && zeroAvailRoles.length === 0);
  const reserveLowerTierFallback = Boolean(metaTiersOnly && !single.complete && allTiersSingle.complete);
  const reserveBottleneckRoles = single.complete ? [] : singleRosterBottleneckRoles;
  let reserveStatus = 'OK';
  let reserveCause = 'sufficient';
  if (rolesWithoutEvidence.length > 0) {
    reserveStatus = 'INSUFFICIENT_DATA';
    reserveCause = 'no-evidence';
  } else if (rolesWithoutMetaTier.length > 0) {
    if (reserveLowerTierFallback) {
      reserveStatus = 'META_TIER_GAP';
      reserveCause = 'meta-gap-with-lower-tier-fallback';
    } else {
      reserveStatus = 'PROHIBITED_OR_EMPTY';
      reserveCause = 'prohibited-locked';
    }
  } else if (!single.complete && zeroAvailRoles.length > 0) {
    reserveStatus = 'PROHIBITED_OR_EMPTY';
    reserveCause = 'prohibited-locked';
  } else if (!single.complete) {
    reserveStatus = 'SHARED_FLEX_BOTTLENECK';
    reserveCause = 'shared-flex-scarcity';
  }

  const ownConflictWitness = compMeta.ownPickConflict ? findMinimalFixedPickConflict(ownPickObjs) : null;
  const conflictPicks = ownConflictWitness ? ownConflictWitness.picks.map((p) => String(p.id)) : [];
  const conflictRoles = ownConflictWitness ? [...ownConflictWitness.roles] : [];
  const bottleneckRoles = compMeta.ownPickConflict
    ? conflictRoles
    : (ownPickObjs.length > 0 ? !compMeta.complete : !single.complete)
      ? singleRosterBottleneckRoles
      : [];

  let available = true;
  let status = 'OK';
  let cause = 'sufficient';
  let summary = `${compMeta.size}/${validRoles.length} distinct legal assignment (${cov.exactFullRosters} full lineup(s))`;
  if (rolesWithoutEvidence.length > 0) {
    available = false;
    status = 'INSUFFICIENT_DATA';
    cause = 'no-evidence';
    summary = `N/A — missing role-eligibility evidence for: ${rolesWithoutEvidence.join(', ')}.`;
  } else if (hasMissingOwnPickEvidence) {
    available = false;
    status = 'INSUFFICIENT_DATA';
    cause = 'no-evidence';
    summary = `N/A — missing role-eligibility evidence for fixed pick(s): ${missingEvidencePickIds.join(', ')}.`;
  } else if (compMeta.ownPickConflict) {
    status = 'ROLE_CONFLICT';
    cause = 'position-conflict';
    const fixedTxt = ownPickObjs.map((p) => `${p.name}[${p.roles.join('/')}]`).join(', ');
    const conflictTxt = ownConflictWitness
      ? `${ownConflictWitness.picks.length} fixed picks (${ownConflictWitness.picks.map((p) => p.name).join(', ')}) compete for ${ownConflictWitness.roles.length} role${ownConflictWitness.roles.length === 1 ? '' : 's'} (${ownConflictWitness.roles.join('/')})`
      : `${compMeta.ownPicksMatched}/${compMeta.ownPicksTotal} fit`;
    summary = `Role-position conflict (NOT a legal prohibition): fixed picks ${fixedTxt} cannot occupy distinct roles (${conflictTxt}); cannot complete 5-role composition despite ${allTiersSingle.size} distinct reserve(s).`;
  } else if (!compMeta.complete && ownPickObjs.length > 0) {
    if (lowerTierFallbackAvailable) {
      status = 'META_TIER_GAP';
      cause = 'meta-gap-with-lower-tier-fallback';
      summary = `S/A meta pool incomplete with fixed picks (${compMeta.size}/${validRoles.length}), NOT draft-blocking — lower-tier legal pick(s) (${lowerTierFallbackIds.join(', ')}) complete ${compAllTiers.size}/${validRoles.length}.`;
    } else {
      status = 'PROHIBITED_OR_EMPTY';
      cause = 'prohibited-locked';
      summary = `Cannot complete 5-role composition from current fixed picks (${compMeta.ownPicksTotal} locked in composition, ${compAllTiers.size}/${validRoles.length} distinct max incl. lower tiers).`;
    }
  } else if (compMeta.complete && ownPickObjs.length > 0) {
    status = 'OK';
    cause = 'sufficient';
    summary = `${compMeta.size}/${validRoles.length} distinct legal assignment incl. ${ownPickObjs.length} fixed pick(s) (${cov.exactFullRosters} full reserve lineup(s))`;
    const coveredByFixed = rolesWithoutMetaTier.length > 0 ? rolesWithoutMetaTier : zeroAvailRoles;
    if (coveredByFixed.length > 0) {
      summary += ` · 0 S/A reserves left in ${coveredByFixed.join(', ')} (covered by fixed pick(s))`;
    }
    if (nextLineupBottleneckRoles.length > 0) {
      summary += ` · next reserve lineup (${cov.exactFullRosters + 1}${cov.exactFullRosters + 1 === 2 ? 'nd' : 'th'}) limited by ${nextLineupBottleneckRoles.join(', ')}${metaTiersOnly ? ' (S/A additional-lineup limit; does not block draft or guarantee G5 lock)' : ''}`;
    }
  } else if (rolesWithoutMetaTier.length > 0) {
    if (lowerTierFallbackAvailable) {
      status = 'META_TIER_GAP';
      cause = 'meta-gap-with-lower-tier-fallback';
      summary = `No S/A meta champion in ${rolesWithoutMetaTier.join(', ')} (verified lower-tier evidence exists: ${lowerTierFallbackIds.join(', ')}) — NOT missing role-eligibility evidence; ${compAllTiers.size}/${validRoles.length} completable.`;
    } else {
      status = 'PROHIBITED_OR_EMPTY';
      cause = 'prohibited-locked';
      summary = `No S/A meta champion in ${rolesWithoutMetaTier.join(', ')} (evidence exists in lower tier, currently locked/banned) — distinct ${compAllTiers.size}/${validRoles.length}.`;
    }
  } else if (!single.complete && zeroAvailRoles.length > 0) {
    status = 'PROHIBITED_OR_EMPTY';
    cause = 'prohibited-locked';
    const parts = zeroAvailRoles.map((r) => {
      const p = prohibitedByRole[r];
      return `${r} (0 left; ${p.locked} Fearless-locked, ${p.usedNow} banned/picked now)`;
    });
    const extraFlex = singleRosterDeficits.filter((w) => w.roles.length >= 2).map(formatHallWitness);
    const fbTxt = lowerTierFallbackAvailable
      ? ` · S/A meta pool only — lower-tier legal pick(s) (${lowerTierFallbackIds.join(', ')}) still cover ${compAllTiers.size}/${validRoles.length} (draft completable)`
      : '';
    summary = `Prohibited/exhausted: ${parts.join('; ')}${extraFlex.length ? ` · Flex deficit: ${extraFlex.join('; ')}` : ''} — distinct ${single.size}/${validRoles.length}${fbTxt}.`;
  } else if (!single.complete) {
    status = 'SHARED_FLEX_BOTTLENECK';
    cause = 'shared-flex-scarcity';
    const witnessTxt = singleRosterDeficits.map(formatHallWitness).join('; ');
    const fbTxt = lowerTierFallbackAvailable
      ? ` · S/A meta pool only — lower-tier legal pick(s) (${lowerTierFallbackIds.join(', ')}) still cover ${compAllTiers.size}/${validRoles.length} (draft completable)`
      : '';
    summary = `Scarcity bottleneck (not a direct ban of every role): ${single.size}/${validRoles.length} distinct legal — ${witnessTxt}${fbTxt}.`;
  } else {
    if (nextLineupBottleneckRoles.length > 0) {
      summary += ` · next lineup (${cov.exactFullRosters + 1}${cov.exactFullRosters + 1 === 2 ? 'nd' : 'th'}) limited by ${nextLineupBottleneckRoles.join(', ')}${metaTiersOnly ? ' (S/A additional-lineup limit; does not block draft or guarantee G5 lock)' : ''}`;
    }
    if (overestimatedRoles.length > 0) {
      summary += ` · flex overlap adjusted on ${overestimatedRoles.join(', ')}`;
    }
  }
  if (available && nextGameEffect?.shortTag) {
    summary += ` · [${nextGameEffect.shortTag}]`;
  }
  if (alreadyAssignedInCurrentGame) {
    summary += ` · [note: ${hypotheticalChamp} already assigned in current game]`;
  }

  return {
    available,
    status,
    cause,
    compositionStatus: status,
    compositionCause: cause,
    reserveStatus,
    reserveCause,
    reserveBottleneckRoles,
    conflictPicks,
    conflictRoles,
    teamId: teamObj?.id ?? null,
    side: teamSide,
    unknownEligibilityCount,
    rolesWithoutEvidence,
    rolesWithoutMetaTier,
    naivePerRoleCounts,
    disjointPerRoleCounts,
    overestimatedRoles,
    overestimatedByNaive,
    prohibitedByRole,
    singleRoster: single,
    currentComposition,
    exactFullRosters: cov.exactFullRosters,
    singleRosterDeficits,
    singleRosterBottleneckRoles,
    nextLineupDeficits,
    nextLineupBottleneckRoles,
    bottleneckRoles,
    sharedReplacements,
    scope,
    temporalScope,
    summary
  };
}

/**
 * Compute exact delta caused by picking `champId` right now ("After selecting Varus: 10 -> 9").
 */
export function evaluatePickPoolImpact(series, teamObj, champId, options = {}) {
  const before = analyzePoolPressure(series, teamObj, null, options);
  const after = analyzePoolPressure(series, teamObj, champId, options);
  const simBefore = analyzeSimultaneousRoleCoverage(series, teamObj, null, options);
  const simAfter = analyzeSimultaneousRoleCoverage(series, teamObj, champId, options);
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
    simultaneousBefore: simBefore,
    simultaneousCoverage: simAfter,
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
