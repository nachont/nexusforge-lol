/**
 * Production GRID Esports Data Parser (v5 — strict `AGENTS.md` contract compliance).
 *  - Strips UTF-8 BOM
 *  - RFC-4180 CSV parser (quoted fields, embedded commas, escaped quotes)
 *  - Composite game identity: `${title}:${seriesId}:${session}:${gameId}`
 *  - Tracks session validity: `valid` | `invalid` | `unknown` (excludes unverified outcomes)
 *  - Deduplicates duplicate envelopes by `id` / `(session, sequenceNumber)`
 *  - Detects out-of-order / missing `sequenceNumber` gaps & truncated JSONL records
 *  - Merges partial `seriesState` snapshots by entity ID (missing fields are NEVER treated as deleted!)
 *  - Handles explicit `!` rollback events (`series-!started-game`, `player-!purchased-item`)
 *  - Tracks player substitutions & missing timestamps
 *  - Runs 100% locally in browser — ZERO data uploaded or redistributed!
 */

function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xFEFF ? text.slice(1) : String(text || '');
}

export function makeGameKey(title, seriesId, session, gameId) {
  return `${String(title || 'lol')}:${String(seriesId || 'unknown')}:${String(session ?? 1)}:${String(gameId || 'unknown')}`;
}

/**
 * Parse RFC-4180 CSV text (UTF-8 BOM safe, quoted fields & embedded commas supported).
 */
export function parseCsv(rawText) {
  const text = stripBom(rawText);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((vals) => {
    const obj = {};
    header.forEach((h, idx) => { obj[h] = vals[idx] ?? ''; });
    return obj;
  });
}

/**
 * Merge partial GRID `seriesState` into accumulated snapshot by entity ID.
 * Missing fields/games are NEVER deleted — removals only happen via explicit `!` events.
 */
