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

const MAX_SAFE_ID_INT = 9007199254740991n;
const STRICT_INT_ID_KEYS = new Set(['id', 'seriesId', 'sequenceNumber']);
const STRICT_SAFE_NONNEG_INT_RE = /^(0|[1-9][0-9]*)$/;

function isSafeNonNegIntNumber(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER;
}

function isValidDraftOrGridIdValue(v) {
  return typeof v === 'string' || isSafeNonNegIntNumber(v);
}

/**
 * Scan raw JSON text BEFORE trusting `JSON.parse()` numbers, because JS silently rounds
 * integers > MAX_SAFE_INTEGER (e.g. 9007199254740993 -> 9007199254740992) and drops `.0`
 * on numeric floats (e.g. 12.0 -> 12). Skips string literal contents faithfully.
 */
function findInvalidRawJsonIdReason(rawJson) {
  const len = rawJson.length;
  let i = 0;
  const containers = []; // { type: 'obj'|'arr', expectKey: bool, curKey: string|null, afterColon: bool }

  const skipWs = () => {
    while (i < len) {
      const c = rawJson.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  };
  const readJsonString = () => {
    const start = i;
    i++; // opening quote
    while (i < len) {
      const c = rawJson.charCodeAt(i);
      if (c === 92) { i += 2; continue; } // backslash escape
      if (c === 34) { i++; return JSON.parse(rawJson.slice(start, i)); }
      i++;
    }
    return '';
  };
  const readNumberToken = () => {
    const start = i;
    while (i < len) {
      const ch = rawJson[i];
      if ((ch >= '0' && ch <= '9') || ch === '-' || ch === '+' || ch === '.' || ch === 'e' || ch === 'E') i++;
      else break;
    }
    return rawJson.slice(start, i);
  };
  const reasonForKey = (key, depth) => {
    if (depth === 1 && key === 'sequenceNumber') return 'invalid_sequence_number';
    if (depth === 1 && key === 'seriesId') return 'invalid_series_id';
    if (depth === 1 && key === 'id') return 'invalid_id';
    return 'invalid_nested_id';
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;
    const ch = rawJson[i];
    const top = containers.length ? containers[containers.length - 1] : null;

    if (ch === '{') {
      if (top?.type === 'obj' && top.afterColon) { top.afterColon = false; top.curKey = null; }
      containers.push({ type: 'obj', expectKey: true, curKey: null, afterColon: false });
      i++;
    } else if (ch === '[') {
      if (top?.type === 'obj' && top.afterColon) { top.afterColon = false; top.curKey = null; }
      containers.push({ type: 'arr' });
      i++;
    } else if (ch === '}' || ch === ']') {
      containers.pop();
      i++;
    } else if (ch === ':') {
      if (top?.type === 'obj') top.afterColon = true;
      i++;
    } else if (ch === ',') {
      if (top?.type === 'obj') { top.expectKey = true; top.curKey = null; top.afterColon = false; }
      i++;
    } else if (ch === '"') {
      const str = readJsonString();
      if (top?.type === 'obj') {
        if (top.expectKey && !top.afterColon) { top.curKey = str; top.expectKey = false; }
        else if (top.afterColon) { top.afterColon = false; top.curKey = null; }
      }
    } else if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const tok = readNumberToken();
      if (top?.type === 'obj' && top.afterColon && top.curKey && STRICT_INT_ID_KEYS.has(top.curKey)) {
        if (!STRICT_SAFE_NONNEG_INT_RE.test(tok) || BigInt(tok) > MAX_SAFE_ID_INT) {
          return reasonForKey(top.curKey, containers.length);
        }
      }
      if (top?.type === 'obj' && top.afterColon) { top.afterColon = false; top.curKey = null; }
    } else {
      // true, false, null
      while (i < len && rawJson[i] >= 'a' && rawJson[i] <= 'z') i++;
      if (top?.type === 'obj' && top.afterColon) { top.afterColon = false; top.curKey = null; }
    }
  }
  return null;
}

