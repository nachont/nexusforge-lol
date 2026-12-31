/**
 * Optional BYOK OpenAI-compatible AI Coaching Analyst (v5).
 * LICENSE & PRIVACY GUARD:
 *   When `protectedData === true` (official local GRID data active), outbound external API calls
 *   are STRICTLY DISABLED — coaching briefs run 100% locally via the deterministic engine!
 * Null-safe: missing telemetry metrics report explicitly as `N/A`.
 */
import { formatMetric } from './statistical-confidence.js';

const KEY_STORE = 'nexusforge_byok_v1';

export function loadCoachProfile() {
  try { return JSON.parse(localStorage.getItem(KEY_STORE) || 'null'); } catch { return null; }
}
export function saveCoachProfile(prof) {
  try {
    if (!prof) { localStorage.removeItem(KEY_STORE); return true; }
    localStorage.setItem(KEY_STORE, JSON.stringify({
      baseUrl: String(prof.baseUrl || '').replace(/\/+$/, ''),
      model: String(prof.model || '').trim(),
      apiKey: String(prof.apiKey || '').trim()
    }));
    return true;
  } catch {
    return false;
  }
}

export function isAllowedByokUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]');
  } catch {
    return false;
  }
}

export async function generateCoachingBrief({ teamA, teamB, metricsA, metricsB, mc, draftMode, protectedData = true }) {
  const prof = loadCoachProfile();
  const gdA = formatMetric(metricsA.provenance?.gd15, '', true);
  const gdB = formatMetric(metricsB.provenance?.gd15, '', true);
  const fgA = formatMetric(metricsA.provenance?.firstGrub, '%');
  const fgB = formatMetric(metricsB.provenance?.firstGrub, '%');
  const bcA = formatMetric(metricsA.provenance?.baronConv, '%');
  const bcB = formatMetric(metricsB.provenance?.baronConv, '%');

  const facts = {
    mode: draftMode,
    teamA: { name: teamA.name, obsWr: metricsA.winRate, adjWr: metricsA.adjWinRate, gd15: gdA, firstGrub: fgA, baronConv: bcA, bo5EstDraftAdv: mc?.teamA.seriesWinPct ?? null },
    teamB: { name: teamB.name, obsWr: metricsB.winRate, adjWr: metricsB.adjWinRate, gd15: gdB, firstGrub: fgB, baronConv: bcB, bo5EstDraftAdv: mc?.teamB.seriesWinPct ?? null, topBans: (metricsB.targetBans || []).slice(0, 4).map((b) => `${b.name} (${b.role}, adj ${b.adjWinRate == null ? 'N/A' : b.adjWinRate + '%'} WR, ${b.confidence} conf, priority ${b.priority})`) },
    poisonPills: (mc?.poisonPills || []).slice(0, 3)
  };

  const hasCreds = Boolean(prof?.baseUrl && prof?.model && prof?.apiKey);
  const blockedInsecureUrl = protectedData === false && hasCreds && !isAllowedByokUrl(prof.baseUrl);
  if (protectedData === false && hasCreds && !blockedInsecureUrl) {
    try {
      const res = await fetch(`${prof.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${prof.apiKey}` },
        body: JSON.stringify({
          model: prof.model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: 'You are a Tier-1 League of Legends Head Coach preparing a concise Fearless Draft Bo5 game plan. Cite ONLY exact numbers from the provided JSON facts; keep N/A values as N/A.' },
            { role: 'user', content: `Generate a punchy 4-bullet pre-match coaching brief:\n${JSON.stringify(facts, null, 2)}` }
          ]
        })
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content;
        if (text) return { mode: 'byok', model: prof.model, text };
      }
    } catch {
      // Fall through cleanly to local deterministic brief
    }
  }

  let tempoBullet;
  if (metricsA.avgGd15 !== null && metricsB.avgGd15 !== null) {
    const gdEdge = metricsA.avgGd15 >= metricsB.avgGd15 ? teamA.tag : teamB.tag;
    tempoBullet = `• **Early-Game Tempo Edge:** **${gdEdge}** leads GD@15 (${teamA.tag} ${gdA} vs ${teamB.tag} ${gdB}). First VoidGrubs: ${teamA.tag} ${fgA} vs ${teamB.tag} ${fgB}.`;
  } else {
    tempoBullet = `• **Early-Game Tempo Edge:** **N/A** (event feed required for GD@15 and objective control — no zeros fabricated).`;
  }

  const topBan = metricsB.targetBans?.[0];
  const pill = mc?.poisonPills?.[0];
  const banBullet = topBan
    ? `• **Primary Target Ban:** Ban **${topBan.name}** (${topBan.role}, obs ${topBan.winRate === null ? 'N/A' : `${topBan.winRate}%`} → **${topBan.adjWinRate == null ? 'N/A' : topBan.adjWinRate + '%'} adj**, ${topBan.confidence} conf, ${topBan.games}g, priority **${topBan.priority}**).`
    : `• **Primary Target Ban:** N/A (no champion history found for ${teamB.tag}).`;

  const mcBullet = mc
    ? `• **Fearless Series Outlook (Experimental):** ${mc.iterations ?? 'N/A'} sims estimate **${teamA.tag} ${mc.teamA?.seriesWinPct == null ? 'N/A' : mc.teamA.seriesWinPct + '%'}** vs **${teamB.tag} ${mc.teamB?.seriesWinPct == null ? 'N/A' : mc.teamB.seriesWinPct + '%'}** (SE ±${mc.samplingSePct == null ? 'N/A' : mc.samplingSePct + '%'}). ${pill ? `Poison-pill ban **${pill.champId}** targets ${teamB.tag}'s ${pill.role} pool (${pill.oppPoolSize} comfort picks).` : ''}`
    : `• **Fearless Series Outlook (Experimental):** **N/A** (simulation not run, incompatible, or incomplete team pools).`;

  const closeBullet = (metricsA.baronConvPct !== null && metricsB.baronConvPct !== null)
    ? `• **Objective Closing:** ${teamA.tag} converts Baron ${bcA} vs ${teamB.tag} ${bcB}. Secure vision 45s before Nashor spawn.`
    : `• **Objective Closing:** Baron conversion **N/A** in current dataset mode (requires GRID event feed telemetry).`;

  return {
    mode: protectedData ? 'local-privacy-guard' : 'deterministic',
    model: protectedData ? 'Local Deterministic Coach (GRID Privacy Guard Active)' : 'NexusForge Deterministic Coach v5.0',
    ...(blockedInsecureUrl ? { blockedReason: 'insecure-url' } : {}),
    text: [tempoBullet, banBullet, mcBullet, closeBullet].join('\n\n')
  };
}
