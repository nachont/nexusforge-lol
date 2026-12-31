/**
 * Verifiable 45-Second Pre-Objective Event Window Analyzer.
 * Strictly aggregates recorded timestamped events inside [max(0, obj.sec - windowSec), obj.sec].
 * NEVER infers wards, vision control, fog-of-war presence, or continuous player positions.
 */

export const PRE_OBJECTIVE_WINDOW_SEC = 45;
export const PRE_OBJECTIVE_DISCLAIMER = 'Event log only (recorded timestamps) — does not infer vision, wards, fog-of-war control, or continuous player positions.';

export function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return 'N/A';
  const s = Math.floor(sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function classifyObjectiveEvent(type) {
  const t = String(type || '');
  if (!t || t === 'player-killed-player') return null;
  if (/slayElderDragon/i.test(t)) return 'Elder Dragon';
  if (/slay.*(Drake|Dragon)/i.test(t)) return 'Dragon';
  if (/slayBaron/i.test(t)) return 'Baron';
  if (/slayVoidGrub/i.test(t)) return 'VoidGrub';
  if (/slayRiftHerald/i.test(t)) return 'Rift Herald';
  if (/slay.*Atakhan/i.test(t)) return 'Atakhan';
  if (/destroyed-tower|destroyTower/i.test(t)) return 'Tower';
  return null;
}

export function analyzePreObjectiveWindows(game, { windowSec = PRE_OBJECTIVE_WINDOW_SEC } = {}) {
  const wSec = Number.isFinite(windowSec) && windowSec > 0 ? Math.round(windowSec) : PRE_OBJECTIVE_WINDOW_SEC;
  const events = Array.isArray(game?.events) ? game.events : [];
  if (!events.length) {
    return {
      available: false,
      windowSec: wSec,
      windows: [],
      coverage: {
        totalEvents: 0,
        timedEvents: 0,
        untimedEvents: 0,
        totalObjectives: 0,
        timedObjectives: 0,
        untimedObjectives: 0,
        complete: false
      },
      reason: 'N/A — event feed with recorded timestamps required.',
      disclaimer: PRE_OBJECTIVE_DISCLAIMER
    };
  }

  let timedEvents = 0;
  let untimedEvents = 0;
  let totalObjectives = 0;
  let timedObjectives = 0;
  let untimedObjectives = 0;
  const validTimedEvents = [];
  const objRecords = [];

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || typeof e !== 'object') continue;
    const hasSec = Number.isFinite(e.sec) && e.sec >= 0;
    if (hasSec) {
      timedEvents++;
      validTimedEvents.push({ idx: i, evt: e, sec: e.sec });
    } else {
      untimedEvents++;
    }
    const label = classifyObjectiveEvent(e.type);
    if (label) {
      totalObjectives++;
      if (hasSec) {
        timedObjectives++;
        objRecords.push({ idx: i, evt: e, sec: e.sec, label });
      } else {
        untimedObjectives++;
      }
    }
  }

  const coverage = {
    totalEvents: timedEvents + untimedEvents,
    timedEvents,
    untimedEvents,
    totalObjectives,
    timedObjectives,
    untimedObjectives,
    complete: untimedEvents === 0 && untimedObjectives === 0
  };

  if (!timedObjectives) {
    return {
      available: false,
      windowSec: wSec,
      windows: [],
      coverage,
      reason: totalObjectives > 0
        ? `N/A — ${untimedObjectives} objective event(s) lack recorded timestamps.`
        : 'N/A — no major objective events recorded in this game.',
      disclaimer: PRE_OBJECTIVE_DISCLAIMER
    };
  }

  objRecords.sort((a, b) => a.sec - b.sec || a.idx - b.idx);
  const windows = objRecords.map((obj, wIdx) => {
    const startSec = Math.max(0, obj.sec - wSec);
    const endSec = obj.sec;
    const inWindow = validTimedEvents
      .filter((item) => item.idx !== obj.idx && item.sec >= startSec && item.sec <= endSec)
      .sort((a, b) => a.sec - b.sec || a.idx - b.idx);

    let blueKills = 0;
    let redKills = 0;
    let otherObjectives = 0;
    const items = inWindow.map(({ evt, sec }) => {
      if (evt.type === 'player-killed-player') {
        if (evt.side === 'blue') blueKills++;
        else if (evt.side === 'red') redKills++;
      } else if (classifyObjectiveEvent(evt.type)) {
        otherObjectives++;
      }
      return {
        sec,
        clock: formatClock(sec),
        side: evt.side === 'blue' || evt.side === 'red' ? evt.side : 'unknown',
        type: String(evt.type || ''),
        detail: String(evt.detail || evt.type || '')
      };
    });

    return {
      id: `po-${wIdx + 1}-${Math.round(endSec)}`,
      objective: obj.label,
      type: String(obj.evt.type || ''),
      side: obj.evt.side === 'blue' || obj.evt.side === 'red' ? obj.evt.side : 'unknown',
      objectiveSec: endSec,
      objectiveClock: formatClock(endSec),
      windowStartSec: startSec,
      windowEndSec: endSec,
      windowLabel: `${formatClock(startSec)} → ${formatClock(endSec)}`,
      durationCoveredSec: endSec - startSec,
      clamped: obj.sec < wSec,
      detail: String(obj.evt.detail || obj.label),
      blueKills,
      redKills,
      otherObjectives,
      eventCount: items.length,
      events: items
    };
  });

  return {
    available: true,
    windowSec: wSec,
    windows,
    coverage,
    reason: coverage.complete
      ? ''
      : `Partial timestamp coverage (${timedEvents}/${coverage.totalEvents} events timed; ${untimedObjectives} objective(s) excluded).`,
    disclaimer: PRE_OBJECTIVE_DISCLAIMER
  };
}

