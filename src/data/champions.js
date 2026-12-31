/**
 * NexusForge Pro Champion Registry (64 curated competitive LoL champions + live Riot Data Dragon loader).
 * Icons resolve live from Riot's public Data Dragon CDN (no API key required) with monogram fallback.
 *
 * Archetype vector (0–10):
 *   engage, poke, pick, split, teamfight, scaling, cc, waveclear, early
 */

export const ROLES = ['TOP', 'JGL', 'MID', 'ADC', 'SUP'];

export const ROLE_LABELS = {
  TOP: 'Top Lane',
  JGL: 'Jungle',
  MID: 'Mid Lane',
  ADC: 'Bot / ADC',
  SUP: 'Support'
};

export const ARCHETYPE_AXES = [
  { key: 'engage', label: 'Engage' },
  { key: 'teamfight', label: 'Teamfight' },
  { key: 'early', label: 'Early Prio' },
  { key: 'pick', label: 'Pick / Catch' },
  { key: 'poke', label: 'Poke / Siege' },
  { key: 'scaling', label: 'Late Scaling' }
];

// Compact pro-meta champion definitions:
// [id, name, roles[], dmgType, blindScore, flexScore, metaTier, [engage,poke,pick,split,tf,scale,cc,wc,early], counters[], synergies[]]
const RAW_CHAMPS = [
  // TOP / FLEX
  ['KSante', "K'Sante", ['TOP', 'MID'], 'AD', 9.1, 7.2, 'S', [8,2,7,6,8,7,9,6,6], ['Gwen','Camille','Fiora'], ['Azir','Orianna','Varus']],
  ['Rumble', 'Rumble', ['TOP', 'MID', 'JGL'], 'AP', 8.4, 8.2, 'S', [8,6,4,3,10,6,4,8,8], ['Renekton','Camille','Jayce'], ['JarvanIV','Amumu','Jhin']],
  ['Renekton', 'Renekton', ['TOP', 'MID'], 'AD', 8.6, 6.4, 'A', [7,1,8,6,6,3,7,7,9], ['Rumble','Kennen','Jax'], ['Nidalee','Taliyah','Sejuani']],
  ['Gnar', 'Gnar', ['TOP'], 'AD', 8.8, 3.0, 'A', [9,5,5,7,9,7,9,6,6], ['Irelia','Yasuo','Camille'], ['Orianna','Azir','Jinx']],
  ['Jax', 'Jax', ['TOP', 'JGL'], 'MIX', 7.3, 5.4, 'S', [6,1,6,10,6,9,6,5,5], ['Poppy','Malphite','Gragas'], ['Lulu','Orianna','Sejuani']],
  ['Camille', 'Camille', ['TOP', 'SUP'], 'AD', 6.8, 6.2, 'A', [8,2,10,9,6,8,7,4,5], ['Jax','Renekton','Poppy'], ['Galio','Taliyah','TwistedFate']],
  ['Gwen', 'Gwen', ['TOP', 'JGL'], 'AP', 6.2, 5.0, 'A', [3,2,3,9,7,10,2,7,4], ['Jayce','Jax','Rumble'], ['Sejuani','Ornn','Rell']],
  ['Ornn', 'Ornn', ['TOP', 'SUP'], 'MIX', 8.5, 4.5, 'A', [9,3,6,2,10,9,10,6,4], ['Gwen','Fiora','Trundle'], ['Orianna','Jinx','Aphelios']],
  ['Jayce', 'Jayce', ['TOP', 'MID'], 'AD', 7.4, 8.8, 'A', [2,10,4,7,5,5,2,8,9], ['Malphite','Irelia','KSante'], ['Maokai','Varus','Ezreal']],
  ['Aatrox', 'Aatrox', ['TOP'], 'AD', 7.9, 3.2, 'A', [6,4,5,6,8,6,6,7,6], ['Kled','Fiora','Camille'], ['Sejuani','Orianna','Rakan']],
  ['Ambessa', 'Ambessa', ['TOP', 'MID'], 'AD', 8.2, 7.6, 'S', [8,2,8,8,8,7,6,6,7], ['Poppy','Renekton','Jax'], ['Sejuani','Galio','Rell']],
  ['Gragas', 'Gragas', ['TOP', 'JGL', 'MID', 'SUP'], 'AP', 8.6, 9.6, 'A', [7,5,8,4,8,6,8,7,6], ['Sylas','Gwen','Olaf'], ['Yasuo','Orianna','Jhin']],
  ['Kennen', 'Kennen', ['TOP', 'MID'], 'AP', 6.5, 5.8, 'B', [10,5,6,5,10,7,9,6,6], ['Ornn','KSante','Gragas'], ['JarvanIV','MissFortune','Rell']],

  // JUNGLE / FLEX
  ['Sejuani', 'Sejuani', ['JGL', 'TOP'], 'AP', 9.0, 5.6, 'S', [9,2,8,2,9,6,10,5,6], ['Trundle','Brand','Viego'], ['Jax','Renekton','Yone','Sylas']],
  ['Maokai', 'Maokai', ['JGL', 'SUP', 'TOP'], 'AP', 9.2, 8.4, 'S', [8,7,8,2,9,6,9,5,6], ['Brand','Viego','Olaf'], ['Jayce','Varus','Azir']],
  ['Vi', 'Vi', ['JGL'], 'AD', 8.7, 2.8, 'S', [9,1,10,3,7,5,9,5,7], ['Xayah','Morgana','Poppy'], ['Ahri','Taliyah','KaiSa']],
  ['XinZhao', 'Xin Zhao', ['JGL'], 'AD', 8.4, 2.5, 'A', [8,2,7,3,6,4,6,5,9], ['Jax','Trundle','Poppy'], ['Orianna','Azir','Taliyah']],
  ['Viego', 'Viego', ['JGL'], 'AD', 7.2, 2.8, 'A', [5,2,8,5,9,7,5,6,7], ['Poppy','Maokai','Sejuani'], ['Lissandra','Ahri','Nautilus']],
  ['Poppy', 'Poppy', ['JGL', 'SUP', 'TOP'], 'AD', 7.6, 9.1, 'S', [7,2,9,3,8,5,9,5,7], ['Rumble','Olaf','Brand'], ['Jayce','Varus','Jhin']],
  ['LeeSin', 'Lee Sin', ['JGL'], 'AD', 7.8, 3.0, 'A', [7,4,9,5,5,3,6,5,10], ['Poppy','Sejuani','Viego'], ['Orianna','Syndra','Renekton']],
  ['Nidalee', 'Nidalee', ['JGL'], 'AP', 5.8, 2.5, 'A', [1,9,6,6,4,4,1,7,10], ['Sejuani','Maokai','Vi'], ['Renekton','Jayce','Kennen']],
  ['Skarner', 'Skarner', ['JGL', 'TOP'], 'AD', 9.3, 6.8, 'S', [9,3,10,3,9,7,10,6,7], ['Trundle','Gwen','Olaf'], ['Orianna','Azir','Varus']],
  ['Wukong', 'Wukong', ['JGL', 'TOP'], 'AD', 7.6, 5.2, 'A', [9,2,7,4,9,6,8,5,6], ['Poppy','Gragas','Maokai'], ['Orianna','Azir','MissFortune']],
  ['JarvanIV', 'Jarvan IV', ['JGL', 'SUP'], 'AD', 8.0, 4.4, 'A', [9,2,9,2,8,4,8,5,8], ['Poppy','Tristana','Ezreal'], ['Rumble','Orianna','MissFortune']],
  ['Nocturne', 'Nocturne', ['JGL'], 'AD', 6.4, 2.4, 'A', [8,1,10,7,6,5,6,6,6], ['Rell','Xayah','Poppy'], ['Orianna','TwistedFate','Galio']],
  ['Trundle', 'Trundle', ['JGL', 'TOP', 'SUP'], 'AD', 6.0, 5.9, 'B', [4,1,7,8,5,6,5,5,8], ['Gnar','Ashe','Caitlyn'], ['Ahri','Varus','Orianna']],

  // MID / FLEX
  ['Azir', 'Azir', ['MID', 'TOP'], 'AP', 9.4, 4.0, 'S', [8,7,7,5,10,10,7,9,5], ['Yone','LeBlanc','Sylas'], ['Sejuani','KSante','Rell']],
  ['Orianna', 'Orianna', ['MID'], 'AP', 9.2, 2.2, 'S', [8,7,5,2,10,8,7,9,7], ['LeBlanc','Sylas','Yone'], ['Nocturne','JarvanIV','Vi','Skarner']],
  ['Ahri', 'Ahri', ['MID'], 'AP', 8.8, 2.2, 'S', [6,6,9,5,7,6,7,8,7], ['Sylas','Galio','Ryze'], ['Vi','JarvanIV','LeeSin']],
  ['Taliyah', 'Taliyah', ['MID', 'JGL', 'SUP'], 'AP', 8.6, 8.0, 'S', [6,7,9,5,8,7,8,9,7], ['Yone','LeBlanc','Kassadin'], ['Renekton','Vi','Pantheon']],
  ['Corki', 'Corki', ['MID', 'ADC'], 'MIX', 8.4, 8.2, 'S', [2,10,3,5,8,8,1,9,7], ['Syndra','Ahri','LeBlanc'], ['Sejuani','Maokai','Poppy']],
  ['Yone', 'Yone', ['MID', 'TOP'], 'MIX', 7.4, 7.8, 'S', [8,2,8,9,9,9,8,8,5], ['Renekton','Akali','Vex'], ['Sejuani','Maokai','Rell']],
  ['Sylas', 'Sylas', ['MID', 'TOP', 'JGL'], 'AP', 6.5, 7.6, 'A', [7,2,8,6,8,7,7,6,6], ['Cassiopeia','Taliyah','Renekton'], ['Sejuani','Vi','Wukong']],
  ['Syndra', 'Syndra', ['MID'], 'AP', 8.2, 2.0, 'A', [3,8,8,2,7,8,7,9,7], ['Sylas','Fizz','Ekko'], ['LeeSin','JarvanIV','Rell']],
  ['Aurora', 'Aurora', ['MID', 'TOP'], 'AP', 8.5, 8.6, 'S', [8,6,8,6,9,7,6,8,7], ['Syndra','Orianna','Azir'], ['Skarner','JarvanIV','Vi']],
  ['Galio', 'Galio', ['MID', 'SUP'], 'AP', 7.9, 6.4, 'A', [9,3,8,4,9,5,10,8,6], ['Smolder','Tristana','Lucian'], ['Camille','JarvanIV','Vi']],
  ['LeBlanc', 'LeBlanc', ['MID', 'SUP'], 'AP', 6.9, 4.8, 'A', [4,8,10,6,5,5,5,7,9], ['Lissandra','Vex','Galio'], ['LeeSin','Vi','XinZhao']],
  ['Tristana', 'Tristana', ['MID', 'ADC'], 'AD', 7.5, 8.4, 'A', [4,4,5,9,8,8,3,9,8], ['Corki','Syndra','Caitlyn'], ['Maokai','Sejuani','Rell']],
  ['Smolder', 'Smolder', ['MID', 'ADC'], 'MIX', 6.2, 7.6, 'A', [1,8,2,4,9,10,2,10,3], ['LeBlanc','Vi','Nocturne'], ['Maokai','Ornn','Braum']],
  ['Hwei', 'Hwei', ['MID', 'SUP'], 'AP', 8.0, 6.0, 'A', [4,9,6,2,9,7,7,10,7], ['Yone','Sylas','Ahri'], ['Skarner','Maokai','Varus']],

  // ADC / FLEX
  ['Varus', 'Varus', ['ADC', 'MID', 'TOP'], 'MIX', 9.3, 6.5, 'S', [6,10,7,2,7,6,7,9,9], ['Sivir','Caitlyn','Nautilus'], ['Karma','Ashe','Maokai']],
  ['Ashe', 'Ashe', ['ADC', 'SUP'], 'AD', 8.9, 6.2, 'S', [7,7,9,2,8,7,9,7,8], ['Samira','Sivir','Lucian'], ['Braum','Seraphine','Varus']],
  ['KaiSa', "Kai'Sa", ['ADC'], 'MIX', 8.1, 2.0, 'S', [5,5,7,5,9,9,1,6,5], ['Caitlyn','Draven','Xayah'], ['Nautilus','Rell','Alistar','Vi']],
  ['Ezreal', 'Ezreal', ['ADC', 'MID'], 'MIX', 8.9, 4.2, 'S', [1,10,3,5,6,7,0,7,7], ['KaiSa','Sivir','Xayah'], ['Karma','Braum','Leona']],
  ['Xayah', 'Xayah', ['ADC'], 'AD', 8.3, 2.0, 'A', [3,5,4,3,9,8,6,8,6], ['Caitlyn','Varus','Ziggy'], ['Rakan','Rell','Nautilus']],
  ['Jinx', 'Jinx', ['ADC'], 'AD', 7.0, 2.0, 'A', [2,6,4,3,10,10,5,9,4], ['Vi','Nautilus','Draven'], ['TahmKench','Lulu','Braum','Ornn']],
  ['Kalista', 'Kalista', ['ADC'], 'AD', 7.4, 2.2, 'S', [8,3,6,2,6,3,7,6,10], ['Ashe','Poppy','Caitlyn'], ['Renata','Rell','Alistar']],
  ['Zeri', 'Zeri', ['ADC'], 'AD', 6.8, 2.2, 'A', [2,5,2,5,10,10,1,8,4], ['Caitlyn','Draven','Ashe'], ['Yuumi','Lulu','Rakan']],
  ['Lucian', 'Lucian', ['ADC', 'MID'], 'AD', 7.3, 5.2, 'A', [3,6,5,5,6,5,0,7,10], ['Caitlyn','Ashe','Xayah'], ['Nami','Milio','Braum']],
  ['Jhin', 'Jhin', ['ADC'], 'AD', 8.4, 2.0, 'A', [5,8,9,2,7,6,7,7,7], ['Sivir','Ezreal','Nautilus'], ['Karma','Rumble','Rell']],
  ['Ziggy', 'Ziggs', ['ADC', 'MID'], 'AP', 7.8, 6.2, 'A', [2,10,2,8,8,7,4,10,8], ['Yasuo','Sivir','Lucian'], ['Maokai','Poppy','Leona']],
  ['CorkiBot', 'Caitlyn', ['ADC'], 'AD', 7.6, 2.0, 'A', [1,9,4,6,6,8,4,8,9], ['Varus','Sivir','Ashe'], ['Lux','Karma','Morgana']],

  // SUPPORT / FLEX
  ['Rell', 'Rell', ['SUP', 'JGL'], 'AP', 9.2, 5.2, 'S', [10,1,8,1,10,6,10,3,7], ['Janna','Poppy','Alistar'], ['KaiSa','Kalista','Azir','Rumble']],
  ['Nautilus', 'Nautilus', ['SUP', 'JGL'], 'AP', 8.8, 4.4, 'S', [9,2,10,1,8,4,10,3,8], ['Braum','Alistar','Renata'], ['KaiSa','Varus','Ahri']],
  ['Alistar', 'Alistar', ['SUP'], 'AP', 8.6, 2.0, 'A', [10,1,8,1,9,5,10,2,6], ['Braum','Sylas','Renata'], ['KaiSa','Kalista','Orianna']],
  ['Rakan', 'Rakan', ['SUP'], 'AP', 8.7, 2.4, 'S', [10,3,8,2,9,6,9,2,6], ['Poppy','Alistar','Morgana'], ['Xayah','Zeri','KaiSa']],
  ['Braum', 'Braum', ['SUP'], 'AD', 8.5, 2.0, 'A', [5,3,6,1,9,7,8,2,6], ['Karma','Renata','Zyra'], ['Lucian','Ashe','Jinx','Smolder']],
  ['Leona', 'Leona', ['SUP'], 'AP', 8.4, 2.0, 'A', [10,1,9,1,8,4,10,2,8], ['Alistar','Braum','Morgana'], ['Varus','KaiSa','Ezreal']],
  ['Renata', 'Renata Glasc', ['SUP'], 'AP', 8.1, 2.2, 'S', [4,4,6,1,10,8,8,3,6], ['Karma','Zyra','Varus'], ['Kalista','Varus','Aphelios']],
  ['Karma', 'Karma', ['SUP', 'MID', 'TOP'], 'AP', 8.4, 8.6, 'A', [2,9,4,2,8,5,4,8,9], ['Rakan','Alistar','Leona'], ['Ezreal','Varus','Caitlyn']],
  ['Neeko', 'Neeko', ['SUP', 'MID'], 'AP', 7.8, 7.6, 'A', [9,7,8,2,9,5,9,8,8], ['Sylas','Braum','Poppy'], ['Kalista','Varus','Ashe']],
  ['TahmKench', 'Tahm Kench', ['SUP', 'TOP'], 'AP', 7.2, 6.6, 'B', [5,2,6,3,7,7,6,4,6], ['Varus','Braum','Rell'], ['Senna','Jinx','Aphelios']],
  ['Lulu', 'Lulu', ['SUP', 'MID'], 'AP', 7.0, 4.0, 'A', [1,6,5,1,9,9,6,4,7], ['Leona','Nautilus','Karma'], ['Jinx','Zeri','KogMaw']],
  ['Nami', 'Nami', ['SUP'], 'AP', 7.2, 2.0, 'A', [4,6,6,1,8,6,7,3,8], ['Braum','Nautilus','Alistar'], ['Lucian','Zeri','Ezreal']]
];