export function mergePartialState(baseState, partial) {
  if (!partial || typeof partial !== 'object') return baseState;
  if (!baseState || typeof baseState !== 'object') return JSON.parse(JSON.stringify(partial));

  const out = { ...baseState };
  for (const [k, v] of Object.entries(partial)) {
    if (v === undefined) continue;
    if ((k === 'games' || k === 'teams' || k === 'players') && Array.isArray(v)) {
      const existing = Array.isArray(out[k]) ? out[k].map((item) => ({ ...item })) : [];
      const byId = new Map(existing.map((item) => [String(item.id), item]));
      for (const patch of v) {
        if (!patch || typeof patch !== 'object') continue;
        const pid = String(patch.id ?? '');
        if (!pid) continue;
        if (byId.has(pid)) {
          byId.set(pid, mergePartialState(byId.get(pid), patch));
        } else {
          byId.set(pid, JSON.parse(JSON.stringify(patch)));
        }
      }
      out[k] = [...byId.values()];
    } else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = mergePartialState(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Create a streaming incremental GRID JSONL reducer (works for both full strings & chunked Zstd streams!).
 */
export function createGridJsonlReducer() {
  const sessions = [];
  let currentSession = null;
  let mergedState = null;
  const seenEnvelopeIds = new Set();
  const seenSessionSeq = new Set();
  const rolledBackGameKeys = new Set();
  const rollbackSamples = [];
  const substitutions = [];

  let totalEvents = 0;
  let totalEnvelopes = 0;
  let duplicateEnvelopes = 0;
  let truncatedLines = 0;
  let outOfOrderCount = 0;
  let sequenceGaps = 0;
  let missingTimestamps = 0;
  let rollbacks = 0;
  let multiSessionCount = 0;

  const finalizeCurrentSession = () => {
    if (!currentSession) return;
    // Partial snapshots update live state, never the authoritative result.
    const finalState = currentSession.finalState;
    if (finalState && typeof finalState.valid === 'boolean') {
      currentSession.validity = finalState.valid ? 'valid' : 'invalid';
    } else {
      currentSession.validity = 'unknown';
    }
    sessions.push(currentSession);
    currentSession = null;
    mergedState = null;
  };

  const startSession = (seriesId) => {
    if (currentSession) {
      finalizeCurrentSession();
      multiSessionCount++;
    }
    currentSession = {
      seriesId: String(seriesId || 'unknown'),
      sessionNumber: sessions.length + 1,
      validity: 'unknown',
      lastSeq: null,
      finalState: null,
      draftActions: [],
      timelineEvents: [],
      rollbackCount: 0,
      playerRosterByGame: new Map()
    };
    mergedState = null;
  };

  const ingestLine = (rawLine) => {
    const line = stripBom(rawLine).trim();
    if (!line) return;
    let env;
    try {
      env = JSON.parse(line);
    } catch {
      truncatedLines++;
      return;
    }
    if (!env || typeof env !== 'object') {
      truncatedLines++;
      return;
    }

    const seriesId = String(env.seriesId || 'unknown');
    const seq = Number.isFinite(env.sequenceNumber) ? env.sequenceNumber : 0;
    const events = Array.isArray(env.events) ? env.events : [];

    // Split multi-session feeds when `sequenceNumber` resets to 1 with `grid-started-feed`
    const hasStart = events.some((e) => e?.type === 'grid-started-feed');
    // A replayed start must never finalize the active session.
    const envId = env.id == null ? null : String(env.id);
    if (envId && seenEnvelopeIds.has(envId)) {
      duplicateEnvelopes++;
      return;
    }
    if (!currentSession || (seq === 1 && hasStart)) {
      startSession(seriesId);
    }

    const seqKey = seq > 0 ? `${currentSession.sessionNumber}:${seq}` : null;
    if (seqKey && seenSessionSeq.has(seqKey)) {
      duplicateEnvelopes++;
      return;
    }
    if (envId) seenEnvelopeIds.add(envId);
    if (seqKey) seenSessionSeq.add(seqKey);

    totalEnvelopes++;
    if (!env.occurredAt) missingTimestamps++;

    // Detect out-of-order or missing sequence numbers
    if (seq > 0 && currentSession.lastSeq !== null) {
      if (seq < currentSession.lastSeq) outOfOrderCount++;
      else if (seq > currentSession.lastSeq + 1) sequenceGaps += (seq - currentSession.lastSeq - 1);
    }
    if (seq > 0) currentSession.lastSeq = Math.max(currentSession.lastSeq ?? 0, seq);

    for (const evt of events) {
      if (!evt || typeof evt !== 'object') continue;
      totalEvents++;
      const t = String(evt.type || '');

      // Explicit rollback events (`!`)
      if (t.includes('-!')) {
        rollbacks++;
        currentSession.rollbackCount++;
        if (t === 'series-!started-game') {
          const gid = String(evt.target?.id || '');
          if (gid) rolledBackGameKeys.add(makeGameKey('lol', currentSession.seriesId, currentSession.sessionNumber, gid));
        }
        if (rollbackSamples.length < 10) {
          rollbackSamples.push({ occurredAt: env.occurredAt || null, seq, type: t, targetId: String(evt.target?.id || '') });
        }
        continue;
      }

      // Full snapshot replaces; partial merges cleanly by entity ID!
      if (evt.includesFullState === true && evt.seriesState) {
        currentSession.finalState = evt.seriesState;
        mergedState = JSON.parse(JSON.stringify(evt.seriesState));
      } else if (evt.seriesState) {
        mergedState = mergePartialState(mergedState, evt.seriesState);
      }

      if (t === 'team-picked-character' || t === 'team-banned-character') {
        const evtGameId = String(evt.seriesStateDelta?.games?.[0]?.id || evt.actor?.state?.game?.id || '');
        currentSession.draftActions.push({
          occurredAt: env.occurredAt || null,
          gameId: evtGameId,
          action: t.includes('picked') ? 'pick' : 'ban',
          teamId: String(evt.actor?.id || ''),
          teamName: evt.actor?.state?.name || '',
          characterName: evt.target?.state?.name || String(evt.target?.id || '')
        });
      }

      if (
        t === 'player-killed-player' ||
        t === 'player-completed-slayDragon' ||
        t === 'player-completed-slayElderDragon' ||
        /^player-completed-slay(Mountain|Ocean|Hextech|Cloud|Infernal|Chemtech)Drake$/.test(t) ||
        /^player-completed-slay(Voracious|Ruinous)?Atakhan$/.test(t) ||
        t === 'player-completed-slayBaron' ||
        t === 'player-completed-slayVoidGrub' ||
        t === 'player-completed-slayRiftHerald' ||
        t === 'player-destroyed-tower'
      ) {
        const pos = evt.actor?.state?.game?.position || evt.target?.state?.game?.position || evt.actor?.state?.position || evt.target?.state?.position || null;
        const evtGameId = String(evt.seriesStateDelta?.games?.[0]?.id || evt.actor?.state?.game?.id || '');
        currentSession.timelineEvents.push({
          occurredAt: env.occurredAt || null,
          gameId: evtGameId,
          seq,
          type: t,
          actorName: evt.actor?.state?.name || '',
          targetName: evt.target?.state?.name || '',
          teamSide: evt.actor?.state?.side || evt.target?.state?.side || 'unknown',
          x: Number.isFinite(pos?.x) ? pos.x : null,
          y: Number.isFinite(pos?.y) ? pos.y : null,
          detail: `${evt.actor?.state?.name || 'actor'} → ${t.replace('player-completed-', '').replace('player-', '')}`
        });
      }

      if (t === 'player-joined-game' || t === 'team-substituted-player') {
        substitutions.push({ seq, type: t, playerId: String(evt.actor?.id || evt.target?.id || ''), occurredAt: env.occurredAt || null });
      }
    }
  };

  const finalize = () => {
    finalizeCurrentSession();
    const invalidSessionsFiltered = sessions.filter((s) => s.validity === 'invalid').length;
    const unknownSessionsFiltered = sessions.filter((s) => s.validity === 'unknown').length;
    const validGames = [];

    for (const s of sessions) {
      if (s.validity !== 'valid' || !s.finalState) continue;
      for (const g of s.finalState.games || []) {
        const gKey = makeGameKey('lol', s.seriesId, s.sessionNumber, g.id);
        if (rolledBackGameKeys.has(gKey)) continue;
        validGames.push({
          gameKey: gKey,
          seriesId: s.seriesId,
          session: s.sessionNumber,
          gameId: String(g.id),
          gameNumber: Number(g.sequenceNumber || validGames.length + 1),
          finished: typeof g.finished === 'boolean' ? g.finished : null,
          mapBounds: g.map?.bounds || null,
          teams: (g.teams || []).map((tm) => ({
            id: String(tm.id),
            name: tm.name || String(tm.id),
            side: tm.side || 'unknown',
            score: typeof tm.score === 'number' ? tm.score : null,
            won: typeof tm.won === 'boolean' ? tm.won : null,
            players: (tm.players || []).map((p) => ({
              id: String(p.id),
              name: p.name || String(p.id),
              champion: p.character?.name || 'Unknown',
              kills: typeof p.kills === 'number' ? p.kills : null,
              deaths: typeof p.deaths === 'number' ? p.deaths : null,
              assists: typeof p.killAssistsGiven === 'number' ? p.killAssistsGiven : null
            }))
          })),
          draftActions: s.draftActions.filter((d) => !d.gameId || d.gameId === String(g.id)),
          timelineEvents: s.timelineEvents.filter((e) => !e.gameId || e.gameId === String(g.id))
        });
      }
    }

    return {
      ok: true,
      sessionsCount: sessions.length,
      multiSessionDetected: multiSessionCount > 0,
      totalEnvelopes,
      totalEvents,
      duplicateEnvelopes,
      truncatedLines,
      outOfOrderCount,
      sequenceGaps,
      missingTimestamps,
      substitutionsCount: substitutions.length,
      rollbacksDetected: rollbacks,
      rolledBackGameIds: [...rolledBackGameKeys],
      invalidSessionsFiltered,
      unknownSessionsFiltered,
      validGames,
      rollbackSamples
    };
  };

  return { ingestLine, finalize };
}

/**
 * Convenience wrapper parsing a complete JSONL string.
 */
export function parseGridJsonl(jsonlText) {
  const reducer = createGridJsonlReducer();
  const lines = stripBom(jsonlText).split(/\r?\n/);
  for (const line of lines) reducer.ingestLine(line);
  return reducer.finalize();
}

/**
 * Ingest GRID `meta/` CSV files (`games.csv`, `rosters.csv`, `teams.csv`).
 * Classifies `valid`, `invalid`, and `unknown` session validity explicitly.
 */
export function parseGridMetaBundle({ gamesCsv = '', rostersCsv = '', teamsCsv = '' }) {
  const gamesRows = gamesCsv ? parseCsv(gamesCsv).filter((r) => r.title === 'lol') : [];
  const rosterRows = rostersCsv ? parseCsv(rostersCsv).filter((r) => r.title === 'lol') : [];
  const teamRows = teamsCsv ? parseCsv(teamsCsv).filter((r) => r.title === 'lol') : [];

  const validGames = [];
  let invalidFiltered = 0;
  let unknownValidity = 0;

  for (const g of gamesRows) {
    const sv = String(g.session_valid ?? '').trim().toLowerCase();
    if (sv === 'true') validGames.push(g);
    else if (sv === 'false') invalidFiltered++;
    else unknownValidity++;
  }

  const rosterByGame = new Map();
  for (const r of rosterRows) {
    const key = makeGameKey('lol', r.series_id, r.session || 1, r.game_id);
    if (!rosterByGame.has(key)) rosterByGame.set(key, []);
    rosterByGame.get(key).push(r);
  }

  const teamStats = new Map();
  const ensureTeam = (id, name) => {
    const tid = String(id || name || 'unknown');
    if (!teamStats.has(tid)) {
      teamStats.set(tid, { id: tid, name: name || tid, games: 0, decided: 0, wins: 0, blueGames: 0, redGames: 0, champCounts: new Map() });
    }
    return teamStats.get(tid);
  };

  for (const g of validGames) {
    const t1 = ensureTeam(g.team1_id, g.team1_name);
    const t2 = ensureTeam(g.team2_id, g.team2_name);
    t1.games++; t2.games++;
    if (g.winner_team_id && g.team1_id !== g.team2_id && [g.team1_id, g.team2_id].includes(g.winner_team_id)) {
      t1.decided++; t2.decided++;
      (g.winner_team_id === g.team1_id ? t1 : t2).wins++;
    }
    if (String(g.team1_side).toLowerCase() === 'blue') t1.blueGames++; else if (String(g.team1_side).toLowerCase() === 'red') t1.redGames++;
    if (String(g.team2_side).toLowerCase() === 'blue') t2.blueGames++; else if (String(g.team2_side).toLowerCase() === 'red') t2.redGames++;

    const rList = rosterByGame.get(makeGameKey('lol', g.series_id, g.session || 1, g.game_id)) || [];
    for (const r of rList) {
      const tm = ensureTeam(r.team_id, r.team_name);
      tm.champCounts.set(r.character_name, (tm.champCounts.get(r.character_name) || 0) + 1);
    }
  }

  return {
    ok: true,
    lolGamesTotal: gamesRows.length,
    lolGamesValid: validGames.length,
    invalidSessionsFiltered: invalidFiltered,
    unknownValidityFiltered: unknownValidity,
    lolRosterRows: rosterRows.length,
    lolTeamsCatalog: teamRows.length,
    teams: [...teamStats.values()]
      .sort((a, b) => b.games - a.games)
      .map((t) => ({
        id: t.id,
        name: t.name,
        games: t.games,
        wins: t.wins,
        winRate: t.decided ? Math.round((t.wins / t.decided) * 100) : null,
        blueGames: t.blueGames,
        redGames: t.redGames,
        topChamps: [...t.champCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count }))
      }))
  };
}
