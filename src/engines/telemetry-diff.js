/**
 * Patch-over-Patch Meta Shift Analyzer (v5 — null-safe for metadata-only imports).
 */
import { CHAMP_MAP } from '../data/champions.js';

export function computeMetaShift(dataset, patchA = '26.1', patchB = '26.2') {
  const agg = (patch) => {
    const games = (dataset?.games || []).filter((g) => g && g.valid !== false && g.patch === patch);
    let hasBans = false;
    const map = new Map();
    for (const g of games) {
      let ws = g.winnerSide === 'blue' || g.winnerSide === 'red' ? g.winnerSide : null;
      if (ws && g.winnerTeamId != null && g.winnerTeamId !== '' && g.blueTeamId && g.redTeamId && g.blueTeamId !== g.redTeamId) {
        const idSide = String(g.winnerTeamId) === String(g.blueTeamId) ? 'blue' : String(g.winnerTeamId) === String(g.redTeamId) ? 'red' : null;
        if (idSide && idSide !== ws) ws = null;
      }
      for (const s of ['blue', 'red']) {
        const picks = (s === 'blue' ? g.bluePicks : g.redPicks) || [];
        const bans = s === 'blue' ? g.blueBans : g.redBans;
        const won = ws ? ws === s : null;
        for (const p of picks) {
          if (!map.has(p.champId)) map.set(p.champId, { picks: 0, decided: 0, wins: 0, bans: 0 });
          const st = map.get(p.champId);
          st.picks++;
          if (won !== null) { st.decided++; if (won) st.wins++; }
        }
        if (Array.isArray(bans)) {
          hasBans = true;
          for (const b of bans) {
            if (!map.has(b)) map.set(b, { picks: 0, decided: 0, wins: 0, bans: 0 });
            map.get(b).bans++;
          }
        }
      }
    }
    return { total: games.length, hasBans, map };
  };

  const a = agg(patchA);
  const b = agg(patchB);
  const allChamps = new Set([...a.map.keys(), ...b.map.keys()]);
  const rows = [];

  for (const cid of allChamps) {
    const sa = a.map.get(cid) || { picks: 0, decided: 0, wins: 0, bans: 0 };
    const sb = b.map.get(cid) || { picks: 0, decided: 0, wins: 0, bans: 0 };
    const presA = a.total ? Math.round(((sa.picks + sa.bans) / a.total) * 100) : null;
    const presB = b.total ? Math.round(((sb.picks + sb.bans) / b.total) * 100) : null;
    const wrA = sa.decided ? Math.round((sa.wins / sa.decided) * 100) : null;
    const wrB = sb.decided ? Math.round((sb.wins / sb.decided) * 100) : null;
    rows.push({
      champId: cid,
      name: CHAMP_MAP.get(cid)?.name || cid,
      presA,
      presB,
      presDelta: (presA !== null && presB !== null) ? presB - presA : null,
      wrA,
      wrB,
      wrDelta: (wrA !== null && wrB !== null) ? wrB - wrA : null,
      picksB: sb.picks
    });
  }

  return {
    patchA,
    patchB,
    gamesA: a.total,
    gamesB: b.total,
    hasBans: a.hasBans || b.hasBans,
    available: a.total > 0 && b.total > 0,
    rising: [...rows].filter((x) => x.presDelta !== null).sort((x, y) => y.presDelta - x.presDelta).slice(0, 6),
    falling: [...rows].filter((x) => x.presDelta !== null).sort((x, y) => x.presDelta - y.presDelta).slice(0, 6)
  };
}
