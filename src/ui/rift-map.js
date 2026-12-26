/**
 * Enhanced Procedural Vector Summoner's Rift Tactical Telemetry Canvas (14,870 x 14,870 game units).
 * 100% original vector art (zero Riot copyrighted minimap images!).
 * Draws jungle walls, buff camps, turrets/inhibitors, alcoves, river pits, heatmaps,
 * early jungle paths, objective markers, AND pinned VOD-review coach notes.
 * Returns `hitTargets[]` for interactive hover tooltips & click-to-pin coordinates.
 */

const MAP_MAX = 14870;

export function drawRiftMap(canvas, { game, maxSec = 99999, layers = { heat: true, paths: true, objectives: true, kills: true, notes: true }, notes = [] }) {
  if (!canvas || !game) return [];
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const sx = (gx) => (gx / MAP_MAX) * W;
  const sy = (gy) => H - (gy / MAP_MAX) * H;
  const hitTargets = [];

  // Deep obsidian terrain canvas
  ctx.clearRect(0, 0, W, H);
  const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.5, 40, W * 0.5, H * 0.5, W * 0.78);
  bgGrad.addColorStop(0, '#0f1f30');
  bgGrad.addColorStop(1, '#060b14');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle quadrant tint (Blue lower-left, Red upper-right)
  ctx.save();
  ctx.fillStyle = 'rgba(0,174,239,0.035)';
  ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(W, H); ctx.lineTo(0, 0); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(244,63,94,0.035)';
  ctx.beginPath(); ctx.moveTo(W, 0); ctx.lineTo(W, H); ctx.lineTo(0, 0); ctx.closePath(); ctx.fill();
  ctx.restore();

  // Coordinate grid
  ctx.strokeStyle = 'rgba(148,163,184,0.055)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 6; i++) {
    const p = (i / 6) * W;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(W, p); ctx.stroke();
  }

  // Diagonal River + Mid crossing
  ctx.save();
  ctx.strokeStyle = 'rgba(14, 165, 233, 0.24)';
  ctx.lineWidth = 36; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(sx(2000), sy(12800)); ctx.lineTo(sx(12800), sy(2000)); ctx.stroke();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
  ctx.lineWidth = 18;
  ctx.beginPath(); ctx.moveTo(sx(2000), sy(12800)); ctx.lineTo(sx(12800), sy(2000)); ctx.stroke();
  ctx.restore();

  // Stylized jungle wall islands (symmetric tactical landmarks)
  ctx.fillStyle = 'rgba(30, 41, 59, 0.42)';
  const drawIsland = (gx, gy, rx, ry, rot = 0) => {
    ctx.save();
    ctx.translate(sx(gx), sy(gy));
    ctx.rotate(rot);
    ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  };
  drawIsland(4400, 7400, 32, 18, -0.5);
  drawIsland(6800, 4200, 36, 18, 0.5);
  drawIsland(10500, 7500, 32, 18, -0.5);
  drawIsland(8000, 10600, 36, 18, 0.5);

  // Lanes (Top, Mid, Bot) + Alcoves
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 14; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(sx(1200), sy(1600)); ctx.lineTo(sx(1400), sy(13400)); ctx.lineTo(sx(13300), sy(13600)); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(sx(1200), sy(1200)); ctx.lineTo(sx(13600), sy(13600)); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(sx(1600), sy(1200)); ctx.lineTo(sx(13500), sy(1400)); ctx.lineTo(sx(13600), sy(13200)); ctx.stroke();

  // Base wall arcs & static turret dots (T1/T2/T3)
  const turretDot = (gx, gy, col) => {
    ctx.beginPath(); ctx.arc(sx(gx), sy(gy), 3.3, 0, Math.PI * 2);
    ctx.fillStyle = `${col}bb`; ctx.fill();
  };
  [[980,10400],[1500,6700],[5800,6400],[5050,4800],[10500,1300],[6900,1480]].forEach(([x,y]) => turretDot(x, y, '#00aeef'));
  [[4300,13800],[7900,13400],[8950,8500],[9750,10100],[13850,4500],[13300,8200]].forEach(([x,y]) => turretDot(x, y, '#f43f5e'));

  // Buff camp subtle markers (Blue/Red Buffs)
  const buffDot = (gx, gy, col) => {
    ctx.beginPath(); ctx.arc(sx(gx), sy(gy), 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = `${col}66`; ctx.lineWidth = 1.2; ctx.stroke();
  };
  buffDot(3800, 7900, '#38bdf8'); buffDot(7760, 4000, '#fb7185');
  buffDot(11050, 6900, '#38bdf8'); buffDot(7100, 10850, '#fb7185');

  // Objective Pits (Baron / VoidGrubs & Drake)
  const drawPit = (gx, gy, label, color) => {
    const px = sx(gx), py = sy(gy);
    ctx.beginPath(); ctx.arc(px, py, 21, 0, Math.PI * 2);
    ctx.fillStyle = `${color}22`; ctx.fill();
    ctx.strokeStyle = `${color}88`; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = color; ctx.font = '700 8.5px ui-monospace, monospace';
    ctx.textAlign = 'center'; ctx.fillText(label, px, py + 3);
  };
  drawPit(5010, 10460, 'BARON', '#a855f7');
  drawPit(9860, 4410, 'DRAKE', '#f59e0b');

  // Nexuses
  ctx.beginPath(); ctx.arc(sx(1100), sy(1100), 15, 0, Math.PI * 2); ctx.fillStyle = '#00aeef44'; ctx.fill(); ctx.strokeStyle = '#00aeef'; ctx.lineWidth = 2; ctx.stroke();
  ctx.beginPath(); ctx.arc(sx(13750), sy(13750), 15, 0, Math.PI * 2); ctx.fillStyle = '#f43f5e44'; ctx.fill(); ctx.strokeStyle = '#f43f5e'; ctx.lineWidth = 2; ctx.stroke();

  const hasCoords = (e) => e && Number.isFinite(e.x) && Number.isFinite(e.y);
  const visibleEvents = (game.events || []).filter((e) => hasCoords(e) && (e.sec == null ? maxSec >= 99999 : e.sec <= maxSec));
  const anyCoordEvents = (game.events || []).some(hasCoords);

  // Layer 1: Kill Heatmap
  if (layers.heat) {
    for (const e of visibleEvents) {
      if (e.type !== 'player-killed-player') continue;
      const px = sx(e.x), py = sy(e.y);
      const rg = ctx.createRadialGradient(px, py, 2, px, py, 36);
      rg.addColorStop(0, e.side === 'blue' ? 'rgba(0, 174, 239, 0.36)' : 'rgba(244, 63, 94, 0.36)');
      rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.arc(px, py, 36, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Layer 2: Early Jungle Pathing Vectors
  if (layers.paths && game.blueJunglePath?.length && game.redJunglePath?.length) {
    const drawPath = (pts, color) => {
      const validPts = pts.filter(hasCoords);
      if (!validPts.length) return;
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.setLineDash([6, 5]);
      ctx.beginPath();
      validPts.forEach((p, idx) => idx === 0 ? ctx.moveTo(sx(p.x), sy(p.y)) : ctx.lineTo(sx(p.x), sy(p.y)));
      ctx.stroke(); ctx.setLineDash([]);
      validPts.forEach((p, idx) => {
        ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), 4.5, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
        ctx.fillStyle = '#060911'; ctx.font = '800 8px ui-monospace, monospace';
        ctx.textAlign = 'center'; ctx.fillText(String(idx + 1), sx(p.x), sy(p.y) + 2.8);
      });
      ctx.restore();
    };
    drawPath(game.blueJunglePath, '#38bdf8');
    drawPath(game.redJunglePath, '#fb7185');
  }

  // Layer 3: Kills
  if (layers.kills) {
    for (const e of visibleEvents) {
      if (e.type !== 'player-killed-player') continue;
      const px = sx(e.x), py = sy(e.y);
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = e.side === 'blue' ? '#00aeef' : '#f43f5e'; ctx.fill();
      ctx.strokeStyle = '#060911'; ctx.lineWidth = 1.5; ctx.stroke();
      hitTargets.push({ px, py, r: 9, label: `${e.clock || 'N/A'} [${String(e.side || 'UNK').toUpperCase()}] ${e.detail || e.type || ''}` });
    }
  }

  // Layer 4: Objectives
  if (layers.objectives) {
    for (const e of visibleEvents) {
      if (e.type === 'player-killed-player') continue;
      const px = sx(e.x), py = sy(e.y);
      let sym = 'T';
      const col = e.side === 'blue' ? '#00aeef' : '#f43f5e';
      if (/Drake|Dragon/i.test(e.type || '')) sym = 'D';
      else if (/Atakhan/i.test(e.type || '')) sym = 'A';
      else if (e.type?.includes('Baron')) sym = 'B';
      else if (e.type?.includes('VoidGrub')) sym = 'G';
      else if (e.type?.includes('Herald')) sym = 'H';
      ctx.beginPath(); ctx.rect(px - 8, py - 8, 16, 16);
      ctx.fillStyle = '#060911'; ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = col; ctx.font = '800 9.5px ui-monospace, monospace';
      ctx.textAlign = 'center'; ctx.fillText(sym, px, py + 3.5);
      hitTargets.push({ px, py, r: 12, label: `${e.clock || 'N/A'} [${String(e.side || 'UNK').toUpperCase()}] ${e.detail || e.type || ''}` });
    }
  }

  // Layer 5: Pinned VOD-Review Coach Notes (gold diamond pins!)
  if (layers.notes && notes?.length) {
    for (const n of notes) {
      if (!hasCoords(n)) continue;
      const px = sx(n.x), py = sy(n.y);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#eab308';
      ctx.strokeStyle = '#060911';
      ctx.lineWidth = 1.5;
      ctx.fillRect(-6, -6, 12, 12);
      ctx.strokeRect(-6, -6, 12, 12);
      ctx.restore();
      hitTargets.push({ px, py, r: 12, label: `NOTE ${n.clock || 'N/A'} [${n.tag || 'NOTE'}]: ${n.text || ''}` });
    }
  }

  // Honest empty-state overlay when metadata-only dataset lacks event telemetry
  if (!anyCoordEvents && (!game.blueJunglePath?.some(hasCoords))) {
    ctx.save();
    ctx.fillStyle = 'rgba(7,11,18,0.78)';
    ctx.fillRect(W * 0.1, H * 0.42, W * 0.8, 72);
    ctx.strokeStyle = 'rgba(245,158,11,0.55)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(W * 0.1, H * 0.42, W * 0.8, 72);
    ctx.fillStyle = '#fde68a';
    ctx.font = '700 13px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Event Feed Telemetry & Jungle Path Unavailable', W * 0.5, H * 0.42 + 28);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText('Metadata-only mode — drop a GRID events_*.jsonl(.zst) feed to replay.', W * 0.5, H * 0.42 + 50);
    ctx.restore();
  }

  return hitTargets;
}

export function canvasToGameCoords(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return { x: Math.round(nx * MAP_MAX), y: Math.round((1 - ny) * MAP_MAX) };
}