// Normalize Ziggs/Caitlyn Data Dragon IDs cleanly
const DD_KEY_MAP = {
  Ziggy: 'Ziggs',
  CorkiBot: 'Caitlyn'
};

export const CHAMPIONS = RAW_CHAMPS.map((row) => {
  const [rawId, name, roles, dmgType, blindScore, flexScore, metaTier, vec, counters, synergies] = row;
  const id = DD_KEY_MAP[rawId] || rawId;
  return {
    id,
    name,
    roles,
    primaryRole: roles[0],
    dmgType,
    blindScore,
    flexScore,
    metaTier,
    stats: {
      engage: vec[0],
      poke: vec[1],
      pick: vec[2],
      split: vec[3],
      teamfight: vec[4],
      scaling: vec[5],
      cc: vec[6],
      waveclear: vec[7],
      early: vec[8]
    },
    counters: counters.map((c) => DD_KEY_MAP[c] || c),
    synergies: synergies.map((s) => DD_KEY_MAP[s] || s),
    roleSource: 'curated',
    tierSource: 'historical',
    confidence: 'high',
    verified: true
  };
});

export const CHAMP_MAP = new Map(CHAMPIONS.map((c) => [c.id, c]));
export const CURATED_CHAMPION_COUNT = RAW_CHAMPS.length;

