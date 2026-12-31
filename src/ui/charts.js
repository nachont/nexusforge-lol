/**
 * Zero-dependency pure-SVG esports telemetry visualization suite (v5 — null-safe & conditional curves).
 */
import { ARCHETYPE_AXES } from '../data/champions.js';

const escXml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderRadarSvg(blueAxes, redAxes, blueLabel = 'BLUE', redLabel = 'RED') {
  const cx = 160, cy = 136, r = 92;
  const n = ARCHETYPE_AXES.length;
  const pt = (idx, val) => {
    const angle = (Math.PI * 2 * idx) / n - Math.PI / 2;
    const dist = (Math.min(10, Math.max(0, val)) / 10) * r;
    return [cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist];
  };

  const rings = [2.5, 5, 7.5, 10].map((v) => {
    const pts = ARCHETYPE_AXES.map((_, i) => pt(i, v).join(',')).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>`;
  }).join('');

  const spokes = ARCHETYPE_AXES.map((ax, i) => {
    const [x2, y2] = pt(i, 10);
    const [lx, ly] = pt(i, 12.1);
    return `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="rgba(148,163,184,0.18)" stroke-width="1"/>
            <text x="${lx}" y="${ly + 3}" text-anchor="middle" fill="#cbd5e1" font-size="10.5" font-weight="600">${ax.label}</text>`;
  }).join('');

  const poly = (axes, color) => {
    const pts = ARCHETYPE_AXES.map((ax, i) => pt(i, axes?.[ax.key] || 0).join(',')).join(' ');
    return `<polygon points="${pts}" fill="${color}30" stroke="${color}" stroke-width="2"/>`;
  };

  const radarTitle = `${escXml(blueLabel)} vs ${escXml(redLabel)} composition radar chart`;
  return `<svg role="img" aria-label="${radarTitle}" viewBox="0 0 320 272" style="width:100%; max-width:340px; display:block; margin:0 auto;">
    <title>${radarTitle}</title>
    ${rings}${spokes}
    ${poly(blueAxes, '#00aeef')}
    ${poly(redAxes, '#f43f5e')}
    <g font-size="10.5" font-weight="700">
      <rect x="82" y="254" width="10" height="10" rx="2" fill="#00aeef"/><text x="97" y="263" fill="#e2e8f0">${escXml(blueLabel)}</text>
      <rect x="176" y="254" width="10" height="10" rx="2" fill="#f43f5e"/><text x="191" y="263" fill="#e2e8f0">${escXml(redLabel)}</text>
    </g>
  </svg>`;
}

export function renderGoldDiffSvg(goldCurve, currentMinute = 999) {
  if (!goldCurve?.length) {
    return `<div style="padding:36px 18px; text-align:center; color:#94a3b8; font-size:12px; border:1px dashed rgba(148,163,184,0.25); border-radius:8px;">
      <strong>Gold-diff timeline unavailable (N/A)</strong><br/>
      Event feed telemetry required — metadata-only CSV imports never fabricate gold curves.
    </div>`;
  }
  const w = 620, h = 190, padL = 48, padR = 16, padT = 18, padB = 28;
  const maxMin = Math.max(1, goldCurve[goldCurve.length - 1].minute);
  const maxAbs = Math.max(2500, ...goldCurve.map((p) => Math.abs(p.goldDiff)));
  const x = (m) => padL + (m / maxMin) * (w - padL - padR);
  const y = (gd) => padT + ((maxAbs - gd) / (maxAbs * 2)) * (h - padT - padB);
  const y0 = y(0);

  const linePts = goldCurve.map((p) => `${x(p.minute).toFixed(1)},${y(p.goldDiff).toFixed(1)}`).join(' ');
  const areaPts = `${x(0)},${y0} ${linePts} ${x(maxMin)},${y0}`;
  const cursorX = x(Math.min(maxMin, currentMinute));

  const gridLines = [-maxAbs, -maxAbs / 2, 0, maxAbs / 2, maxAbs].map((val) => {
    const yy = y(val);
    const lbl = val === 0 ? '0' : `${val > 0 ? '+' : ''}${(val / 1000).toFixed(1)}k`;
    return `<line x1="${padL}" y1="${yy}" x2="${w - padR}" y2="${yy}" stroke="${val === 0 ? 'rgba(226,232,240,0.45)' : 'rgba(148,163,184,0.14)'}" stroke-dasharray="${val === 0 ? '' : '3,3'}"/>
            <text x="${padL - 8}" y="${yy + 3.5}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="ui-monospace, monospace">${lbl}</text>`;
  }).join('');

  const gdTitle = `Team gold difference curve from 0 to ${maxMin} minutes`;
  return `<svg role="img" aria-label="${gdTitle}" viewBox="0 0 ${w} ${h}" style="width:100%; display:block;">
    <title>${gdTitle}</title>
    <defs>
      <linearGradient id="gdGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#00aeef" stop-opacity="0.45"/>
        <stop offset="50%" stop-color="#00aeef" stop-opacity="0.06"/>
        <stop offset="50%" stop-color="#f43f5e" stop-opacity="0.06"/>
        <stop offset="100%" stop-color="#f43f5e" stop-opacity="0.45"/>
      </linearGradient>
    </defs>
    ${gridLines}
    <polygon points="${areaPts}" fill="url(#gdGrad)"/>
    <polyline points="${linePts}" fill="none" stroke="#e2e8f0" stroke-width="2" stroke-linejoin="round"/>
    <line x1="${cursorX}" y1="${padT}" x2="${cursorX}" y2="${h - padB}" stroke="#eab308" stroke-width="1.8" stroke-dasharray="4,3"/>
    <text x="${padL}" y="${h - 8}" fill="#64748b" font-size="10" font-family="ui-monospace, monospace">0m</text>
    <text x="${x(15)}" y="${h - 8}" text-anchor="middle" fill="#eab308" font-size="10" font-weight="700" font-family="ui-monospace, monospace">15m</text>
    <text x="${w - padR}" y="${h - 8}" text-anchor="end" fill="#64748b" font-size="10" font-family="ui-monospace, monospace">${maxMin}m</text>
  </svg>`;
}

