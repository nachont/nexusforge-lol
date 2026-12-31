/**
 * Browser-local Tactical VOD-Review Notes pinned to exact Summoner's Rift (gameId, sec, x, y).
 * Exported automatically inside the printable War-Room HTML Brief!
 * Preserves unknown/legacy entries and never overwrites unreadable/corrupted storage.
 */
const NOTES_KEY = 'nexusforge_rift_notes_v1';
const isNoteRecord = (n) => Boolean(n && typeof n === 'object' && !Array.isArray(n) && typeof n.id === 'string' && n.id.length > 0 && typeof n.gameId === 'string');

export function inspectRiftNotes() {
  let raw;
  try {
    raw = localStorage.getItem(NOTES_KEY);
  } catch (err) {
    return { ok: false, empty: false, reason: 'read-error', error: err?.message || 'Storage read error', entries: [], validEntries: [], legacyCount: 0 };
  }
  if (raw === null || raw === '') {
    return { ok: true, empty: true, reason: null, error: null, entries: [], validEntries: [], legacyCount: 0 };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, empty: false, reason: 'corrupt-json', error: err?.message || 'Invalid JSON', entries: [], validEntries: [], legacyCount: 0 };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, empty: false, reason: 'invalid-format', error: 'Notes root is not an array', entries: [], validEntries: [], legacyCount: 0 };
  }
  const validEntries = parsed.filter(isNoteRecord);
  return { ok: true, empty: parsed.length === 0, reason: null, error: null, entries: parsed, validEntries, legacyCount: parsed.length - validEntries.length };
}

export function loadRiftNotes() {
  return inspectRiftNotes().validEntries;
}

export function addRiftNote({ gameId, sec, x, y, text, tag = 'MACRO', source = null }) {
  const safeSec = Math.max(0, Number.isFinite(Number(sec)) ? Math.round(Number(sec)) : 0);
  const note = {
    id: `rn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    gameId: String(gameId),
    ...(source ? { source: String(source) } : {}),
    sec: safeSec,
    clock: `${String(Math.floor(safeSec / 60)).padStart(2, '0')}:${String(safeSec % 60).padStart(2, '0')}`,
    x: Number.isFinite(Number(x)) ? Math.round(Number(x)) : 0,
    y: Number.isFinite(Number(y)) ? Math.round(Number(y)) : 0,
    tag,
    text: String(text || '').trim().slice(0, 180),
    createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ')
  };
  if (!note.text) return null;
  const state = inspectRiftNotes();
  if (!state.ok) return { ...note, persisted: false, error: state.reason };
  let validSeen = 0;
  const trimmed = [note, ...state.entries].filter((e) => {
    if (isNoteRecord(e)) {
      validSeen++;
      return validSeen <= 50;
    }
    return true;
  });
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(trimmed));
    return { ...note, persisted: true, error: null };
  } catch (err) {
    const quota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''));
    return { ...note, persisted: false, error: quota ? 'quota-exceeded' : 'write-error' };
  }
}

export function deleteRiftNoteDetailed(id) {
  const state = inspectRiftNotes();
  if (!state.ok) return { ok: false, deleted: false, persisted: false, error: state.reason, entries: [] };
  const exists = typeof id === 'string' && state.entries.some((n) => isNoteRecord(n) && n.id === id);
  if (!exists) return { ok: true, deleted: false, persisted: false, error: null, entries: state.validEntries };
  const nextRaw = state.entries.filter((n) => !(isNoteRecord(n) && n.id === id));
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(nextRaw));
    return { ok: true, deleted: true, persisted: true, error: null, entries: nextRaw.filter(isNoteRecord) };
  } catch (err) {
    const quota = err?.name === 'QuotaExceededError' || /quota/i.test(String(err?.message || ''));
    return { ok: false, deleted: false, persisted: false, error: quota ? 'quota-exceeded' : 'write-error', entries: state.validEntries };
  }
}

export function deleteRiftNote(id) {
  return deleteRiftNoteDetailed(id).entries;
}

export function getNotesForGame(gameId, { source = null } = {}) {
  const key = String(gameId);
  const wantSrc = source ? String(source) : null;
  return loadRiftNotes().filter((n) => {
    if (n.gameId !== key) return false;
    if (wantSrc && typeof n.source === 'string' && n.source !== '' && n.source !== wantSrc) return false;
    return true;
  });
}