export function getChampionCoverageCounts() {
  let curated = 0;
  let heuristic = 0;
  for (const c of CHAMPIONS) {
    if (c.roleSource === 'curated') curated++;
    else heuristic++;
  }
  return { curated, heuristic, total: CHAMPIONS.length };
}

let ddragonVersion = '16.24.1';
const ICON_ID_FIX = {
  Wukong: 'MonkeyKing',
  LeBlanc: 'Leblanc',
  KaiSa: 'Kaisa',
  ChoGath: 'Chogath',
  KhaZix: 'Khazix',
  KogMaw: 'KogMaw',
  VelKoz: 'Velkoz',
  Fiddlesticks: 'Fiddlesticks'
};
export function getChampionIconUrl(champId) {
  const key = ICON_ID_FIX[champId] || champId;
  return `https://ddragon.leagueoflegends.com/cdn/${ddragonVersion}/img/champion/${encodeURIComponent(key)}.png`;
}

export function getChampionSplashUrl(champId) {
  const key = ICON_ID_FIX[champId] || champId;
  return `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(key)}_0.jpg`;
}

/**
 * Fetch latest public Riot Data Dragon patch version AND merge all 170+ official LoL champions
 * so pro pocket picks are never missing (graceful offline fallback keeps our 64 curated champs).
 */
