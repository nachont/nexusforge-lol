/**
 * 100% ORIGINAL SYNTHETIC LEAGUE OF LEGENDS SCOUTING DATASET
 * Clearly labelled demo data (NOT redistributed GRID match data — zero license risk!).
 * Coaches can drop real `stl-hackathon-2026-grid-starter` CSV/JSONL files in Tab 6 anytime.
 */
import { CHAMPIONS, ROLES } from './champions.js';

// Deterministic PRNG (Mulberry32) so demo stats are reproducible and rock-solid
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SYNTHETIC_TEAMS = [
  {
    id: 'syn-c9', name: 'Cloud9 Blue (Demo)', tag: 'C9D', region: 'LCS', color: '#00aeef',
    identity: 'High-tempo early river control, mid-jungle flex drafting, decisive 22-min Baron setups.',
    blueSidePref: 0.62,
    roster: [
      { id: 'p-c9-top', name: 'TopCrest', role: 'TOP', mains: ['KSante', 'Rumble', 'Renekton', 'Gnar', 'Jax', 'Ambessa', 'Gragas', 'Ornn'] },
      { id: 'p-c9-jgl', name: 'SkyPath', role: 'JGL', mains: ['Sejuani', 'Skarner', 'Maokai', 'Vi', 'Poppy', 'XinZhao', 'Wukong', 'Viego'] },
      { id: 'p-c9-mid', name: 'Stratus', role: 'MID', mains: ['Azir', 'Orianna', 'Taliyah', 'Aurora', 'Corki', 'Yone', 'Ahri', 'Sylas'] },
      { id: 'p-c9-adc', name: 'Nimbus', role: 'ADC', mains: ['Varus', 'KaiSa', 'Ezreal', 'Ashe', 'Kalista', 'Xayah', 'Jinx', 'Jhin'] },
      { id: 'p-c9-sup', name: 'Horizon', role: 'SUP', mains: ['Rell', 'Nautilus', 'Rakan', 'Alistar', 'Renata', 'Poppy', 'Karma', 'Neeko'] }
    ]
  },
  {
    id: 'syn-val', name: 'Cobalt Vanguard', tag: 'CVG', region: 'LCS', color: '#f43f5e',
    identity: 'Scaling teamfight macro, bot-side prio drafting, heavy objective-stacking discipline.',
    blueSidePref: 0.54,
    roster: [
      { id: 'p-cvg-top', name: 'IronWall', role: 'TOP', mains: ['KSante', 'Ornn', 'Aatrox', 'Gnar', 'Gwen', 'Camille', 'Jayce'] },
      { id: 'p-cvg-jgl', name: 'DriftX', role: 'JGL', mains: ['Maokai', 'Sejuani', 'LeeSin', 'JarvanIV', 'Nidalee', 'Viego'] },
      { id: 'p-cvg-mid', name: 'Prism', role: 'MID', mains: ['Orianna', 'Azir', 'Hwei', 'Syndra', 'Smolder', 'Galio', 'Corki'] },
      { id: 'p-cvg-adc', name: 'Kestrel', role: 'ADC', mains: ['Jinx', 'Zeri', 'Varus', 'Xayah', 'Ezreal', 'Ashe', 'Ziggs'] },
      { id: 'p-cvg-sup', name: 'Aegis', role: 'SUP', mains: ['Braum', 'Lulu', 'Rell', 'Rakan', 'Leona', 'Nautilus'] }
    ]
  },
  {
    id: 'syn-crx', name: 'Crimson Apex', tag: 'CAX', region: 'LCK', color: '#f97316',
    identity: 'Aggressive skirmish & dive drafts; dominant 0–15 min pressure and VoidGrub dominance.',
    blueSidePref: 0.58,
    roster: [
      { id: 'p-cax-top', name: 'Flare', role: 'TOP', mains: ['Ambessa', 'Rumble', 'Jax', 'Renekton', 'Camille', 'Kennen', 'KSante'] },
      { id: 'p-cax-jgl', name: 'Raptor', role: 'JGL', mains: ['Vi', 'XinZhao', 'LeeSin', 'Wukong', 'Skarner', 'Nocturne', 'JarvanIV'] },
      { id: 'p-cax-mid', name: 'Ember', role: 'MID', mains: ['Yone', 'Ahri', 'LeBlanc', 'Sylas', 'Aurora', 'Taliyah', 'Galio'] },
      { id: 'p-cax-adc', name: 'Vexil', role: 'ADC', mains: ['KaiSa', 'Kalista', 'Lucian', 'Ezreal', 'Varus', 'Caitlyn'] },
      { id: 'p-cax-sup', name: 'Pulse', role: 'SUP', mains: ['Rell', 'Leona', 'Nautilus', 'Alistar', 'Neeko', 'Karma'] }
    ]
  },
  {
    id: 'syn-sol', name: 'Solaris Nova', tag: 'SLN', region: 'LEC', color: '#eab308',
    identity: 'Unpredictable flex picks (4-way Gragas, Mid/Top Jayce, Sup/Mid Karma) breaking draft prep.',
    blueSidePref: 0.49,
    roster: [
      { id: 'p-sln-top', name: 'Helio', role: 'TOP', mains: ['Jayce', 'Gragas', 'Gwen', 'KSante', 'Rumble', 'Karma'] },
      { id: 'p-sln-jgl', name: 'Orbit', role: 'JGL', mains: ['Poppy', 'Taliyah', 'Maokai', 'Sejuani', 'Nidalee', 'Trundle'] },
      { id: 'p-sln-mid', name: 'Zenith', role: 'MID', mains: ['Tristana', 'Corki', 'Aurora', 'Azir', 'Jayce', 'Smolder', 'Hwei'] },
      { id: 'p-sln-adc', name: 'Corona', role: 'ADC', mains: ['Ziggs', 'Ezreal', 'Ashe', 'Jhin', 'Varus', 'KaiSa'] },
      { id: 'p-sln-sup', name: 'Lumen', role: 'SUP', mains: ['Karma', 'Neeko', 'Renata', 'Poppy', 'Nami', 'Braum', 'TahmKench'] }
    ]
  },
  {
    id: 'syn-itd', name: 'Iron Tide', tag: 'ITD', region: 'LCS', color: '#10b981',
    identity: 'Side-lane split pressure, late-game insurance carries, disciplined objective trade-offs.',
    blueSidePref: 0.55,
    roster: [
      { id: 'p-itd-top', name: 'Anvil', role: 'TOP', mains: ['Jax', 'Camille', 'Aatrox', 'Gwen', 'Gnar', 'Ornn'] },
      { id: 'p-itd-jgl', name: 'Trench', role: 'JGL', mains: ['Skarner', 'Viego', 'Sejuani', 'Wukong', 'Maokai'] },
      { id: 'p-itd-mid', name: 'Relay', role: 'MID', mains: ['Azir', 'Orianna', 'Sylas', 'Yone', 'Syndra', 'Taliyah'] },
      { id: 'p-itd-adc', name: 'Harbor', role: 'ADC', mains: ['Xayah', 'Jinx', 'KaiSa', 'Ezreal', 'Varus', 'Zeri'] },
      { id: 'p-itd-sup', name: 'Buoy', role: 'SUP', mains: ['Rakan', 'Rell', 'TahmKench', 'Alistar', 'Braum', 'Renata'] }
    ]
  },
  {
    id: 'syn-vlk', name: 'Valkyrie Five', tag: 'VLK', region: 'LTA', color: '#a855f7',
    identity: 'Fast-paced skirmish squads excelling on Red-side R5 counterpicks and dive setups.',
    blueSidePref: 0.42,
    roster: [
      { id: 'p-vlk-top', name: 'Sable', role: 'TOP', mains: ['Renekton', 'Ambessa', 'Rumble', 'Gnar', 'Aatrox', 'Kennen'] },
      { id: 'p-vlk-jgl', name: 'Quill', role: 'JGL', mains: ['JarvanIV', 'Vi', 'LeeSin', 'Nocturne', 'XinZhao', 'Poppy'] },
      { id: 'p-vlk-mid', name: 'Kite', role: 'MID', mains: ['Ahri', 'Taliyah', 'Galio', 'Aurora', 'LeBlanc', 'Orianna'] },
      { id: 'p-vlk-adc', name: 'Pip', role: 'ADC', mains: ['Kalista', 'Lucian', 'KaiSa', 'Jhin', 'Ashe', 'Caitlyn'] },
      { id: 'p-vlk-sup', name: 'Lark', role: 'SUP', mains: ['Renata', 'Nautilus', 'Rell', 'Leona', 'Nami', 'Lulu'] }
    ]
  }
];

