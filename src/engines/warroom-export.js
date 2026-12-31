/**
 * Coaching War-Room Export Suite (v5 — strict null-safe provenance semantics).
 */
import { CHAMP_MAP, getChampionCoverageCounts } from '../data/champions.js';
import { formatMetric } from './statistical-confidence.js';
import { evaluateNextGameCarryover, inspectCompletedHistoryCompleteness } from './fearless-engine.js';
import { analyzeSimultaneousRoleCoverage } from './pool-pressure.js';

function resolveTeamMeta(teamId, fallbackTag, fallbackName, teamA, teamB, teamsById) {
  if (!teamId) return { id: null, tag: fallbackTag || 'N/A', name: fallbackName || 'N/A' };
  const fromMap = teamsById instanceof Map ? teamsById.get(teamId) : teamsById?.[teamId];
  if (fromMap) return { id: teamId, tag: fromMap.tag || fromMap.name || teamId, name: fromMap.name || fromMap.tag || teamId };
  if (teamA?.id && teamA.id === teamId) return { id: teamId, tag: teamA.tag || teamA.name || teamId, name: teamA.name || teamA.tag || teamId };
  if (teamB?.id && teamB.id === teamId) return { id: teamId, tag: teamB.tag || teamB.name || teamId, name: teamB.name || teamB.tag || teamId };
  return { id: teamId, tag: fallbackTag || teamId, name: fallbackName || teamId };
}

function isExactTeamPair(blueId, redId, anchorAId, anchorBId) {
  if (!blueId || !redId || !anchorAId || !anchorBId) return false;
  if (blueId.toLowerCase() === redId.toLowerCase() || anchorAId.toLowerCase() === anchorBId.toLowerCase()) return false;
  return (blueId === anchorAId && redId === anchorBId) || (blueId === anchorBId && redId === anchorAId);
}

export function summarizeCompletedGames(series, teamA = null, teamB = null, teamsById = null) {
  const anchorAId = teamA?.id || series?.blueTeamId || null;
  const anchorBId = teamB?.id || series?.redTeamId || null;
  const anchorA = resolveTeamMeta(anchorAId, teamA?.tag, teamA?.name, teamA, teamB, teamsById);
  const anchorB = resolveTeamMeta(anchorBId, teamB?.tag, teamB?.name, teamA, teamB, teamsById);

  let winsA = 0;
  let winsB = 0;
  let unknownResults = 0;
  let invalidGames = 0;
  const games = (series?.completedGames || []).map((g, idx) => {
    const blueId = typeof g?.blueTeamId === 'string' && g.blueTeamId ? g.blueTeamId : null;
    const redId = typeof g?.redTeamId === 'string' && g.redTeamId ? g.redTeamId : null;
    const blueMeta = resolveTeamMeta(blueId, g?.blueTeamTag, g?.blueTeamName, teamA, teamB, teamsById);
    const redMeta = resolveTeamMeta(redId, g?.redTeamTag, g?.redTeamName, teamA, teamB, teamsById);
    const winnerSide = g?.winnerSide === 'blue' || g?.winnerSide === 'red' ? g.winnerSide : null;
    const winnerMeta = winnerSide === 'blue' ? blueMeta : winnerSide === 'red' ? redMeta : null;
    const winnerTeamId = winnerMeta?.id || null;

    let invalidReason = null;
    if (g?.valid === false) invalidReason = 'invalid-game';
    else if (!blueId || !redId || !anchorAId || !anchorBId || anchorAId.toLowerCase() === anchorBId.toLowerCase()) invalidReason = 'invalid-participants';
    else if (blueId.toLowerCase() === redId.toLowerCase()) invalidReason = 'self-match';
    else if (!isExactTeamPair(blueId, redId, anchorAId, anchorBId)) invalidReason = 'mismatched-teams';
    else if (!winnerSide) invalidReason = 'missing-winner';

    let counted = false;
    if (!invalidReason) {
      if (winnerTeamId === anchorAId) { winsA++; counted = true; }
      else if (winnerTeamId === anchorBId) { winsB++; counted = true; }
      else invalidReason = 'invalid-participants';
    }
    if (!counted) {
      unknownResults++;
      if (invalidReason && invalidReason !== 'missing-winner') invalidGames++;
    }
    const isPartialRow = unknownResults > 0;
    const cumulativeScoreLabel = !counted
      ? 'N/A'
      : isPartialRow
        ? `${winsA}–${winsB} (partial · ${unknownResults} N/A)`
        : `${winsA}–${winsB}`;

    return {
      gameNumber: g?.gameNumber ?? (idx + 1),
      blueTeamId: blueMeta.id,
      blueTeamTag: blueMeta.tag,
      blueTeamName: blueMeta.name,
      redTeamId: redMeta.id,
      redTeamTag: redMeta.tag,
      redTeamName: redMeta.name,
      bluePicks: Array.isArray(g?.bluePicks) ? g.bluePicks : [],
      redPicks: Array.isArray(g?.redPicks) ? g.redPicks : [],
      validMatchup: !invalidReason || invalidReason === 'missing-winner',
      invalidReason,
      winnerSide,
      winnerTeamId: counted ? winnerTeamId : null,
      winnerTeamTag: counted && winnerMeta ? winnerMeta.tag : 'N/A',
      winnerLabel: counted && winnerSide && winnerMeta?.id ? `${winnerMeta.tag} · ${winnerSide.toUpperCase()}` : 'N/A',
      cumulativeWinsA: counted ? winsA : null,
      cumulativeWinsB: counted ? winsB : null,
      isPartial: isPartialRow,
      priorUnknownCount: unknownResults,
      cumulativeScoreLabel
    };
  });

  const hasGames = games.length > 0;
  const isPartial = unknownResults > 0;
  const scoreLabel = !hasGames
    ? '0–0'
    : isPartial
      ? `${winsA}–${winsB} (partial · ${unknownResults} N/A)`
      : `${winsA}–${winsB}`;

  return {
    bestOf: series?.bestOf ?? 5,
    mode: series?.mode || 'hard',
    teamAId: anchorA.id,
    teamATag: anchorA.tag,
    teamAName: anchorA.name,
    teamBId: anchorB.id,
    teamBTag: anchorB.tag,
    teamBName: anchorB.name,
    winsA,
    winsB,
    unknownResults,
    invalidGames,
    isPartial,
    scoreLabel,
    games
  };
}