export async function syncDataDragonVersion() {
  try {
    const res = await fetch('https://ddragon.leagueoflegends.com/api/versions.json');
    if (!res.ok) return ddragonVersion;
    const versions = await res.json();
    if (Array.isArray(versions) && typeof versions[0] === 'string') {
      ddragonVersion = versions[0];
    }
    const cRes = await fetch(`https://ddragon.leagueoflegends.com/cdn/${ddragonVersion}/data/en_US/champion.json`);
    if (cRes.ok) {
      const payload = await cRes.json();
      const data = payload?.data || {};
      const tagToRole = { Fighter: 'TOP', Tank: 'TOP', Assassin: 'MID', Mage: 'MID', Marksman: 'ADC', Support: 'SUP' };
      for (const [id, info] of Object.entries(data)) {
        const alreadyHave = CHAMP_MAP.has(id) || Object.values(ICON_ID_FIX).includes(id) && CHAMPIONS.some((c) => ICON_ID_FIX[c.id] === id);
        if (alreadyHave) continue;
        const primary = tagToRole[info.tags?.[0]] || 'MID';
        const roles = [...new Set((info.tags || []).map((t) => tagToRole[t]).filter(Boolean))];
        if (!roles.length) roles.push(primary);
        const atk = info.info?.attack ?? 5;
        const def = info.info?.defense ?? 5;
        const mag = info.info?.magic ?? 5;
        const obj = {
          id,
          name: info.name || id,
          roles,
          primaryRole: roles[0],
          dmgType: mag >= 7 && atk <= 5 ? 'AP' : atk >= 7 && mag <= 5 ? 'AD' : 'MIX',
          blindScore: 6.0,
          flexScore: roles.length > 1 ? 5.2 : 2.2,
          metaTier: 'B',
          stats: {
            engage: Math.min(10, Math.round(def * 0.9 + 1)),
            poke: Math.min(10, Math.round(mag * 0.8 + 1)),
            pick: Math.min(10, Math.round((atk + mag) * 0.45)),
            split: Math.min(10, Math.round(atk * 0.85)),
            teamfight: Math.min(10, Math.round((def + mag) * 0.5)),
            scaling: Math.min(10, Math.round(mag * 0.55 + atk * 0.35)),
            cc: Math.min(10, Math.round(def * 0.8)),
            waveclear: Math.min(10, Math.round(mag * 0.7 + atk * 0.25)),
            early: Math.min(10, Math.round(atk * 0.65 + 2))
          },
          counters: [],
          synergies: [],
          roleSource: 'heuristic',
          tierSource: 'heuristic',
          confidence: 'low',
          verified: false
        };
        CHAMPIONS.push(obj);
        CHAMP_MAP.set(id, obj);
      }
      CHAMPIONS.sort((a, b) => (a.metaTier === 'S' ? 0 : a.metaTier === 'A' ? 1 : 2) - (b.metaTier === 'S' ? 0 : b.metaTier === 'A' ? 1 : 2) || a.name.localeCompare(b.name));
    }
    return ddragonVersion;
  } catch {
    return ddragonVersion;
  }
}

export function getDataDragonVersion() {
  return ddragonVersion;
}