/**
 * Generates Summoner's Rift (14,870 x 14,870) events & gold curve for one game.
 */
function generateGameTelemetry(rng, blueTeam, redTeam, winnerSide, durationSec) {
  const goldCurve = [];
  let gd = 0;
  const bias = winnerSide === 'blue' ? 1 : -1;
  const steps = Math.floor(durationSec / 60);
  for (let m = 0; m <= steps; m++) {
    const noise = (rng() - 0.5) * 1400;
    const drift = m < 10 ? bias * 120 : bias * (220 + m * 24);
    gd = Math.round(gd * 0.86 + drift + noise);
    if (m === 0) gd = 0;
    goldCurve.push({ minute: m, goldDiff: gd });
  }

  // Realistic objective & kill events using exact GRID event types!
  const events = [];
  const pushEvt = (sec, type, side, x, y, detail) => {
    events.push({
      id: `syn-${Math.floor(rng() * 1e9)}`,
      sec,
      clock: `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`,
      type,
      side,
      x: Math.round(Math.max(500, Math.min(14300, x))),
      y: Math.round(Math.max(500, Math.min(14300, y))),
      detail
    });
  };

  // Early jungle pathing waypoints (Blue starts bot-side or top-side; Red opposite)
  const blueJunglePath = [
    { x: 3800, y: 2600 }, { x: 6400, y: 4500 }, { x: 8200, y: 6900 },
    { x: 4600, y: 9800 }, { x: 3200, y: 12100 }
  ];
  const redJunglePath = [
    { x: 11100, y: 12200 }, { x: 8600, y: 10200 }, { x: 6900, y: 8100 },
    { x: 10200, y: 5000 }, { x: 12000, y: 3100 }
  ];

  // Kills distributed across lanes & river pits
  const hotspots = [
    { name: 'Top River', x: 4300, y: 10400 },
    { name: 'Mid Lane', x: 7450, y: 7450 },
    { name: 'Drake Pit', x: 9860, y: 4410 },
    { name: 'Baron Pit', x: 5010, y: 10460 },
    { name: 'Bot Lane', x: 12300, y: 3000 },
    { name: 'Top Lane', x: 2400, y: 12200 }
  ];

  const totalKills = 16 + Math.floor(rng() * 14);
  for (let i = 0; i < totalKills; i++) {
    const spot = hotspots[Math.floor(rng() * hotspots.length)];
    const side = rng() < (winnerSide === 'blue' ? 0.62 : 0.38) ? 'blue' : 'red';
    const sec = Math.floor(130 + rng() * (durationSec - 160));
    pushEvt(
      sec,
      'player-killed-player',
      side,
      spot.x + (rng() - 0.5) * 1800,
      spot.y + (rng() - 0.5) * 1800,
      `${side === 'blue' ? blueTeam.tag : redTeam.tag} takedown near ${spot.name}`
    );
  }

  // Objectives (exact GRID event types)
  const grubsSide = rng() < (winnerSide === 'blue' ? 0.6 : 0.4) ? 'blue' : 'red';
  pushEvt(395 + Math.floor(rng() * 60), 'player-completed-slayVoidGrub', grubsSide, 5010, 10460, 'VoidGrub secured');
  const drakes = ['infernal', 'mountain', 'ocean', 'cloud', 'hextech', 'chemtech'];
  const drakeCount = 3 + Math.floor(rng() * 3);
  for (let d = 0; d < drakeCount; d++) {
    const sec = 340 + d * (310 + Math.floor(rng() * 55));
    if (sec >= durationSec - 60) break;
    const dSide = rng() < (winnerSide === 'blue' ? 0.64 : 0.36) ? 'blue' : 'red';
    pushEvt(sec, 'player-completed-slayDragon', dSide, 9860, 4410, `${drakes[(d + Math.floor(rng() * 3)) % drakes.length]} drake`);
  }
  if (durationSec > 980) {
    const hSide = rng() < (winnerSide === 'blue' ? 0.58 : 0.42) ? 'blue' : 'red';
    pushEvt(970 + Math.floor(rng() * 90), 'player-completed-slayRiftHerald', hSide, 5010, 10460, 'Rift Herald secured');
  }
  if (durationSec > 1300) {
    const bCount = durationSec > 1950 ? 2 : 1;
    for (let b = 0; b < bCount; b++) {
      const bSec = 1280 + b * 420 + Math.floor(rng() * 140);
      if (bSec >= durationSec - 40) break;
      pushEvt(bSec, 'player-completed-slayBaron', b === 0 ? winnerSide : (rng() < 0.7 ? winnerSide : (winnerSide === 'blue' ? 'red' : 'blue')), 5010, 10460, 'Baron Nashor secured');
    }
  }
  // Towers
  const towerSpots = [
    { side: 'red', x: 10500, y: 12800, label: 'Top T1' },
    { side: 'red', x: 8900, y: 8500, label: 'Mid T1' },
    { side: 'red', x: 12900, y: 5500, label: 'Bot T1' },
    { side: 'blue', x: 2200, y: 10400, label: 'Top T1' },
    { side: 'blue', x: 5800, y: 6300, label: 'Mid T1' },
    { side: 'blue', x: 4300, y: 2000, label: 'Bot T1' }
  ];
  for (let t = 0; t < 4; t++) {
    const sp = towerSpots[Math.floor(rng() * towerSpots.length)];
    const killer = rng() < (winnerSide === 'blue' ? 0.68 : 0.32) ? 'blue' : 'red';
    pushEvt(520 + t * 240 + Math.floor(rng() * 90), 'player-destroyed-tower', killer, sp.x, sp.y, `${killer.toUpperCase()} destroyed ${sp.label}`);
  }

  events.sort((a, b) => a.sec - b.sec);
  return { goldCurve, events, blueJunglePath, redJunglePath, gd15: goldCurve[Math.min(15, goldCurve.length - 1)]?.goldDiff || 0 };
}

