/**
 * Browser-local Saved Scouting Workspaces & Bo5 Draft Vault (`localStorage`).
 * Differentiates empty vs unreadable/corrupted storage, never overwrites on read errors
 * or no-op deletes, and preserves unrecognized legacy records untouched.
 */
const VAULT_KEY = 'nexusforge_saved_series_v1';
export const MAX_VAULT_ENTRIES = 15;
const isVaultRecord = (e) => Boolean(e && typeof e === 'object' && !Array.isArray(e) && typeof e.id === 'string' && e.id.length > 0);
const summarizeEvict = (e) => e ? { id: e.id, name: e.name || e.id, savedAt: e.savedAt || '' } : null;

export function inspectSavedVault() {
  let raw;
  try {
    raw = localStorage.getItem(VAULT_KEY);
  } catch (err) {
    return { ok: false, empty: false, reason: 'read-error', error: err?.message || 'Storage read error', entries: [], validEntries: [], legacyCount: 0, maxEntries: MAX_VAULT_ENTRIES, atLimit: false, evictCount: 0, willEvict: null };
  }
  if (raw === null || raw === '') {
    return { ok: true, empty: true, reason: null, error: null, entries: [], validEntries: [], legacyCount: 0, maxEntries: MAX_VAULT_ENTRIES, atLimit: false, evictCount: 0, willEvict: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, empty: false, reason: 'corrupt-json', error: err?.message || 'Invalid JSON', entries: [], validEntries: [], legacyCount: 0, maxEntries: MAX_VAULT_ENTRIES, atLimit: false, evictCount: 0, willEvict: null };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, empty: false, reason: 'invalid-format', error: 'Vault root is not an array', entries: [], validEntries: [], legacyCount: 0, maxEntries: MAX_VAULT_ENTRIES, atLimit: false, evictCount: 0, willEvict: null };
  }
  const validEntries = parsed.filter(isVaultRecord);
  const atLimit = validEntries.length >= MAX_VAULT_ENTRIES;
  const evictCount = atLimit ? (validEntries.length - MAX_VAULT_ENTRIES + 1) : 0;
  return {
    ok: true,
    empty: parsed.length === 0,
    reason: null,
    error: null,
    entries: parsed,
    validEntries,
    legacyCount: parsed.length - validEntries.length,
    maxEntries: MAX_VAULT_ENTRIES,
    atLimit,
    evictCount,
    willEvict: atLimit ? summarizeEvict(validEntries[MAX_VAULT_ENTRIES - 1]) : null
  };
}

export function listSavedSeries() {
  return inspectSavedVault().validEntries;
}

export function saveSeriesSnapshot(name, series, teamAName, teamBName, decisions = [], options = {}) {
  const allowEvict = options?.allowEvict !== false;
  const entry = {
    id: `sv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: String(name || `${teamAName} vs ${teamBName}`).slice(0, 64),
    savedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    mode: series.mode,
    bestOf: series.bestOf,
    gamesCompleted: series.completedGames.length,
    decisions: Array.isArray(decisions) ? JSON.parse(JSON.stringify(decisions)) : [],
    snapshot: JSON.parse(JSON.stringify(series))
  };
  const state = inspectSavedVault();
  if (!state.ok) {
    // Never overwrite unreadable/corrupted storage when reading failed
    return { ...entry, persisted: false, error: state.reason };
  }
  const evictedRaw = state.atLimit ? state.validEntries.slice(MAX_VAULT_ENTRIES - 1) : [];
  if (state.atLimit && !allowEvict) {
    return { ...entry, persisted: false, error: 'vault-full', wouldEvict: summarizeEvict(evictedRaw[0]), wouldEvictCount: evictedRaw.length };
  }
  // Keep newest MAX_VAULT_ENTRIES recognized entries while preserving all legacy/unknown records untouched
  let validSeen = 0;
  const trimmed = [entry, ...state.entries].filter((e) => {
    if (isVaultRecord(e)) {
      validSeen++;
      return validSeen <= MAX_VAULT_ENTRIES;
    }
    return true;
  });
  try {
    localStorage.setItem(VAULT_KEY, JSON.stringify(trimmed));
    return {
      ...entry,
      persisted: true,
      error: null,
      legacyPreserved: state.legacyCount,
      evicted: summarizeEvict(evictedRaw[0]),
      evictedCount: evictedRaw.length
    };
  } catch (err) {
    const quota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''));
    return { ...entry, persisted: false, error: quota ? 'quota-exceeded' : 'write-error' };
  }
}

export function deleteSavedSeriesDetailed(id) {
  const state = inspectSavedVault();
  if (!state.ok) {
    // Never overwrite unreadable/corrupted storage on delete
    return { ok: false, deleted: false, persisted: false, error: state.reason, entries: [] };
  }
  const exists = typeof id === 'string' && state.entries.some((e) => isVaultRecord(e) && e.id === id);
  if (!exists) {
    // No-op when id is missing: never write or disturb legacy records
    return { ok: true, deleted: false, persisted: false, error: null, entries: state.validEntries, legacyPreserved: state.legacyCount };
  }
  const nextRaw = state.entries.filter((e) => !(isVaultRecord(e) && e.id === id));
  try {
    localStorage.setItem(VAULT_KEY, JSON.stringify(nextRaw));
    return { ok: true, deleted: true, persisted: true, error: null, entries: nextRaw.filter(isVaultRecord), legacyPreserved: state.legacyCount };
  } catch (err) {
    const quota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''));
    return { ok: false, deleted: false, persisted: false, error: quota ? 'quota-exceeded' : 'write-error', entries: state.validEntries };
  }
}

export function deleteSavedSeries(id) {
  return deleteSavedSeriesDetailed(id).entries;
}