/**
 * Multi-game series rollup of verifiable pre-objective event windows.
 * Preserves dataset source provenance, exact per-game coverage, and N/A gaps — zero fabricated inferences.
 */
function resolveCanonicalKey(g) {
  if (typeof g?.gameKey === 'string' && g.gameKey.trim() !== '') return g.gameKey.trim();
  if (g?.seriesId != null && g.seriesId !== '' && g.session != null && g.session !== '' && g.gameId != null && g.gameId !== '') {
    return `lol:${String(g.seriesId)}:${String(g.session)}:${String(g.gameId)}`;
  }
  return '';
}

function parseSessionRank(s) {
  if (typeof s === 'number' && Number.isFinite(s)) return { isNum: true, num: s, str: String(s) };
  const raw = s == null ? '' : String(s).trim();
  if (/^\d+$/.test(raw)) return { isNum: true, num: Number(raw), str: raw };
  return { isNum: false, num: Number.POSITIVE_INFINITY, str: raw };
}

export function analyzeSeriesPreObjectiveSummary(games, { windowSec = PRE_OBJECTIVE_WINDOW_SEC, source = 'unknown', seriesId = '' } = {}) {
  const wSec = Number.isFinite(windowSec) && windowSec > 0 ? Math.round(windowSec) : PRE_OBJECTIVE_WINDOW_SEC;
  const rawList = Array.isArray(games) ? games.filter((g) => g && typeof g === 'object') : [];
  const targetSeries = seriesId != null && seriesId !== '' ? String(seriesId) : '';
  let excludedInvalidCount = 0;
  let excludedOtherSeriesCount = 0;
  const list = [];
  for (const g of rawList) {
    if (g.valid === false || g.rolledBack === true || g.sessionValid === false) {
      excludedInvalidCount++;
      continue;
    }
    if (targetSeries && g.seriesId != null && g.seriesId !== '' && String(g.seriesId) !== targetSeries) {
      excludedOtherSeriesCount++;
      continue;
    }
    list.push(g);
  }
  if (!list.length) {
    const bits = [];
    if (excludedInvalidCount > 0) bits.push(`${excludedInvalidCount} invalid/reverted excluded`);
    if (excludedOtherSeriesCount > 0) bits.push(`${excludedOtherSeriesCount} mismatched series excluded`);
    return {
      seriesId: targetSeries,
      source: String(source || 'unknown'),
      windowSec: wSec,
      available: false,
      multiSession: false,
      distinctSessions: [],
      excludedInvalidCount,
      excludedOtherSeriesCount,
      ambiguousCount: 0,
      gamesTotal: 0,
      gamesWithEvents: 0,
      gamesWithTimedObjectives: 0,
      gamesUnavailable: 0,
      totalObjectives: 0,
      timedObjectives: 0,
      untimedObjectives: 0,
      totalEvents: 0,
      timedEvents: 0,
      untimedEvents: 0,
      totalPreWindowBlueKills: null,
      totalPreWindowRedKills: null,
      totalPriorObjectives: null,
      complete: false,
      reason: bits.length
        ? `N/A — no eligible games in selected series (${bits.join('; ')}).`
        : 'N/A — no games in selected series.',
      disclaimer: PRE_OBJECTIVE_DISCLAIMER,
      perGame: []
    };
  }

  let gamesWithEvents = 0;
  let gamesWithTimedObjectives = 0;
  let gamesUnavailable = 0;
  let totalObjectives = 0;
  let timedObjectives = 0;
  let untimedObjectives = 0;
  let totalEvents = 0;
  let timedEvents = 0;
  let untimedEvents = 0;
  let totalPreWindowBlueKills = 0;
  let totalPreWindowRedKills = 0;
  let totalPriorObjectives = 0;

  // Deterministic order: numeric session (2 before 10), numeric gameNumber, canonical gameKey (numeric-aware)
  const sorted = [...list].sort((a, b) => {
    const sa = parseSessionRank(a.session);
    const sb = parseSessionRank(b.session);
    if (sa.isNum && sb.isNum && sa.num !== sb.num) return sa.num - sb.num;
    if (sa.str !== sb.str) return sa.str.localeCompare(sb.str, 'en', { numeric: true });
    const ga = Number(a.gameNumber) || 0;
    const gb = Number(b.gameNumber) || 0;
    if (ga !== gb) return ga - gb;
    const ka = resolveCanonicalKey(a) || String(a.gameId ?? '');
    const kb = resolveCanonicalKey(b) || String(b.gameId ?? '');
    return ka.localeCompare(kb, 'en', { numeric: true });
  });

  const keyCounts = new Map();
  const bareIdCounts = new Map();
  const sessionSet = new Set();
  for (const g of sorted) {
    if (g.session != null && g.session !== '') sessionSet.add(String(g.session));
    const ck = resolveCanonicalKey(g);
    if (ck) keyCounts.set(ck, (keyCounts.get(ck) || 0) + 1);
    else if (g.gameId != null && g.gameId !== '') {
      const bid = String(g.gameId);
      bareIdCounts.set(bid, (bareIdCounts.get(bid) || 0) + 1);
    }
  }
  const distinctSessions = [...sessionSet].sort((a, b) => {
    const ra = parseSessionRank(a);
    const rb = parseSessionRank(b);
    if (ra.isNum && rb.isNum && ra.num !== rb.num) return ra.num - rb.num;
    return ra.str.localeCompare(rb.str, 'en', { numeric: true });
  });
  const multiSession = distinctSessions.length > 1;
  let ambiguousCount = 0;

  const perGame = sorted.map((g, idx) => {
    const ck = resolveCanonicalKey(g);
    const bareId = g.gameId != null && g.gameId !== '' ? String(g.gameId) : '';
    const ambiguousKey = ck ? keyCounts.get(ck) > 1 : Boolean(bareId && bareIdCounts.get(bareId) > 1);
    if (ambiguousKey) ambiguousCount++;
    const res = analyzePreObjectiveWindows(g, { windowSec: wSec });
    const cov = res.coverage;
    if (cov.totalEvents > 0) gamesWithEvents++;
    totalObjectives += cov.totalObjectives;
    timedObjectives += cov.timedObjectives;
    untimedObjectives += cov.untimedObjectives;
    totalEvents += cov.totalEvents;
    timedEvents += cov.timedEvents;
    untimedEvents += cov.untimedEvents;
    let bKills = 0;
    let rKills = 0;
    let priorObj = 0;
    if (res.available) {
      gamesWithTimedObjectives++;
      for (const w of res.windows) {
        bKills += w.blueKills;
        rKills += w.redKills;
        priorObj += w.otherObjectives;
      }
      totalPreWindowBlueKills += bKills;
      totalPreWindowRedKills += rKills;
      totalPriorObjectives += priorObj;
    } else {
      gamesUnavailable++;
    }
    const coveragePct = cov.totalObjectives > 0 ? Math.round((cov.timedObjectives / cov.totalObjectives) * 100) : null;
    return {
      gameNumber: g.gameNumber || idx + 1,
      gameId: String(g.gameId ?? idx + 1),
      session: g.session ?? null,
      gameKey: ck || null,
      ambiguousKey,
      blueTeamName: String(g.blueTeamName || (g.teamIds?.[0] && g.teamNamesById?.[g.teamIds[0]]) || 'Team A (side N/A)'),
      redTeamName: String(g.redTeamName || (g.teamIds?.[1] && g.teamNamesById?.[g.teamIds[1]]) || 'Team B (side N/A)'),
      available: res.available,
      windowsCount: res.windows.length,
      timedObjectives: cov.timedObjectives,
      totalObjectives: cov.totalObjectives,
      timedEvents: cov.timedEvents,
      totalEvents: cov.totalEvents,
      coveragePct,
      blueKills: res.available ? bKills : null,
      redKills: res.available ? rKills : null,
      priorObjectives: res.available ? priorObj : null,
      reason: res.reason
    };
  });

  const complete = gamesUnavailable === 0 && untimedEvents === 0 && untimedObjectives === 0 && excludedInvalidCount === 0 && ambiguousCount === 0;
  const available = gamesWithTimedObjectives > 0;
  const notes = [];
  if (excludedInvalidCount > 0) notes.push(`${excludedInvalidCount} invalid/reverted excluded`);
  if (excludedOtherSeriesCount > 0) notes.push(`${excludedOtherSeriesCount} mismatched series excluded`);
  if (ambiguousCount > 0) notes.push(`${ambiguousCount} duplicate/ambiguous game identity`);
  return {
    seriesId: targetSeries || String(sorted[0]?.seriesId || ''),
    source: String(source || 'unknown'),
    windowSec: wSec,
    available,
    multiSession,
    distinctSessions,
    excludedInvalidCount,
    excludedOtherSeriesCount,
    ambiguousCount,
    gamesTotal: sorted.length,
    gamesWithEvents,
    gamesWithTimedObjectives,
    gamesUnavailable,
    totalObjectives,
    timedObjectives,
    untimedObjectives,
    totalEvents,
    timedEvents,
    untimedEvents,
    totalPreWindowBlueKills: available ? totalPreWindowBlueKills : null,
    totalPreWindowRedKills: available ? totalPreWindowRedKills : null,
    totalPriorObjectives: available ? totalPriorObjectives : null,
    complete,
    reason: !available
      ? `N/A — no games in this series have timestamped objective events${notes.length ? ` (${notes.join('; ')})` : ''}.`
      : complete
        ? ''
        : `Partial coverage (${gamesWithTimedObjectives}/${sorted.length} games with timed objectives; ${untimedEvents} untimed event(s)${notes.length ? `; ${notes.join('; ')}` : ''}).`,
    disclaimer: PRE_OBJECTIVE_DISCLAIMER,
    perGame
  };
}