export function exportDraftJson(series, teamA, teamB, decisionLog = [], datasetMode = 'SYNTHETIC DEMO', teamsById = null, extraContext = null) {
  const isProtected = String(datasetMode || '').toUpperCase() !== 'SYNTHETIC DEMO';
  const summary = summarizeCompletedGames(series, teamA, teamB, teamsById);
  const histComp = inspectCompletedHistoryCompleteness(series);
  // Never emit raw protected character IDs (numeric or opaque UUID/string) in protected exports.
  // Explicitly separate:
  //  - `protectedSourceIdSet` (`redacted_protected_id_count`): ALL distinct raw source characterIds
  //    withheld from export (including curated-matched IDs like `cat-azir` / `cat-ori`).
  //  - `outsideProtectedIdSet` (`redacted_outside_catalog_id_count`): ONLY withheld IDs that are
  //    genuinely outside catalog, unnamed, or ambiguous curated-name collisions.
  const outsideProtectedIdSet = new Set([
    ...(extraContext?.metricsA?.catalogCoverage?.outsideCatalogProtectedIds || []),
    ...(extraContext?.metricsB?.catalogCoverage?.outsideCatalogProtectedIds || [])
  ].map(String));
  const protectedSourceIdSet = new Set([
    ...outsideProtectedIdSet,
    ...(extraContext?.metricsA?.catalogCoverage?.protectedSourceIds || []),
    ...(extraContext?.metricsB?.catalogCoverage?.protectedSourceIds || []),
    ...(extraContext?.protectedIds || [])
  ].map(String));
  const curatedMatchedSourceIds = new Set([...protectedSourceIdSet].filter((id) => !outsideProtectedIdSet.has(id)));
  const isOpaqueProtectedId = (id) => protectedSourceIdSet.has(String(id)) || /^\d{6,}$/.test(String(id));
  const isOutsideProtectedId = (id) => outsideProtectedIdSet.has(String(id)) || (!curatedMatchedSourceIds.has(String(id)) && /^\d{6,}$/.test(String(id)));
  const sanitizeChampArr = (arr) => Array.isArray(arr)
    ? arr.map((id) => (isProtected && isOpaqueProtectedId(id) ? 'Unknown' : id))
    : arr;
  const boardOutsideChamps = [
    ...(series?.completedGames || []).flatMap((g) => [...(g?.blueBans || []), ...(g?.redBans || []), ...(g?.bluePicks || []), ...(g?.redPicks || [])]),
    ...(series?.current?.blueBans || []), ...(series?.current?.redBans || []),
    ...(series?.current?.bluePicks || []), ...(series?.current?.redPicks || []),
    ...(decisionLog || []).map((d) => d?.champId)
  ].filter((id) => typeof id === 'string' && id.trim().length > 0 && !CHAMP_MAP.has(id) && !curatedMatchedSourceIds.has(id));
  const rawOutsideIds = [...new Set([
    ...(extraContext?.metricsA?.catalogCoverage?.outsideCatalogIds || []),
    ...(extraContext?.metricsB?.catalogCoverage?.outsideCatalogIds || []),
    ...(extraContext?.outsideCatalogIds || []),
    ...boardOutsideChamps
  ].filter((id) => typeof id === 'string' && id.trim().length > 0 && !CHAMP_MAP.has(id) && !curatedMatchedSourceIds.has(id)))].sort();
  const ambiguousIds = new Set([
    ...(extraContext?.metricsA?.catalogCoverage?.ambiguousSourceIds || []),
    ...(extraContext?.metricsB?.catalogCoverage?.ambiguousSourceIds || [])
  ]);
  const unknownIdentityCount = (extraContext?.metricsA?.catalogCoverage?.unknownIdentityCount || 0) + (extraContext?.metricsB?.catalogCoverage?.unknownIdentityCount || 0);
  const redactedOutsideCount = isProtected
    ? [...new Set([...rawOutsideIds.filter(isOutsideProtectedId), ...ambiguousIds])].length
    : 0;
  const redactedProtectedCount = isProtected
    ? [...new Set([...protectedSourceIdSet, ...rawOutsideIds.filter(isOpaqueProtectedId)])].length
    : 0;
  const outsideCatalogIds = isProtected ? rawOutsideIds.filter((id) => !isOpaqueProtectedId(id)) : rawOutsideIds;
  const covCounts = getChampionCoverageCounts();
  return JSON.stringify({
    schema: 'nexusforge-draft/v2',
    exported_at: new Date().toISOString(),
    dataset_mode: datasetMode,
    protected_local_data: isProtected,
    practice_series_note: 'Active/practice draft series tracked independently of the replay scouting dataset; sides may swap per game.',
    catalog_coverage: {
      curated_catalog_size: covCounts.curated,
      loaded_catalog_size: covCounts.total,
      outside_catalog_ids: outsideCatalogIds,
      ambiguous_match_count: ambiguousIds.size,
      unknown_identity_count: unknownIdentityCount,
      redacted_outside_catalog_id_count: redactedOutsideCount,
      redacted_protected_id_count: redactedProtectedCount,
      redaction_definition: 'redacted_protected_id_count counts distinct raw protected source characterIds withheld from export (including curated-matched IDs); redacted_outside_catalog_id_count counts only withheld IDs that are outside catalog, unnamed, or ambiguous.',
      has_partial_coverage: rawOutsideIds.length > 0 || unknownIdentityCount > 0 || ambiguousIds.size > 0
    },
    history_completeness: {
      total_games: histComp.totalGames,
      complete_games: histComp.completeGames,
      partial_games: histComp.partialGames,
      is_partial_history: histComp.isPartial,
      missing_picks_total: histComp.missingPicksTotal,
      missing_bans_total: histComp.missingBansTotal,
      warning: histComp.summary || null
    },
    mode: series.mode,
    best_of: series.bestOf,
    blue_team: resolveTeamMeta(series.blueTeamId, null, null, teamA, teamB, teamsById).name,
    red_team: resolveTeamMeta(series.redTeamId, null, null, teamA, teamB, teamsById).name,
    score_summary: {
      format: `Bo${summary.bestOf}`,
      team_a_id: summary.teamAId,
      team_a_tag: summary.teamATag,
      team_b_id: summary.teamBId,
      team_b_tag: summary.teamBTag,
      team_a_wins: summary.winsA,
      team_b_wins: summary.winsB,
      unknown_results: summary.unknownResults,
      invalid_games: summary.invalidGames,
      is_partial: summary.isPartial,
      score_label: `${summary.teamATag} ${summary.scoreLabel} ${summary.teamBTag}`
    },
    completed_games: summary.games.map((g, i) => ({
      ...(series.completedGames[i] || {}),
      blueBans: sanitizeChampArr(series.completedGames[i]?.blueBans),
      redBans: sanitizeChampArr(series.completedGames[i]?.redBans),
      bluePicks: sanitizeChampArr(series.completedGames[i]?.bluePicks),
      redPicks: sanitizeChampArr(series.completedGames[i]?.redPicks),
      gameNumber: g.gameNumber,
      blue_team_tag: g.blueTeamTag,
      blue_team_name: g.blueTeamName,
      red_team_tag: g.redTeamTag,
      red_team_name: g.redTeamName,
      valid_matchup: g.validMatchup,
      invalid_reason: g.invalidReason,
      winner_team_id: g.winnerTeamId,
      winner_team_tag: g.winnerTeamTag,
      winner_side_label: g.winnerLabel,
      is_partial_score: g.isPartial,
      prior_unknown_count: g.priorUnknownCount,
      cumulative_score_label: g.cumulativeScoreLabel
    })),
    active_game: {
      game_number: series.gameNumber,
      ...series.current,
      blueBans: sanitizeChampArr(series.current?.blueBans),
      redBans: sanitizeChampArr(series.current?.redBans),
      bluePicks: sanitizeChampArr(series.current?.bluePicks),
      redPicks: sanitizeChampArr(series.current?.redPicks)
    },
    decisions: isProtected ? [] : decisionLog,
    protected_decision_note: isProtected ? 'Decision diagnostics omitted from export while protected local data is active.' : null
  }, null, 2);
}