export function renderWinProbCurveSvg(curve, tagA, tagB) {
  const w = 520, h = 204, padL = 44, padR = 38, padT = 20, padB = 40;
  const x = (g) => padL + ((g - 1) / 4) * (w - padL - padR);
  const y = (p) => padT + ((100 - p) / 100) * (h - padT - padB);
  const validPts = (curve || []).filter((c) => typeof c.pct === 'number');
  const pts = validPts.map((c) => `${x(c.game)},${y(c.pct)}`).join(' ');

  const dots = (curve || []).map((c) => {
    const reachLbl = typeof c.reachPct === 'number' ? `(${c.reachPct}% reach)` : '';
    if (typeof c.pct !== 'number') {
      return `<text x="${x(c.game)}" y="${y(50)}" text-anchor="middle" fill="#64748b" font-size="10">N/A</text>
              <text x="${x(c.game)}" y="${h - 22}" text-anchor="middle" fill="#64748b" font-size="10.5" font-weight="600">G${c.game}</text>
              <text x="${x(c.game)}" y="${h - 9}" text-anchor="middle" fill="#64748b" font-size="9">${reachLbl}</text>`;
    }
    return `<circle cx="${x(c.game)}" cy="${y(c.pct)}" r="5" fill="#00aeef" stroke="#070b12" stroke-width="2"/>
            <text x="${x(c.game)}" y="${y(c.pct) - 10}" text-anchor="middle" fill="#38bdf8" font-size="11" font-weight="700">${c.pct}%</text>
            <text x="${x(c.game)}" y="${h - 22}" text-anchor="middle" fill="#94a3b8" font-size="10.5" font-weight="600">Game ${c.game}</text>
            <text x="${x(c.game)}" y="${h - 9}" text-anchor="middle" fill="#64748b" font-size="9">${reachLbl}</text>`;
  }).join('');

  const wpTitle = `${escXml(tagA)} conditional win probability vs ${escXml(tagB)} by game`;
  return `<svg role="img" aria-label="${wpTitle}" viewBox="0 0 ${w} ${h}" style="width:100%; display:block;">
    <title>${wpTitle}</title>
    <line x1="${padL}" y1="${y(50)}" x2="${w - padR}" y2="${y(50)}" stroke="rgba(226,232,240,0.35)" stroke-dasharray="4,4"/>
    <text x="${padL - 8}" y="${y(75) + 4}" text-anchor="end" fill="#64748b" font-size="10">75%</text>
    <text x="${padL - 8}" y="${y(50) + 4}" text-anchor="end" fill="#94a3b8" font-size="10">50%</text>
    <text x="${padL - 8}" y="${y(25) + 4}" text-anchor="end" fill="#64748b" font-size="10">25%</text>
    ${pts ? `<polyline points="${pts}" fill="none" stroke="#00aeef" stroke-width="2.5"/>` : ''}
    ${dots}
    <text x="${w - padR}" y="13" text-anchor="end" fill="#94a3b8" font-size="10">${escXml(tagA)} cond. win% vs ${escXml(tagB)}</text>
  </svg>`;
}

export function renderOutcomeBarsSvg(outcomeCounts = {}) {
  const keys = ['3-0', '3-1', '3-2', '2-3', '1-3', '0-3'];
  const total = Math.max(1, keys.reduce((s, k) => s + (outcomeCounts[k] || 0), 0));
  const w = 460, h = 128, padL = 16, padR = 16, barAreaW = w - padL - padR, gap = 10;
  const bw = (barAreaW - gap * (keys.length - 1)) / keys.length;
  const maxPct = Math.max(15, ...keys.map((k) => ((outcomeCounts[k] || 0) / total) * 100));

  const bars = keys.map((k, i) => {
    const pct = ((outcomeCounts[k] || 0) / total) * 100;
    const bh = (pct / maxPct) * 74;
    const x = padL + i * (bw + gap);
    const y = 96 - bh;
    const col = i < 3 ? '#00aeef' : '#f43f5e';
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${col}" fill-opacity="0.82"/>
            <text x="${(x + bw / 2).toFixed(1)}" y="${Math.max(13, y - 5).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace">${pct.toFixed(1)}%</text>
            <text x="${(x + bw / 2).toFixed(1)}" y="114" text-anchor="middle" fill="#94a3b8" font-size="11" font-weight="700" font-family="ui-monospace, monospace">${k}</text>`;
  }).join('');

  const outTitle = 'Simulated best-of-five series scoreline distribution';
  return `<svg role="img" aria-label="${outTitle}" viewBox="0 0 ${w} ${h}" style="width:100%; display:block;"><title>${outTitle}</title>${bars}</svg>`;
}
