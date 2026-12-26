/**
 * Browser-local Tactical VOD-Review Notes pinned to exact Summoner's Rift (gameId, sec, x, y).
 * Exported automatically inside the printable War-Room HTML Brief!
 */
const NOTES_KEY = 'nexusforge_rift_notes_v1';

export function loadRiftNotes() {
  try { return JSON.parse(localStorage.getItem(NOTES_KEY) || '[]'); } catch { return []; }
}

export function addRiftNote({ gameId, sec, x, y, text, tag = 'MACRO' }) {
  const notes = loadRiftNotes();
  const note = {
    id: `rn-${Date.now()}-${notes.length + 1}`,
    gameId: String(gameId),
    sec: Math.round(sec),
    clock: `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.round(sec) % 60).padStart(2, '0')}`,
    x: Math.round(x),
    y: Math.round(y),
    tag,
    text: String(text || '').trim().slice(0, 180),
    createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ')
  };
  if (!note.text) return null;
  notes.unshift(note);
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes.slice(0, 50))); } catch {}
  return note;
}

export function deleteRiftNote(id) {
  const next = loadRiftNotes().filter((n) => n.id !== id);
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(next)); } catch {}
  return next;
}

export function getNotesForGame(gameId) {
  return loadRiftNotes().filter((n) => n.gameId === String(gameId));
}