export function exportScoutingCsv(teamName, metrics, datasetMode = 'SYNTHETIC DEMO') {
  const esc = (v) => {
    const raw = String(v ?? 'N/A');
    const safe = (typeof v !== 'number' && /^\s*[=+\-@\t\r]/.test(raw)) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const lines = [['DatasetMode', 'Team', 'Champion', 'Role', 'Games', 'ObservedWR%', 'BayesianAdjWR%', 'EffectiveN', 'Confidence', 'KDA', 'CS/m', 'BansAgainst', 'TargetBanPriority'].join(',')];
  for (const p of metrics.topPicks || []) {
    lines.push([
      datasetMode, teamName, p.name, p.roleLabel || (p.role === 'Unknown' ? 'N/A' : p.role), p.games,
      p.winRate == null ? 'N/A' : p.winRate,
      p.adjWinRate == null ? 'N/A' : p.adjWinRate,
      p.effectiveN ?? 'N/A',
      p.confidence ?? 'N/A',
      p.kda == null ? 'N/A' : p.kda,
      p.cspm == null ? 'N/A' : p.cspm,
      p.bansAgainst == null ? 'N/A' : p.bansAgainst,
      Math.round(p.games * 5.5 + (p.adjWinRate ?? 50) * 0.45 + (p.bansAgainst ?? 0) * 7.5 + (p.flexScore != null ? p.flexScore * 2.5 : 0))
    ].map(esc).join(','));
  }
  return lines.join('\n');
}

export function exportWarRoomHtml({ teamA, teamB, metricsA, metricsB, mc, draftSeries, notes = [], datasetMode = 'SYNTHETIC DEMO', decisions = [], preObjectiveAnalysis = null, activeGameLabel = '', seriesPreObjectiveSummary = null, teamsById = null, poolOptions = null }) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const banRows = (metricsB.targetBans || []).map((b) => {
    const outBadge = b.inCatalog === false ? ' <span class="badge" style="background:#fef3c7; color:#92400e;">Outside catalog</span>' : '';
    const roleTxt = b.roleLabel || (!b.role || b.role === 'Unknown' ? 'N/A' : b.role);
    const prioTxt = b.priorityPartial ? `${b.priority}* (flex N/A)` : String(b.priority);
    return `
    <tr>
      <td><strong>${esc(b.name)}</strong>${outBadge}</td>
      <td>${esc(roleTxt)}</td>
      <td>${b.games}</td>
      <td>${b.winRate == null ? 'N/A' : `${b.winRate}%`}</td>
      <td>${b.adjWinRate == null ? 'N/A' : `${b.adjWinRate}% (${esc(b.confidence)})`}</td>
      <td>${b.bansAgainst == null ? 'N/A' : b.bansAgainst}</td>
      <td><strong>${esc(prioTxt)}</strong></td>
    </tr>`;
  }).join('');
  const isProtectedHtml = String(datasetMode || '').toUpperCase() !== 'SYNTHETIC DEMO';
  const outsideProtectedHtmlSet = new Set([
    ...(metricsA?.catalogCoverage?.outsideCatalogProtectedIds || []),
    ...(metricsB?.catalogCoverage?.outsideCatalogProtectedIds || [])
  ].map(String));
  const protectedSourceHtmlSet = new Set([
    ...outsideProtectedHtmlSet,
    ...(metricsA?.catalogCoverage?.protectedSourceIds || []),
    ...(metricsB?.catalogCoverage?.protectedSourceIds || [])
  ].map(String));
  const curatedMatchedHtmlIds = new Set([...protectedSourceHtmlSet].filter((id) => !outsideProtectedHtmlSet.has(id)));
  const isOpaqueProtectedId = (id) => protectedSourceHtmlSet.has(String(id)) || /^\d{6,}$/.test(String(id));
  const isOutsideProtectedHtmlId = (id) => outsideProtectedHtmlSet.has(String(id)) || (!curatedMatchedHtmlIds.has(String(id)) && /^\d{6,}$/.test(String(id)));
  const rawOutsideHtmlIds = [...new Set([
    ...(metricsA?.catalogCoverage?.outsideCatalogIds || []),
    ...(metricsB?.catalogCoverage?.outsideCatalogIds || []),
    ...((draftSeries?.completedGames || []).flatMap((g) => [...(g?.blueBans || []), ...(g?.redBans || []), ...(g?.bluePicks || []), ...(g?.redPicks || [])])),
    ...(draftSeries?.current?.blueBans || []), ...(draftSeries?.current?.redBans || []),
    ...(draftSeries?.current?.bluePicks || []), ...(draftSeries?.current?.redPicks || []),
    ...((decisions || []).map((d) => d?.champId))
  ].filter((id) => typeof id === 'string' && id.trim().length > 0 && !CHAMP_MAP.has(id) && !curatedMatchedHtmlIds.has(id)))].sort();
  const ambiguousHtmlIds = new Set([
    ...(metricsA?.catalogCoverage?.ambiguousSourceIds || []),
    ...(metricsB?.catalogCoverage?.ambiguousSourceIds || [])
  ]);
  const unknownIdentityHtmlCount = (metricsA?.catalogCoverage?.unknownIdentityCount || 0) + (metricsB?.catalogCoverage?.unknownIdentityCount || 0);
  const redactedHtmlOutsideCount = isProtectedHtml
    ? [...new Set([...rawOutsideHtmlIds.filter(isOutsideProtectedHtmlId), ...ambiguousHtmlIds])].length
    : 0;
  const redactedHtmlIdCount = isProtectedHtml
    ? [...new Set([...protectedSourceHtmlSet, ...rawOutsideHtmlIds.filter(isOpaqueProtectedId)])].length
    : 0;
  const outsideCatalogIds = isProtectedHtml ? rawOutsideHtmlIds.filter((id) => !isOpaqueProtectedId(id)) : rawOutsideHtmlIds;
  const hasUndocumentedRoles = [
    ...(metricsA?.topPicks || []),
    ...(metricsB?.topPicks || [])
  ].some((p) => !p?.role || p.role === 'Unknown');
  const unknownSideCount = Math.max(metricsA?.unknownSideGames || 0, metricsB?.unknownSideGames || 0);
  const hasPartialHtmlCov = rawOutsideHtmlIds.length > 0 || ambiguousHtmlIds.size > 0 || unknownIdentityHtmlCount > 0;
  const partialCatalogBanner = (hasPartialHtmlCov || hasUndocumentedRoles || unknownSideCount > 0)
    ? `<div class="box" style="margin:0 0 18px; border-color:#d97706; background:#fffbeb; color:#78350f; font-size:12px;">${hasPartialHtmlCov ? `<strong>Partial Catalog Coverage:</strong> ${rawOutsideHtmlIds.length ? `Preserved ${rawOutsideHtmlIds.length} outside-catalog champion entry/entries from history${outsideCatalogIds.length ? `: <strong>${esc(outsideCatalogIds.join(', '))}</strong>` : ''}` : 'No named outside-catalog champions'}${ambiguousHtmlIds.size ? ` · <strong>${ambiguousHtmlIds.size} ambiguous curated-name collision(s)</strong> kept separate` : ''}${unknownIdentityHtmlCount ? ` · <strong>${unknownIdentityHtmlCount} unknown-identity pick(s)</strong>` : ''}${redactedHtmlIdCount ? ` (${redactedHtmlIdCount} raw protected ID(s) omitted from export${redactedHtmlOutsideCount !== redactedHtmlIdCount ? `; ${redactedHtmlOutsideCount} outside-catalog/ambiguous` : ''})` : ''}. They are NOT treated as illegal picks or zero-game entries; missing role, flex, blind, counter, and synergy analytics remain <strong>N/A</strong> (offline curated registry: ${getChampionCoverageCounts().curated} champions; no external lookup).` : ''}${hasPartialHtmlCov && (hasUndocumentedRoles || unknownSideCount > 0) ? '<br/>' : ''}${hasUndocumentedRoles ? '<strong>Undocumented Match Roles:</strong> Picks/players without an explicit role are shown as <strong>N/A</strong> — never inferred from player array order or champion registry.' : ''}${hasUndocumentedRoles && unknownSideCount > 0 ? '<br/>' : ''}${unknownSideCount > 0 ? `<strong>Unknown/Conflicting Historical Sides:</strong> ${unknownSideCount} game(s) lack unambiguous Blue/Red sides — historical side win rates are <strong>N/A</strong> (never inferred from team array order) and stay separate from the active manual Blue/Red draft board.` : ''}</div>`
    : '';

  const summary = summarizeCompletedGames(draftSeries, teamA, teamB, teamsById);
  const histComp = inspectCompletedHistoryCompleteness(draftSeries);
  const safeHtmlChamp = (c) => {
    const ch = CHAMP_MAP.get(c);
    if (ch) return esc(ch.name);
    if (isProtectedHtml && isOpaqueProtectedId(c)) return 'Unknown';
    return esc(c);
  };
  const gameRows = summary.games.map((g, idx) => {
    const hc = histComp.perGame[idx];
    const partTag = hc && !hc.isComplete ? ` <span class="badge" style="background:#fef3c7; color:#92400e;">Partial ${hc.picks}/10p · ${hc.bans}/10b</span>` : '';
    return `
    <tr>
      <td><strong>G${esc(g.gameNumber)}</strong>${partTag}</td>
      <td><span class="badge" style="margin-right:4px;">${esc(g.blueTeamTag)} · BLUE</span> ${g.bluePicks.map(safeHtmlChamp).join(', ') || 'N/A'}</td>
      <td><span class="badge" style="background:#ffe4e6; color:#be123c; margin-right:4px;">${esc(g.redTeamTag)} · RED</span> ${g.redPicks.map(safeHtmlChamp).join(', ') || 'N/A'}</td>
      <td><strong>${esc(g.winnerLabel)}</strong>${g.invalidReason ? ` <span style="font-size:10.5px; color:#64748b;">(${esc(g.invalidReason)})</span>` : ''}</td>
      <td><strong>${esc(g.cumulativeScoreLabel)}</strong></td>
    </tr>`;
  }).join('');

  const isSyntheticExport = String(datasetMode || '').toUpperCase() === 'SYNTHETIC DEMO';
  const decRows = (decisions || []).filter((d) => d && typeof d === 'object').slice(-20).map((d) => {
    const rule = d.nextGameEffect?.shortTag
      ? d.nextGameEffect
      : evaluateNextGameCarryover({ mode: draftSeries?.mode || 'hard', gameNumber: d.gameNumber || draftSeries?.gameNumber || 1, bestOf: draftSeries?.bestOf || 5, completedGames: [] }, d.champId, d.action || 'ban');
    const ruleDetail = [rule.shortTag, rule.conditionalLabel].filter(Boolean).join(' · ');
    const snap = isSyntheticExport && d.sensitivitySnapshot?.available
      ? `<br/><span style="font-size:10.5px; color:#334155;">Check (${esc(d.sensitivitySnapshot.stability)}, uncalibrated): ${esc(d.sensitivitySnapshot.plainHeadline)} · Sample: ${esc(d.sensitivitySnapshot.sampleLabel)}${d.sensitivitySnapshot.g5Consequence ? ` · ${esc(d.sensitivitySnapshot.g5Consequence)}` : ''}</span>`
      : '';
    const rawDecLabel = d.champName || d.champId;
    const decLabel = isProtectedHtml && isOpaqueProtectedId(d.champId) && (!d.champName || d.champName === d.champId) ? 'Unknown' : rawDecLabel;
    return `
    <tr>
      <td>G${d.gameNumber} ${esc(d.stepLabel)}</td>
      <td>${esc(d.side?.toUpperCase())} ${esc(d.action?.toUpperCase())}</td>
      <td><strong>${esc(decLabel)}</strong>${d.override ? ' (Override)' : ''}</td>
      <td style="font-size:11.5px;">${esc(ruleDetail)}${snap}</td>
      <td>${esc(d.coachNote || '')}</td>
    </tr>`;
  }).join('');

  const replayKind = String(datasetMode || '').toUpperCase() === 'SYNTHETIC DEMO' ? 'Synthetic Replay Dataset' : `${esc(datasetMode)} Replay`;
  const poSection = (() => {
    const label = activeGameLabel ? ` — ${esc(activeGameLabel)}` : '';
    if (!preObjectiveAnalysis || !preObjectiveAnalysis.available) {
      const reason = esc(preObjectiveAnalysis?.reason || 'N/A — event feed with recorded timestamps required.');
      return `<h2>Pre-Objective 45s Event Windows${label}</h2><div style="font-size:11.5px; color:#64748b; margin-bottom:6px;">${replayKind} — separate from the practice draft log above.</div><div class="box" style="margin-bottom:18px; color:#475569;"><strong>N/A</strong> · ${reason}<br/><span style="font-size:11.5px;">Event log only — never infers vision, wards, or continuous player positions.</span></div>`;
    }
    const cov = preObjectiveAnalysis.coverage;
    const rows = (preObjectiveAnalysis.windows || []).map((w) => `
      <tr>
        <td><strong>${esc(w.objective)}</strong></td>
        <td>${esc(w.side.toUpperCase())}</td>
        <td>${esc(w.windowLabel)}${w.clamped ? ' (clamped)' : ''}</td>
        <td>B ${w.blueKills} / R ${w.redKills}</td>
        <td>${w.otherObjectives}</td>
        <td>${w.eventCount}</td>
      </tr>
    `).join('');
    return `<h2>Pre-Objective ${preObjectiveAnalysis.windowSec}s Event Windows${label}</h2>
      <div style="font-size:12px; color:#475569; margin-bottom:8px;"><strong>${replayKind}</strong> (separate from the practice draft log above) · Coverage: <strong>${cov.timedObjectives}/${cov.totalObjectives}</strong> objectives timed · <strong>${cov.timedEvents}/${cov.totalEvents}</strong> events timed${preObjectiveAnalysis.reason ? ` · ${esc(preObjectiveAnalysis.reason)}` : ''}<br/>${esc(preObjectiveAnalysis.disclaimer)}</div>
      <table><thead><tr><th>Objective</th><th>Side</th><th>Window</th><th>Pre-Window Kills</th><th>Prior Obj.</th><th>Events</th></tr></thead><tbody>${rows}</tbody></table>`;
  })();

  const poSeriesSection = (() => {
    if (!seriesPreObjectiveSummary) return '';
    const s = seriesPreObjectiveSummary;
    const head = `<h2>Series Pre-Objective ${s.windowSec}s Summary${s.seriesId ? ` — Series ${esc(s.seriesId)}` : ''}</h2>`;
    if (!s.available) {
      return `${head}<div style="font-size:11.5px; color:#64748b; margin-bottom:6px;">${replayKind} — separate from the practice draft log above.</div><div class="box" style="margin-bottom:18px; color:#475569;"><strong>N/A</strong> · Source: <code>${esc(s.source)}</code> · ${esc(s.reason)}<br/><span style="font-size:11.5px;">${esc(s.disclaimer)}</span></div>`;
    }
    const showSes = Boolean(s.multiSession) || s.perGame.some((g) => g.session != null && g.session !== '');
    const rows = s.perGame.map((g) => {
      const sesTag = showSes && g.session != null && g.session !== '' ? ` (ses.${esc(g.session)})` : '';
      const keyTag = g.gameKey ? `<br/><code style="font-size:10px; color:#64748b;">${esc(g.gameKey)}</code>` : '';
      const ambTag = g.ambiguousKey ? ` <strong style="color:#b45309;">[duplicate ID]</strong>` : '';
      return `
      <tr>
        <td>G${g.gameNumber}${sesTag} (${esc(g.blueTeamName)} vs ${esc(g.redTeamName)})${ambTag}${keyTag}</td>
        <td>${g.available ? `${g.timedObjectives}/${g.totalObjectives} (${g.coveragePct ?? 'N/A'}%)` : 'N/A'}</td>
        <td>${g.available ? g.windowsCount : 'N/A'}</td>
        <td>${g.available ? `B ${g.blueKills} / R ${g.redKills}` : 'N/A'}</td>
        <td>${g.available ? g.priorObjectives : 'N/A'}</td>
      </tr>`;
    }).join('');
    const sesMeta = s.multiSession ? ` · Sessions: <strong>${esc(s.distinctSessions.join(', '))}</strong>` : '';
    const exclMeta = s.excludedInvalidCount > 0 ? ` · Excluded invalid/reverted: <strong>${s.excludedInvalidCount}</strong>` : '';
    return `${head}
      <div style="font-size:12px; color:#475569; margin-bottom:8px;"><strong>${replayKind}</strong> (separate from the practice draft log above) · Source: <code>${esc(s.source)}</code> · Games covered: <strong>${s.gamesWithTimedObjectives}/${s.gamesTotal}</strong>${sesMeta}${exclMeta} · Objectives timed: <strong>${s.timedObjectives}/${s.totalObjectives}</strong> · Total pre-window kills: <strong>B ${s.totalPreWindowBlueKills} / R ${s.totalPreWindowRedKills}</strong>${s.reason ? ` · ${esc(s.reason)}` : ''}<br/>${esc(s.disclaimer)}</div>
      <table><thead><tr><th>Game</th><th>Obj. Coverage</th><th>Windows</th><th>Pre-Window Kills</th><th>Prior Obj.</th></tr></thead><tbody>${rows}</tbody></table>`;
  })();

  const simCovSection = (() => {
    if (!draftSeries) return '';
    const blueTeam = resolveTeamMeta(draftSeries.blueTeamId || teamA.id, teamA.tag, teamA.name, teamA, teamB, teamsById);
    const redTeam = resolveTeamMeta(draftSeries.redTeamId || teamB.id, teamB.tag, teamB.name, teamA, teamB, teamsById);
    const blueObj = (teamsById?.get(blueTeam.id)) || (blueTeam.id === teamA.id ? teamA : teamB);
    const redObj = (teamsById?.get(redTeam.id)) || (redTeam.id === teamB.id ? teamB : teamA);
    const opts = poolOptions && typeof poolOptions === 'object' ? poolOptions : {};
    const covB = analyzeSimultaneousRoleCoverage(draftSeries, blueObj, null, { ...opts, side: 'blue' });
    const covR = analyzeSimultaneousRoleCoverage(draftSeries, redObj, null, { ...opts, side: 'red' });
    const renderRow = (lbl, c) => {
      const statusTxt = !c.available
        ? 'N/A (insufficient evidence)'
        : c.status === 'ROLE_CONFLICT'
          ? 'Role-position conflict (not a ban)'
          : c.status === 'META_TIER_GAP'
            ? 'No S/A in role (lower tier exists)'
            : c.status === 'SHARED_FLEX_BOTTLENECK'
              ? 'Scarcity — shared flex bottleneck'
              : c.status === 'PROHIBITED_OR_EMPTY'
                ? 'Prohibited / 0 left'
                : '5/5 legal distinct';
      const activeAsgn = c.currentComposition?.ownPicksTotal > 0 ? c.currentComposition.assignment : c.singleRoster.assignment;
      const asgn = c.available
        ? Object.entries(activeAsgn).map(([r, id]) => `${r}:${id}`).join(', ') || 'none'
        : 'N/A';
      const limitLine = c.available && c.singleRoster.complete && c.nextLineupBottleneckRoles?.length
        ? `<br/><span style="color:#475569;">Additional lineup (${c.exactFullRosters + 1}) limit (S/A meta only — does not block draft or guarantee G5 lock): ${esc(c.nextLineupBottleneckRoles.join(', '))}</span>`
        : '';
      const ts = c.temporalScope;
      const scopeLine = ts
        ? `<br/><span style="color:#64748b; font-size:10.5px;">Temporal scope: ${ts.confirmedFearlessLockedCount} confirmed Fearless lock(s) · ${ts.currentGameBansCount} current-game ban(s) · ${ts.currentGamePicksCount} current-game pick(s)${c.scope?.lowerTierFallbackAvailable ? ` · Lower-tier legal fallback covers ${c.scope.allTiersLegalSize}/5` : ''}</span>`
        : '';
      const countTxt = !c.available
        ? 'N/A'
        : c.currentComposition?.ownPicksTotal > 0
          ? `${c.currentComposition.ownPickConflict ? `${c.currentComposition.ownPicksMatched}/${c.currentComposition.ownPicksTotal} fixed fit` : `${c.currentComposition.size} distinct incl. fixed`} (${c.exactFullRosters} reserve full)`
          : `${c.singleRoster.size} distinct (${c.exactFullRosters} full)`;
      const reserveNote = c.available && c.reserveStatus && c.reserveStatus !== c.status
        ? `<br/><span style="color:#475569; font-size:10.5px;">Reserves only: ${esc(c.reserveStatus)}${c.reserveBottleneckRoles?.length ? ` (${esc(c.reserveBottleneckRoles.join(', '))})` : ''} · Composition: ${esc(c.compositionStatus || c.status)}</span>`
        : '';
      return `<tr><td><strong>${esc(lbl)}</strong></td><td>${esc(statusTxt)}</td><td>${esc(countTxt)}</td><td style="font-size:11.5px;">${esc(c.summary)}${reserveNote}${limitLine}${scopeLine}<br/><span style="color:#475569;">Assignment: ${esc(asgn)}</span></td></tr>`;
    };
    return `<h2>Simultaneous 5-Role Coverage &amp; Shared-Flex Audit</h2>
      <div style="font-size:11.5px; color:#475569; margin-bottom:8px;">One distinct champion per role (zero double-counting). <strong>Scope:</strong> S/A meta-tier remaining pool (excludes active-game picks/bans; lower-tier legal picks may still exist). Does not present an additional S/A lineup limit as draft impossibility or guaranteed G5 lockout, and reports <strong>N/A</strong> when role-eligibility data is missing.</div>
      <table><thead><tr><th>Side · Team</th><th>Status / Cause</th><th>Max Distinct</th><th>Bottleneck &amp; Assignment</th></tr></thead><tbody>${renderRow(`${blueTeam.tag} · BLUE`, covB)}${renderRow(`${redTeam.tag} · RED`, covR)}</tbody></table>`;
  })();

  const protectedBanner = String(datasetMode || '').toUpperCase() !== 'SYNTHETIC DEMO'
    ? `<div style="margin:0 0 18px; padding:10px 14px; border:1px solid #d97706; background:#fef3c7; color:#78350f; border-radius:8px; font-size:12.5px; font-weight:600;">PROTECTED LOCAL DATA (${esc(datasetMode)}) — Keep strictly local. Do not upload, publish, share, or redistribute proprietary extracts.</div>`
    : '';

  const activeMode = String(draftSeries?.mode || 'hard').toUpperCase();
  const activeBestOf = Number(draftSeries?.bestOf ?? 5);
  const isHardBo5 = activeMode === 'HARD' && activeBestOf === 5;
  const blueMetaActive = resolveTeamMeta(draftSeries?.blueTeamId || teamA.id, teamA.tag, teamA.name, teamA, teamB, teamsById);
  const redMetaActive = resolveTeamMeta(draftSeries?.redTeamId || teamB.id, teamB.tag, teamB.name, teamA, teamB, teamsById);

  let mcRejectReason = null;
  let mcValid = false;
  if (mc && typeof mc === 'object') {
    const pA = mc.teamA?.seriesWinPct;
    const pB = mc.teamB?.seriesWinPct;
    const badIntegrity = mc.integrity && (
      mc.integrity.exhaustedSlots > 0 || mc.integrity.duplicatePicks > 0 ||
      mc.integrity.lockedViolations > 0 || mc.integrity.bannedPicks > 0
    );
    if (!isHardBo5) mcRejectReason = `Hard Bo5 MC does not apply to active ${activeMode} Bo${activeBestOf}`;
    else if (mc.mode != null && String(mc.mode).toLowerCase() !== 'hard') mcRejectReason = `simulation mode (${mc.mode}) does not match HARD`;
    else if (mc.bestOf != null && Number(mc.bestOf) !== 5) mcRejectReason = `simulation format (Bo${mc.bestOf}) does not match Bo5`;
    else if (badIntegrity) mcRejectReason = 'simulation failed legality/pool integrity checks';
    else if ((mc.teamA?.id != null && mc.teamA.id !== teamA.id) || (mc.teamB?.id != null && mc.teamB.id !== teamB.id)) {
      mcRejectReason = 'simulation teams do not match exported matchup';
    } else if (!Number.isFinite(pA) || !Number.isFinite(pB) || pA < 0 || pA > 100 || pB < 0 || pB > 100 || Math.abs((pA + pB) - 100) > 1) {
      mcRejectReason = 'simulation probability values are invalid';
    } else if (
      draftSeries?.blueTeamId === teamA.id && draftSeries?.redTeamId === teamB.id &&
      !summary.isPartial && summary.invalidGames === 0 &&
      Number.isInteger(mc.startWinsA) && Number.isInteger(mc.startWinsB) &&
      (mc.startWinsA !== summary.winsA || mc.startWinsB !== summary.winsB)
    ) {
      mcRejectReason = `simulation start score (${mc.startWinsA}–${mc.startWinsB}) does not match active series score (${summary.winsA}–${summary.winsB})`;
    } else {
      mcValid = true;
    }
  }

  const mcRowLabel = mcValid
    ? 'Estimated Draft Advantage (Hard Bo5 MC)'
    : `Series Draft Advantage (${activeMode} Bo${activeBestOf})`;
  const mcAVal = mcValid ? `${mc.teamA.seriesWinPct}%` : 'N/A';
  const mcBVal = mcValid ? `${mc.teamB.seriesWinPct}%` : 'N/A';
  const mcLockCount = mcValid && Number.isInteger(mc.initialLockedCount) && mc.initialLockedCount >= 0 ? mc.initialLockedCount : null;
  const mcScoreDiffersFromActive = mcValid && Number.isInteger(mc.startWinsA) && Number.isInteger(mc.startWinsB) && (mc.startWinsA !== summary.winsA || mc.startWinsB !== summary.winsB);
  const mcOriginTag = mcValid && Number.isInteger(mc.startWinsA) && Number.isInteger(mc.startWinsB)
    ? (mcScoreDiffersFromActive
      ? `separate from active ${summary.winsA}–${summary.winsB}`
      : (mc.startWinsA === 0 && mc.startWinsB === 0 && (mcLockCount === null || mcLockCount === 0))
        ? 'fresh Bo5 baseline'
        : `active G${draftSeries?.gameNumber || (mc.startWinsA + mc.startWinsB + 1)} state · conditional G4–G5`)
    : '';
  const mcScopeBannerText = mcValid
    ? `Active format: ${activeMode} · Bo${activeBestOf} (${blueMetaActive.tag} BLUE vs ${redMetaActive.tag} RED). Experimental Hard Bo5 Monte Carlo (${Number.isInteger(mc.startWinsA) && Number.isInteger(mc.startWinsB) ? `from ${mc.startWinsA}–${mc.startWinsB} · ` : ''}${Number.isFinite(mc.samplingSePct) ? `SE ±${mc.samplingSePct}% · ` : ''}${mcLockCount !== null ? `${mcLockCount} locked · ` : ''}${mcOriginTag ? `${mcOriginTag} · ` : ''}calibrated: false, uncalibrated heuristic — not a validated match prediction) applies to both ${teamA.tag} and ${teamB.tag}.`
    : mcRejectReason
      ? `Active format: ${activeMode} · Bo${activeBestOf} (${blueMetaActive.tag} BLUE vs ${redMetaActive.tag} RED). Series Draft Advantage is N/A for both ${teamA.tag} and ${teamB.tag}: incompatible simulation withheld (${mcRejectReason}).`
      : !isHardBo5
        ? `Active format: ${activeMode} · Bo${activeBestOf} (${blueMetaActive.tag} BLUE vs ${redMetaActive.tag} RED). Series Draft Advantage is N/A for both ${teamA.tag} and ${teamB.tag}: Hard Bo5 Monte Carlo simulator does not apply to ${activeMode} Bo${activeBestOf}.`
        : `Active format: ${activeMode} · Bo${activeBestOf} (${blueMetaActive.tag} BLUE vs ${redMetaActive.tag} RED). Series Draft Advantage is N/A for both ${teamA.tag} and ${teamB.tag}: simulation not run or champion pools incomplete.`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>NexusForge War-Room Brief — ${esc(teamA.tag)} vs ${esc(teamB.tag)}</title>
  <style>
    body { font-family: ui-sans-serif, system-ui, sans-serif; color: #0f172a; max-width: 1020px; margin: 28px auto; padding: 0 20px; line-height: 1.5; }
    .hdr { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; border-bottom: 3px solid #00aeef; padding-bottom: 14px; margin-bottom: 22px; }
    .hdr > div { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
    .vs { font-size: 28px; font-weight: 800; overflow-wrap: anywhere; }
    .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; margin-bottom: 12px; }
    .box { border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; overflow-wrap: anywhere; word-break: break-word; }
    .scope-note { background: #f8fafc; font-size: 12px; color: #334155; margin-bottom: 22px; padding: 10px 14px; overflow-wrap: anywhere; word-break: break-word; }
    code, h2, h3 { overflow-wrap: anywhere; word-break: break-word; }
    .badge { display: inline-block; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #e0f2fe; color: #0369a1; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 8px; text-align: left; overflow-wrap: anywhere; word-break: break-word; }
    th { background: #f8fafc; font-size: 11px; text-transform: uppercase; color: #475569; }
    .foot { font-size: 11.5px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px; margin-top: 24px; }
    @media print {
      @page { margin: 14mm; }
      body { margin: 0; padding: 0; max-width: none; font-size: 9.5pt; }
      table { font-size: 9pt; }
      tr, h2, h3, .box, .scope-note { break-inside: avoid; }
      h2, h3 { break-after: avoid; }
      thead { display: table-header-group; }
      .scope-note { background: #f8fafc !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="hdr">
    <div>
      <div style="font-size:12px; text-transform:uppercase; letter-spacing:0.08em; color:#0284c7; font-weight:700;">NexusForge v5 Coaching War-Room Brief · <span class="badge">${esc(datasetMode)}</span></div>
      <div class="vs">${esc(teamA.name)} vs ${esc(teamB.name)}</div>
    </div>
    <div style="text-align:right; font-size:12px; color:#475569;">
      Mode: <strong>${esc(activeMode)}</strong> · Bo${activeBestOf} · Score: <strong>${esc(summary.teamATag)} ${esc(summary.scoreLabel)} ${esc(summary.teamBTag)}</strong><br/>
      Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC
    </div>
  </div>
  ${protectedBanner}
  ${partialCatalogBanner}
  <div class="grid">
    <div class="box">
      <h3 style="margin:0 0 8px; color:#0284c7;">${esc(teamA.name)} (${formatMetric(metricsA.provenance?.winRate, '%')} obs · ${metricsA.adjWinRate === null ? 'N/A' : `${metricsA.adjWinRate}% adj`})</h3>
      <div>Games: ${metricsA.games} (decided n=${metricsA.decidedGames ?? metricsA.provenance?.winRate?.sampleSize ?? 0}) · Blue: ${formatMetric(metricsA.blueWr, '%')}${metricsA.blueGames != null ? ` (n=${metricsA.blueGames})` : ''} · Red: ${formatMetric(metricsA.redWr, '%')}${metricsA.redGames != null ? ` (n=${metricsA.redGames})` : ''}</div>
      <div>Avg GD@15: <strong>${formatMetric(metricsA.provenance?.gd15, '', true)}</strong>${metricsA.provenance?.gd15?.sampleSize ? ` (n=${metricsA.provenance.gd15.sampleSize})` : ''} · First Drake: ${formatMetric(metricsA.provenance?.firstDrake, '%')}${metricsA.provenance?.firstDrake?.sampleSize ? ` (n=${metricsA.provenance.firstDrake.sampleSize})` : ''} · Baron Conv: ${formatMetric(metricsA.provenance?.baronConv, '%')}${metricsA.provenance?.baronConv?.sampleSize ? ` (n=${metricsA.provenance.baronConv.sampleSize}g)` : ''}</div>
      <div>${esc(mcRowLabel)}: <strong>${mcAVal}</strong></div>
    </div>
    <div class="box">
      <h3 style="margin:0 0 8px; color:#e11d48;">${esc(teamB.name)} (${formatMetric(metricsB.provenance?.winRate, '%')} obs · ${metricsB.adjWinRate === null ? 'N/A' : `${metricsB.adjWinRate}% adj`})</h3>
      <div>Games: ${metricsB.games} (decided n=${metricsB.decidedGames ?? metricsB.provenance?.winRate?.sampleSize ?? 0}) · Blue: ${formatMetric(metricsB.blueWr, '%')}${metricsB.blueGames != null ? ` (n=${metricsB.blueGames})` : ''} · Red: ${formatMetric(metricsB.redWr, '%')}${metricsB.redGames != null ? ` (n=${metricsB.redGames})` : ''}</div>
      <div>Avg GD@15: <strong>${formatMetric(metricsB.provenance?.gd15, '', true)}</strong>${metricsB.provenance?.gd15?.sampleSize ? ` (n=${metricsB.provenance.gd15.sampleSize})` : ''} · First Drake: ${formatMetric(metricsB.provenance?.firstDrake, '%')}${metricsB.provenance?.firstDrake?.sampleSize ? ` (n=${metricsB.provenance.firstDrake.sampleSize})` : ''} · Baron Conv: ${formatMetric(metricsB.provenance?.baronConv, '%')}${metricsB.provenance?.baronConv?.sampleSize ? ` (n=${metricsB.provenance.baronConv.sampleSize}g)` : ''}</div>
      <div>${esc(mcRowLabel)}: <strong>${mcBVal}</strong></div>
    </div>
  </div>
  <div id="mcScopeBanner" class="box scope-note"><strong>Format &amp; Simulation Scope:</strong> ${esc(mcScopeBannerText)}</div>
  <h2>Priority Target Bans vs ${esc(teamB.tag)} (Bayesian Adjusted)</h2>
  <table>
    <thead><tr><th>Champion</th><th>Role</th><th>Games</th><th>Obs WR%</th><th>Adj WR% (Conf)</th><th>Bans Ag.</th><th>Priority</th></tr></thead>
    <tbody>${banRows || '<tr><td colspan="7">No pick data available.</td></tr>'}</tbody>
  </table>
  <h2>Completed Practice Draft Log — Active Series (${esc(summary.teamATag)} ${esc(summary.scoreLabel)} ${esc(summary.teamBTag)})</h2>
  <div style="font-size:11.5px; color:#475569; margin-bottom:8px;">Historical team-to-side assignment and cumulative score counted by team ID (sides may swap between games). Separate from the replay scouting dataset below.${summary.isPartial ? ` <strong>Partial score: excludes ${summary.unknownResults} missing/invalid game(s).</strong>` : ''}${histComp.isPartial ? ` <strong style="color:#92400e;">${esc(histComp.summary)}</strong>` : ''}</div>
  <table>
    <thead><tr><th>Game</th><th>Blue Team &amp; Picks</th><th>Red Team &amp; Picks</th><th>Winner (Team · Side)</th><th>Score (${esc(summary.teamATag)}–${esc(summary.teamBTag)})</th></tr></thead>
    <tbody>${gameRows || '<tr><td colspan="5">No completed games locked yet.</td></tr>'}</tbody>
  </table>
  ${decRows ? `<h2>Auditable Decision Timeline (${decisions.length})</h2><div style="font-size:11.5px; color:#475569; margin-bottom:8px;">Next-Game Rule separates guaranteed Fearless lock behavior from later picks/bans still open in the current game.</div><table><thead><tr><th>Step</th><th>Action</th><th>Selection</th><th>Next-Game Rule (Guaranteed vs Conditional)</th><th>Coach Note</th></tr></thead><tbody>${decRows}</tbody></table>` : ''}
  ${simCovSection}
  ${poSection}
  ${poSeriesSection}
  ${notes.length ? `<h2>VOD-Review Tactical Notes (${notes.length})</h2><table><thead><tr><th>Clock</th><th>Tag</th><th>Note</th></tr></thead><tbody>${notes.map((n) => `<tr><td>${esc(n.clock)}</td><td>${esc(n.tag)}</td><td>${esc(n.text)}</td></tr>`).join('')}</tbody></table>` : ''}
  <div class="foot">${esc(mc?.disclaimer || 'Estimated Draft Advantage — Experimental simulation (not a validated match prediction).')} Missing telemetry metrics are reported explicitly as N/A (never defaulted to 0). Analytics coverage: ${getChampionCoverageCounts().curated} curated champions${getChampionCoverageCounts().heuristic ? ` (${getChampionCoverageCounts().heuristic} extra Data Dragon entries use heuristic role tags only, no curated counters/synergies)` : ''}. NexusForge isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games.</div>
</body>
</html>`;
}