/**
 * Generates a realistic 30-series Bo3/Bo5 synthetic tournament.
 */
export function buildSyntheticDataset(seed = 202612) {
  const rng = makeRng(seed);
  const series = [];
  const games = [];
  let seriesCounter = 900100;
  let gameCounter = 1;

  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < SYNTHETIC_TEAMS.length; i++) {
      for (let j = i + 1; j < SYNTHETIC_TEAMS.length; j++) {
        const blueStart = rng() < 0.5 ? SYNTHETIC_TEAMS[i] : SYNTHETIC_TEAMS[j];
        const redStart = blueStart.id === SYNTHETIC_TEAMS[i].id ? SYNTHETIC_TEAMS[j] : SYNTHETIC_TEAMS[i];
        const isBo5 = round === 1 && ((i === 0 && j === 1) || (i === 0 && j === 2) || (i === 1 && j === 3));
        const winsNeeded = isBo5 ? 3 : 2;
        const sid = String(seriesCounter++);
        const sGames = [];
        const pickedGlobal = new Set();
        let bWins = 0;
        let rWins = 0;

        for (let gNum = 1; gNum <= (isBo5 ? 5 : 3); gNum++) {
          if (bWins === winsNeeded || rWins === winsNeeded) break;
          const blueTeam = gNum % 2 === 1 ? blueStart : redStart;
          const redTeam = gNum % 2 === 1 ? redStart : blueStart;
          const blueWon = rng() < (blueTeam.id === 'syn-c9' ? 0.62 : redTeam.id === 'syn-c9' ? 0.38 : 0.53);
          const winnerSide = blueWon ? 'blue' : 'red';
          const winnerTeam = blueWon ? blueTeam : redTeam;
          if (winnerTeam.id === blueStart.id) bWins++; else rWins++;

          const durationSec = 1480 + Math.floor(rng() * 880);
          const pickFrom = (roster) => {
            const picked = [];
            for (const p of roster) {
              const pool = p.mains.filter((c) => !pickedGlobal.has(c) && !picked.some((x) => x.champId === c));
              const fallback = CHAMPIONS.filter((c) => c.roles.includes(p.role) && !pickedGlobal.has(c.id) && !picked.some((x) => x.champId === c.id)).map((c) => c.id);
              const choices = pool.length ? pool : fallback;
              if (!choices.length) throw new Error('No legal synthetic pick for ' + p.role);
              const champId = choices[Math.floor(rng() * choices.length)];
              pickedGlobal.add(champId);
              const kills = blueWon === (roster === blueTeam.roster) ? 1 + Math.floor(rng() * 6) : Math.floor(rng() * 3);
              const deaths = blueWon === (roster === blueTeam.roster) ? Math.floor(rng() * 3) : 1 + Math.floor(rng() * 5);
              const assists = 3 + Math.floor(rng() * 10);
              const cspm = Number((p.role === 'SUP' ? 1.1 + rng() * 0.6 : p.role === 'JGL' ? 5.8 + rng() * 1.4 : 8.1 + rng() * 1.9).toFixed(1));
              picked.push({ playerId: p.id, playerName: p.name, role: p.role, champId, kills, deaths, assists, cspm });
            }
            return picked;
          };

          const bluePicks = pickFrom(blueTeam.roster);
          const redPicks = pickFrom(redTeam.roster);
          const usedNow = new Set([...bluePicks, ...redPicks].map((x) => x.champId));
          // Draw without replacement. Previously picked champions stay locked.
          const available = CHAMPIONS.filter(c => !pickedGlobal.has(c.id) && !usedNow.has(c.id));
          const bans = [];
          for (let b = 0; b < 10; b++) {
            const top = available.filter(c => c.metaTier === 'S');
            const choices = top.length ? top : available;
            const candidate = choices[Math.floor(rng() * choices.length)];
            if (!candidate) throw new Error('Insufficient legal bans in demo catalog');
            bans.push(candidate.id);
            available.splice(available.indexOf(candidate),1);
          }
          const blueBans = bans.slice(0,5);
          const redBans = bans.slice(5);
          const telemetry = generateGameTelemetry(rng, blueTeam, redTeam, winnerSide, durationSec);
          // All games in a series belong to one simulated day.
          const ageDays = 60 - series.length * 2;
          const gameObj = {
            gameKey: `lol:${sid}:1:g-${gameCounter}`,
            seriesId: sid,
            session: 1,
            gameId: `g-${gameCounter++}`,
            gameNumber: gNum,
            patch: round === 0 ? '26.1' : '26.2',
            ageDays,
            valid: true,
            hasEvents: true,
            hasDraftBans: true,
            durationSec,
            blueTeamId: blueTeam.id,
            blueTeamName: blueTeam.name,
            redTeamId: redTeam.id,
            redTeamName: redTeam.name,
            winnerTeamId: winnerTeam.id,
            winnerSide,
            bluePicks,
            redPicks,
            blueBans,
            redBans,
            ...telemetry
          };
          sGames.push(gameObj);
          games.push(gameObj);
        }

        series.push({
          seriesId: sid,
          event: round === 0 ? 'Synthetic LCS Split 1 (Demo)' : 'Synthetic LCS Playoffs (Demo)',
          stage: isBo5 ? 'Playoffs (Bo5 Fearless)' : 'Regular Season (Bo3 Fearless)',
          bestOf: isBo5 ? 5 : 3,
          teamAId: blueStart.id,
          teamBId: redStart.id,
          teamAName: blueStart.name,
          teamBName: redStart.name,
          scoreA: bWins,
          scoreB: rWins,
          games: sGames
        });
      }
    }
  }

  return {
    source: 'synthetic-demo',
    label: 'Synthetic Pro Split (Demo Data — Zero GRID Redistribution)',
    teams: SYNTHETIC_TEAMS,
    series,
    games,
    diagnostics: {
      validSeries: series.length,
      invalidSessionsFiltered: 0,
      multiSessionFiles: 0,
      rollbackEventsApplied: 0,
      totalGames: games.length
    }
  };
}