function findInvalidNestedIdValue(node, depth = 0) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const r = findInvalidNestedIdValue(item, depth + 1);
      if (r) return r;
    }
    return null;
  }
  for (const [k, v] of Object.entries(node)) {
    if (STRICT_INT_ID_KEYS.has(k) && v !== undefined && v !== null) {
      const ok = k === 'sequenceNumber' ? isSafeNonNegIntNumber(v) : isValidDraftOrGridIdValue(v);
      if (!ok) {
        if (depth === 0 && k === 'sequenceNumber') return 'invalid_sequence_number';
        if (depth === 0 && k === 'seriesId') return 'invalid_series_id';
        if (depth === 0 && k === 'id') return 'invalid_id';
        return 'invalid_nested_id';
      }
    } else if (v && typeof v === 'object') {
      const r = findInvalidNestedIdValue(v, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

function idToStr(v) {
  return v === undefined || v === null || v === '' ? '' : String(v);
}

function resolveEventGameId(evt) {
  const deltaGames = Array.isArray(evt?.seriesStateDelta?.games) ? evt.seriesStateDelta.games : [];
  const deltaIds = [];
  for (const dg of deltaGames) {
    if (dg && typeof dg === 'object') {
      const s = idToStr(dg.id);
      if (s !== '') deltaIds.push(s);
    }
  }
  const uniqueDeltaIds = [...new Set(deltaIds)];
  if (uniqueDeltaIds.length > 1) {
    return { gameId: '', ambiguous: true, reason: 'multi-game-delta' };
  }
  const deltaId = uniqueDeltaIds[0] || '';
  const actorGameId = idToStr(evt?.actor?.state?.game?.id);
  const targetGameId = idToStr(evt?.target?.state?.game?.id);
  const distinct = [...new Set([deltaId, actorGameId, targetGameId].filter((x) => x !== ''))];
  if (distinct.length > 1) {
    return { gameId: '', ambiguous: true, reason: 'conflicting-game-ids' };
  }
  if (distinct.length === 1) {
    return { gameId: distinct[0], ambiguous: false, reason: null };
  }
  return { gameId: '', ambiguous: false, reason: 'missing-game-id' };
}

function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xFEFF ? text.slice(1) : String(text || '');
}

export function normalizeExplicitSide(raw) {
  if (typeof raw !== 'string') return null;
  const k = raw.trim().toLowerCase();
  if (k === 'blue') return 'blue';
  if (k === 'red') return 'red';
  return null;
}

/**
 * Order-invariant 2-team side resolver:
 *  - explicit:    blue+red or red+blue
 *  - elimination: one explicit + one unknown (valid deduction for the 2nd team)
 *  - unknown:     both missing/unknown -> NO fallback to array order!
 *  - conflict:    duplicate blue+blue or red+red -> NO fallback to array order!
 */
export function resolveTwoTeamSides(tA, sideARaw, tB, sideBRaw) {
  const sA = normalizeExplicitSide(sideARaw);
  const sB = normalizeExplicitSide(sideBRaw);
  if (sA && sB) {
    if (sA === sB) {
      return { sidesKnown: false, sideSource: 'conflict', sideConflict: true, inferredSideTeamId: null, blueTeam: null, redTeam: null };
    }
    return {
      sidesKnown: true,
      sideSource: 'explicit',
      sideConflict: false,
      inferredSideTeamId: null,
      blueTeam: sA === 'blue' ? tA : tB,
      redTeam: sA === 'blue' ? tB : tA
    };
  }
  if (sA && !sB) {
    return {
      sidesKnown: true,
      sideSource: 'elimination',
      sideConflict: false,
      inferredSideTeamId: tB?.id != null ? String(tB.id) : null,
      blueTeam: sA === 'blue' ? tA : tB,
      redTeam: sA === 'blue' ? tB : tA
    };
  }
  if (!sA && sB) {
    return {
      sidesKnown: true,
      sideSource: 'elimination',
      sideConflict: false,
      inferredSideTeamId: tA?.id != null ? String(tA.id) : null,
      blueTeam: sB === 'blue' ? tB : tA,
      redTeam: sB === 'blue' ? tA : tB
    };
  }
  return { sidesKnown: false, sideSource: 'unknown', sideConflict: false, inferredSideTeamId: null, blueTeam: null, redTeam: null };
}

export function normalizeExplicitRole(raw) {
  if (typeof raw !== 'string') return null;
  const k = raw.trim().toUpperCase();
  if (!k) return null;
  if (k === 'TOP') return 'TOP';
  if (k === 'JGL' || k === 'JG' || k === 'JUNGLE' || k === 'JUNGLER') return 'JGL';
  if (k === 'MID' || k === 'MIDDLE' || k === 'MIDLANE') return 'MID';
  if (k === 'ADC' || k === 'BOT' || k === 'BOTTOM' || k === 'CARRY') return 'ADC';
  if (k === 'SUP' || k === 'SUPP' || k === 'SUPPORT' || k === 'UTILITY') return 'SUP';
  return null;
}

export function makeGameKey(title, seriesId, session, gameId) {
  return `${title == null || title === '' ? 'lol' : String(title)}:${seriesId == null || seriesId === '' ? 'unknown' : String(seriesId)}:${String(session ?? 1)}:${gameId == null || gameId === '' ? 'unknown' : String(gameId)}`;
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
    if (v === undefined || v === null) continue;
    if ((k === 'games' || k === 'teams' || k === 'players') && Array.isArray(v)) {
      const existing = Array.isArray(out[k]) ? out[k].map((item) => (item && typeof item === 'object' ? { ...item } : item)) : [];
      const byId = new Map();
      for (const item of existing) {
        if (!item || typeof item !== 'object' || item.id == null || item.id === '') continue;
        byId.set(String(item.id), item);
      }
      for (const patch of v) {
        if (!patch || typeof patch !== 'object' || patch.id == null || patch.id === '') continue;
        const pid = String(patch.id);
        if (byId.has(pid)) {
          byId.set(pid, mergePartialState(byId.get(pid), patch));
        } else {
          byId.set(pid, JSON.parse(JSON.stringify(patch)));
        }
      }
      out[k] = [...byId.values()];
    } else if (k === 'character' && v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      const baseCharId = typeof out[k].id === 'string' ? out[k].id : (isSafeNonNegIntNumber(out[k].id) ? String(out[k].id) : '');
      const patchCharId = typeof v.id === 'string' ? v.id : (isSafeNonNegIntNumber(v.id) ? String(v.id) : '');
      if (baseCharId !== '' && patchCharId !== '' && patchCharId !== baseCharId) {
        out[k] = JSON.parse(JSON.stringify(v));
      } else {
        out[k] = mergePartialState(out[k], v);
      }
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
  let invalidEnvelopes = 0;
  const invalidEnvelopeReasons = {};
  let ambiguousEvents = 0;
  let ambiguousDraftActions = 0;
  let ambiguousTimelineEvents = 0;
  const ambiguousEventReasons = {};
  let orphanedEvents = 0;
  let orphanedDraftActions = 0;
  let orphanedTimelineEvents = 0;
  let truncatedLines = 0;
  let outOfOrderCount = 0;
  let sequenceGaps = 0;
  let missingTimestamps = 0;
  let rollbacks = 0;
  let multiSessionCount = 0;

  const recordInvalidEnvelope = (reason) => {
    invalidEnvelopes++;
    invalidEnvelopeReasons[reason] = (invalidEnvelopeReasons[reason] || 0) + 1;
  };
  const recordAmbiguous = (kind, reason) => {
    ambiguousEvents++;
    if (kind === 'draft') ambiguousDraftActions++;
    else if (kind === 'timeline') ambiguousTimelineEvents++;
    ambiguousEventReasons[reason] = (ambiguousEventReasons[reason] || 0) + 1;
  };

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
      seenGameIds: new Set(),
      rolledBackGameIds: new Set(),
      hasGameRollback: false,
      sawMultiGameSnapshot: false,
      playerRosterByGame: new Map()
    };
    mergedState = null;
  };

  const trackObservedGameIds = (sessionObj, evtObj) => {
    if (!sessionObj || !evtObj || typeof evtObj !== 'object') return;
    const recordGamesList = (arr) => {
      if (!Array.isArray(arr)) return;
      let objCount = 0;
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        objCount++;
        const gid = idToStr(item.id);
        if (gid !== '') sessionObj.seenGameIds.add(gid);
      }
      if (objCount > 1) sessionObj.sawMultiGameSnapshot = true;
    };
    recordGamesList(evtObj.seriesState?.games);
    recordGamesList(evtObj.seriesStateDelta?.games);
    const ag = idToStr(evtObj.actor?.state?.game?.id);
    if (ag !== '') sessionObj.seenGameIds.add(ag);
    const tg = idToStr(evtObj.target?.state?.game?.id);
    if (tg !== '') sessionObj.seenGameIds.add(tg);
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
    if (!env || typeof env !== 'object' || Array.isArray(env)) {
      truncatedLines++;
      return;
    }

    // Explicit conservative type policy: reject malformed envelopes BEFORE touching session state,
    // dedup sets, sequence tracking, or timestamps; optional omitted/null fields stay compatible.
    const rawNumReason = findInvalidRawJsonIdReason(line);
    if (rawNumReason) {
      recordInvalidEnvelope(rawNumReason);
      return;
    }
    const rawSeq = env.sequenceNumber;
    if (rawSeq !== undefined && rawSeq !== null && !isSafeNonNegIntNumber(rawSeq)) {
      recordInvalidEnvelope('invalid_sequence_number');
      return;
    }
    const rawEvents = env.events;
    if (rawEvents !== undefined && rawEvents !== null && !Array.isArray(rawEvents)) {
      recordInvalidEnvelope('invalid_events');
      return;
    }
    const rawId = env.id;
    if (rawId !== undefined && rawId !== null && !isValidDraftOrGridIdValue(rawId)) {
      recordInvalidEnvelope('invalid_id');
      return;
    }
    const rawSeriesId = env.seriesId;
    if (rawSeriesId !== undefined && rawSeriesId !== null && !isValidDraftOrGridIdValue(rawSeriesId)) {
      recordInvalidEnvelope('invalid_series_id');
      return;
    }
    const nestedReason = findInvalidNestedIdValue(env, 0);
    if (nestedReason) {
      recordInvalidEnvelope(nestedReason);
      return;
    }

    const hasExplicitSeriesId = rawSeriesId !== undefined && rawSeriesId !== null && rawSeriesId !== '';
    const seriesId = hasExplicitSeriesId ? String(rawSeriesId) : (currentSession?.seriesId || 'unknown');
    const seq = rawSeq == null ? 0 : rawSeq;
    const events = rawEvents == null ? [] : rawEvents;

    // Split multi-session feeds when `sequenceNumber` resets to 1 with `grid-started-feed`
    const hasStart = events.some((e) => e && typeof e === 'object' && !Array.isArray(e) && e.type === 'grid-started-feed');
    // A replayed start must never finalize the active session.
    const envId = rawId == null ? null : String(rawId);
    if (envId && seenEnvelopeIds.has(envId)) {
      duplicateEnvelopes++;
      return;
    }
    const isSessionReset = !currentSession || (seq === 1 && hasStart);
    if (!isSessionReset && hasExplicitSeriesId && String(rawSeriesId) !== currentSession.seriesId) {
      recordInvalidEnvelope('series_id_mismatch');
      return;
    }
    if (isSessionReset) {
      startSession(hasExplicitSeriesId ? String(rawSeriesId) : 'unknown');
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
      if (!evt || typeof evt !== 'object' || Array.isArray(evt)) continue;
      totalEvents++;
      const t = String(evt.type || '');
      trackObservedGameIds(currentSession, evt);

      // Explicit rollback events (`!`)
      if (t.includes('-!')) {
        rollbacks++;
        currentSession.rollbackCount++;
        const rbTargetId = idToStr(evt.target?.id);
        if (t === 'series-!started-game') {
          currentSession.hasGameRollback = true;
          if (rbTargetId !== '') {
            currentSession.seenGameIds.add(rbTargetId);
            currentSession.rolledBackGameIds.add(rbTargetId);
            rolledBackGameKeys.add(makeGameKey('lol', currentSession.seriesId, currentSession.sessionNumber, rbTargetId));
          }
        }
        if (rollbackSamples.length < 10) {
          rollbackSamples.push({ occurredAt: env.occurredAt || null, seq, type: t, targetId: rbTargetId });
        }
        continue;
      }

      // Full snapshot replaces; partial merges cleanly by entity ID!
      const isPlainState = evt.seriesState && typeof evt.seriesState === 'object' && !Array.isArray(evt.seriesState);
      if (evt.includesFullState === true && isPlainState) {
        currentSession.finalState = evt.seriesState;
        currentSession.mergedState = JSON.parse(JSON.stringify(evt.seriesState));
        mergedState = currentSession.mergedState;
      } else if (isPlainState) {
        mergedState = mergePartialState(mergedState, evt.seriesState);
        if (currentSession.mergedState) currentSession.mergedState = mergePartialState(currentSession.mergedState, evt.seriesState);
      }

      if (t === 'team-picked-character' || t === 'team-banned-character') {
        const gRes = resolveEventGameId(evt);
        if (gRes.ambiguous) {
          recordAmbiguous('draft', gRes.reason);
        } else {
          const charIdRaw = idToStr(evt.target?.id);
          const charNameRaw = typeof evt.target?.state?.name === 'string' && evt.target.state.name.trim() ? evt.target.state.name : '';
          currentSession.draftActions.push({
            occurredAt: env.occurredAt || null,
            gameId: gRes.gameId,
            action: t.includes('picked') ? 'pick' : 'ban',
            teamId: idToStr(evt.actor?.id),
            teamName: evt.actor?.state?.name || '',
            characterId: charIdRaw || null,
            rawCharacterName: charNameRaw || null,
            hasExplicitCharacterName: Boolean(charNameRaw),
            characterName: charNameRaw || charIdRaw
          });
        }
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
        const gRes = resolveEventGameId(evt);
        if (gRes.ambiguous) {
          recordAmbiguous('timeline', gRes.reason);
        } else {
          const pos = evt.actor?.state?.game?.position || evt.target?.state?.game?.position || evt.actor?.state?.position || evt.target?.state?.position || null;
          currentSession.timelineEvents.push({
            occurredAt: env.occurredAt || null,
            gameId: gRes.gameId,
            seq,
            type: t,
            actorName: evt.actor?.state?.name || '',
            targetName: evt.target?.state?.name || '',
            teamSide: normalizeExplicitSide(evt.actor?.state?.side) || normalizeExplicitSide(evt.target?.state?.side) || 'unknown',
            x: Number.isFinite(pos?.x) ? pos.x : null,
            y: Number.isFinite(pos?.y) ? pos.y : null,
            detail: `${evt.actor?.state?.name || 'actor'} → ${t.replace('player-completed-', '').replace('player-', '')}`
          });
        }
      }

      if (t === 'player-joined-game' || t === 'team-substituted-player') {
        const subId = idToStr(evt.actor?.id) || idToStr(evt.target?.id);
        substitutions.push({ seq, type: t, playerId: subId, occurredAt: env.occurredAt || null });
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
      const gamesArr = Array.isArray(s.finalState.games) ? s.finalState.games : [];
      // Unattributed (missing gameId) events are ONLY unambiguous when the session observed
      // at most one game ID matching the sole final game and had NO game rollback or multi-game
      // snapshot (prevents orphaned events from attaching to a replacement/surviving game!).
      const allSessionGames = gamesArr.filter((g) => g && typeof g === 'object');
      const finalGameIdSet = new Set(allSessionGames.map((g) => idToStr(g.id)).filter((x) => x !== ''));
      const hasReplacedSeenGame = [...s.seenGameIds].some((id) => !finalGameIdSet.has(id));
      const soleFinalId = allSessionGames.length === 1 ? idToStr(allSessionGames[0].id) : '';
      const soleGameUnambiguous =
        allSessionGames.length === 1 &&
        !s.sawMultiGameSnapshot &&
        !s.hasGameRollback &&
        s.rolledBackGameIds.size === 0 &&
        !hasReplacedSeenGame &&
        (s.seenGameIds.size === 0 || (s.seenGameIds.size === 1 && soleFinalId !== '' && s.seenGameIds.has(soleFinalId)));
      const isOrphanContext = s.hasGameRollback || s.rolledBackGameIds.size > 0 || hasReplacedSeenGame;
      if (!soleGameUnambiguous) {
        for (const d of s.draftActions) {
          if (d.gameId === '') {
            recordAmbiguous('draft', 'missing-game-id');
            if (isOrphanContext) { orphanedEvents++; orphanedDraftActions++; }
          }
        }
        for (const e of s.timelineEvents) {
          if (e.gameId === '') {
            recordAmbiguous('timeline', 'missing-game-id');
            if (isOrphanContext) { orphanedEvents++; orphanedTimelineEvents++; }
          }
        }
      }
      const mergedGamesById = new Map();
      if (s.mergedState && Array.isArray(s.mergedState.games)) {
        for (const mg of s.mergedState.games) {
          const mid = mg && typeof mg === 'object' ? idToStr(mg.id) : '';
          if (mid !== '') mergedGamesById.set(mid, mg);
        }
      }
      for (const g of allSessionGames) {
        const gKey = makeGameKey('lol', s.seriesId, s.sessionNumber, g.id);
        if (rolledBackGameKeys.has(gKey)) continue;
        const gIdStr = idToStr(g.id);
        const mg = gIdStr !== '' ? mergedGamesById.get(gIdStr) : null;
        const mgTeamsById = new Map(
          (mg && Array.isArray(mg.teams) ? mg.teams : [])
            .filter((t) => t && typeof t === 'object' && idToStr(t.id) !== '')
            .map((t) => [idToStr(t.id), t])
        );
        const matchEvt = (item) => (item.gameId !== '' ? (gIdStr !== '' && item.gameId === gIdStr) : soleGameUnambiguous);
        validGames.push({
          gameKey: gKey,
          seriesId: s.seriesId,
          session: s.sessionNumber,
          gameId: gIdStr !== '' ? gIdStr : 'unknown',
          gameNumber: g.sequenceNumber == null ? validGames.length + 1 : Number(g.sequenceNumber),
          finished: typeof g.finished === 'boolean' ? g.finished : null,
          mapBounds: g.map?.bounds || null,
          teams: (g.teams || []).map((tm) => {
            const tmId = idToStr(tm.id);
            const mTm = mgTeamsById.get(tmId);
            const mPlayersById = new Map(
              (mTm && Array.isArray(mTm.players) ? mTm.players : [])
                .filter((mp) => mp && typeof mp === 'object' && idToStr(mp.id) !== '')
                .map((mp) => [idToStr(mp.id), mp])
            );
            return {
              id: tmId,
              name: tm.name || mTm?.name || tmId,
              side: normalizeExplicitSide(tm.side) || normalizeExplicitSide(mTm?.side) || 'unknown',
              score: typeof tm.score === 'number' ? tm.score : (typeof mTm?.score === 'number' ? mTm.score : null),
              won: typeof tm.won === 'boolean' ? tm.won : (typeof mTm?.won === 'boolean' ? mTm.won : null),
              players: (tm.players || []).map((p) => {
                const pid = idToStr(p.id);
                const mp = pid !== '' ? mPlayersById.get(pid) : null;
                const charObj = (mp?.character && typeof mp.character === 'object' && !Array.isArray(mp.character))
                  ? mp.character
                  : (p.character && typeof p.character === 'object' && !Array.isArray(p.character) ? p.character : null);
                const charIdStr = idToStr(charObj?.id);
                const charNameStr = typeof charObj?.name === 'string' && charObj.name.trim() ? charObj.name : null;
                const explicitRole =
                  normalizeExplicitRole(p.role ?? p.lane ?? (typeof p.position === 'string' ? p.position : null)) ||
                  normalizeExplicitRole(mp?.role ?? mp?.lane ?? (typeof mp?.position === 'string' ? mp.position : null));
                return {
                  id: pid,
                  name: p.name || mp?.name || pid,
                  role: explicitRole,
                  characterId: charIdStr !== '' ? charIdStr : null,
                  characterName: charNameStr,
                  champion: charNameStr || 'Unknown',
                  kills: typeof p.kills === 'number' ? p.kills : (typeof mp?.kills === 'number' ? mp.kills : null),
                  deaths: typeof p.deaths === 'number' ? p.deaths : (typeof mp?.deaths === 'number' ? mp.deaths : null),
                  assists: typeof p.killAssistsGiven === 'number' ? p.killAssistsGiven : (typeof mp?.killAssistsGiven === 'number' ? mp.killAssistsGiven : null)
                };
              })
            };
          }),
          draftActions: s.draftActions.filter(matchEvt),
          timelineEvents: s.timelineEvents.filter(matchEvt)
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
      invalidEnvelopes,
      invalidEnvelopeReasons,
      ambiguousEvents,
      ambiguousDraftActions,
      ambiguousTimelineEvents,
      ambiguousEventReasons,
      orphanedEvents,
      orphanedDraftActions,
      orphanedTimelineEvents,
      truncatedLines,
      outOfOrderCount,
      sequenceGaps,
      missingTimestamps,
      substitutionsCount: substitutions.length,
      substitutions,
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
