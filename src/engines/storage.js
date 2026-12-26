/**
 * Browser-local Saved Scouting Workspaces & Bo5 Draft Vault (`localStorage`).
 */
const VAULT_KEY = 'nexusforge_saved_series_v1';

export function listSavedSeries() {
  try { return JSON.parse(localStorage.getItem(VAULT_KEY) || '[]'); } catch { return []; }
}

export function saveSeriesSnapshot(name, series, teamAName, teamBName, decisions = []) {
  const list = listSavedSeries();
  const entry = {
    id: `sv-${Date.now()}`,
    name: String(name || `${teamAName} vs ${teamBName}`).slice(0, 64),
    savedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    mode: series.mode,
    bestOf: series.bestOf,
    gamesCompleted: series.completedGames.length,
    decisions: Array.isArray(decisions) ? JSON.parse(JSON.stringify(decisions)) : [],
    snapshot: JSON.parse(JSON.stringify(series))
  };
  list.unshift(entry);
  try { localStorage.setItem(VAULT_KEY, JSON.stringify(list.slice(0, 15))); } catch {}
  return entry;
}

export function deleteSavedSeries(id) {
  const next = listSavedSeries().filter((e) => e.id !== id);
  try { localStorage.setItem(VAULT_KEY, JSON.stringify(next)); } catch {}
  return next;
}
