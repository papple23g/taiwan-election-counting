#!/usr/bin/env node
// 依收錄年份產生選舉靜態頁，並預填統計排名。
// 資料與統計邏輯直接載入 assets/election-runtime.js（ElectionArchive）及 assets/election-statistics.js（ElectionStatistics），不手抄任何數字。
// 需要 Node 18+，不使用第三方套件。
// 用法：node build-election-pages.mjs [--root 站台根目錄] [--out 輸出目錄] [--origin 網址] [--check]
//   --check：只比對，不寫檔；內容過期或缺漏時以退出碼 1 結束（可放進發佈前檢查）。
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const root = path.resolve(option('--root', path.join(path.dirname(fileURLToPath(import.meta.url)), '..')));
const outDir = path.resolve(option('--out', root));
const origin = option('--origin', 'https://taiwan-votetrace.papple23g.com').replace(/\/+$/, '');
const checkOnly = args.includes('--check');
const problems = [];
const stale = [];

// ---- 載入既有資料與統計邏輯（與網站同一份程式） ----
for (const file of ['assets/election-runtime.js', 'assets/election-statistics.js', 'assets/official-results.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file });
}
const archive = globalThis.ElectionArchive;
const statistics = globalThis.ElectionStatistics;
const officialResults = globalThis.OfficialResults;
if (!archive || !statistics || !officialResults) throw new Error('無法載入 ElectionArchive／ElectionStatistics／OfficialResults');
const master = await archive.loadData();
if (!master.elections) throw new Error('資料不含 elections');
const records = statistics.buildRecords(master, archive);
const recordsByKey = new Map(records.map(record => [record.key, record]));

// ---- 格式化（與 assets/statistics-page.js 相同規則） ----
const fmt = new Intl.NumberFormat('zh-TW');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const decimal = (value, digits = 2) => finite(value) ? value.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: digits }) : '缺值';
const percent = value => finite(value) ? decimal(value, value !== 0 && Math.abs(value) < .01 ? Math.min(8, Math.ceil(-Math.log10(Math.abs(value))) + 1) : 2) + '%' : '缺值';
const signed = value => (value < 0 ? '−' : '+') + fmt.format(Math.abs(value));
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const jsonLd = value => JSON.stringify(value).replace(/</g, '\\u003c');
const isHttp = value => typeof value === 'string' && /^https?:\/\//i.test(value);

// ---- 2012 年起的選舉清單 ----
const entries = (master.electionYears || Object.keys(master.elections))
  .filter(year => Number.parseInt(year, 10) >= 2012 && master.elections[year])
  .map(year => {
    const election = master.elections[year];
    const mayor = Array.isArray(election.counties) || String(year).endsWith('-mayors') || election.kind === 'mayors';
    const number = Number.parseInt(year, 10);
    return { year, election, mayor, number, slug: `${number}-${mayor ? 'mayor' : 'president'}`,
      label: `${number} 年${mayor ? '縣市首長' : '總統'}選舉`, shortLabel: `${number} ${year === '2026-mayors' ? '縣市長' : mayor ? '市長' : '總統'}` };
  })
  .sort((a, b) => Number(a.mayor) - Number(b.mayor) || a.number - b.number);
if (!entries.length || new Set(entries.map(entry => entry.slug)).size !== entries.length) throw new Error('缺少選舉資料或頁面路徑重複');

// ---- 代表截圖支援 WebP 及 AVIF ----
function readableFrame(href) {
  if (typeof href !== 'string' || !/^assets\/frames\/[0-9a-f]{64}\.(?:webp|avif)$/.test(href)) return false;
  try {
    const fd = fs.openSync(path.join(root, href), 'r');
    const head = Buffer.alloc(12);
    const read = fs.readSync(fd, head, 0, 12, 0);
    fs.closeSync(fd);
    if (read !== 12) return false;
    if (href.endsWith('.avif')) return head.toString('latin1', 4, 12) === 'ftypavif';
    return head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP';
  } catch { return false; }
}

// 正式結果：中選會結果檔涵蓋的選舉列出全部候選人與公布得票率；其他選舉使用資料內的完整官方名單。
// finalVotes 只含轉播追蹤候選人，供來源票數對照。
function official(context, year, countyId) {
  const finalVotes = context.ratioPlot?.finalVotes;
  const record = officialResults.lookup(year, countyId);
  let rows, validVotes, trackedTotal = null;
  if (record) {
    const tracked = context.candidates || [];
    for (const candidate of tracked) {
      if (record.candidates.find(item => item.name === candidate.name)?.votes !== finalVotes?.[candidate.id]) problems.push(`${year}／${countyId}：${candidate.name} 的追蹤票數與中選會結果不符`);
    }
    rows = record.candidates.map(item => ({ name: item.name, party: item.party, votes: item.votes,
      percent: officialResults.formatPercent(item.percent), tracked: tracked.some(candidate => candidate.name === item.name) }));
    validVotes = record.validVotes;
    trackedTotal = tracked.reduce((sum, candidate) => sum + (finalVotes?.[candidate.id] || 0), 0);
  } else {
    const candidates = context.ratioPlot?.officialCandidates || context.candidates || [];
    const votes = candidates.map(candidate => finalVotes?.[candidate.id]);
    if (!candidates.length || !votes.every(value => Number.isSafeInteger(value) && value >= 0)) return null;
    const explicit = context.ratioPlot?.validVotes;
    validVotes = Number.isSafeInteger(explicit) && explicit > 0 && explicit >= votes.reduce((sum, value) => sum + value, 0) ? explicit : null;
    trackedTotal = context.comparisonCandidateIds?.length ? archive.comparisonVoteTotal(context) : null;
    rows = candidates.map((candidate, i) => ({ name: candidate.name, party: candidate.party, votes: votes[i],
      percent: validVotes ? percent(votes[i] * 100 / validVotes) : '缺值', tracked: true }));
  }
  const top = Math.max(...rows.map(row => row.votes));
  const leaders = rows.filter(row => row.votes === top);
  return { rows, finalVotes, validVotes, trackedTotal, partial: trackedTotal !== null && trackedTotal !== validVotes,
    winner: leaders.length === 1 ? leaders[0] : null, versionNote: officialResults.versionNote(year,countyId),
    profileHref: record?.profileHref || null,
    sourceHref: record?.sourceHref || (isHttp(context.ratioPlot?.sourceHref) ? context.ratioPlot.sourceHref : null),
    sourceLabel: record ? '中央選舉委員會選舉資料庫：候選人得票與公布得票率' : context.ratioPlot?.sourceLabel || null };
}

function buildRace(e, county) {
  const countyId = e.mayor ? county.id : 'national';
  const context = { ...e.election, ...county, electionDate: county.electionDate || e.election.electionDate,
    ratioUnit: county.ratioUnit || e.election.ratioUnit };
  const candidates = archive.comparisonCandidates(context);
  const stations = (context.stations || []).map(station => {
    const rows = station.observations || [];
    const eligible = rows.filter(archive.isAnalysisEligible);
    const primary = rows.filter(archive.isPrimaryPresentation);
    const complete = primary.map(row => {
      const values = candidates.map(candidate => row.votes?.[candidate.id]);
      const total = values.every(value => Number.isSafeInteger(value) && value >= 0) ? values.reduce((sum, value) => sum + value, 0) : 0;
      return { row, values, total };
    }).filter(item => item.total > 0);
    const best = complete.reduce((top, item) => !top || item.total > top.total ? item : top, null);
    return { station, primary, others: eligible.length - primary.length, complete, best,
      record: recordsByKey.get(JSON.stringify([e.year, countyId, station.id])),
      progress: best ? archive.rowProgress(best.row, context) : null };
  });
  return { countyId, countyName: e.mayor ? county.name : '全國', context, candidates, off: official(context, e.year, countyId), stations,
    defaultStationId: context.defaultStationId };
}

function representative(race) {
  const ordered = [...race.stations].sort((a, b) => (b.station.id === race.defaultStationId) - (a.station.id === race.defaultStationId));
  for (const item of ordered) {
    const attempts = [...item.complete].sort((a, b) => b.total - a.total).map(x => ({ row: x.row, kind: 'complete' }))
      .concat(item.primary.map(row => ({ row, kind: 'primary' })));
    for (const attempt of attempts) if (readableFrame(attempt.row.frameHref)) return { item, ...attempt };
  }
  return null;
}

const coverage = value => typeof value === 'string' && value ? value.slice(0, 16).replace('T', ' ') : '缺少時間';

function videoLink(row, station) {
  try {
    const url = new URL(row.videoHref || station.videoHref);
    if (!/^https?:$/.test(url.protocol)) return null;
    if (Number.isFinite(row.videoOffset)) url.searchParams.set('t', Math.max(0, Math.floor(row.videoOffset)) + 's');
    return url.href;
  } catch { return null; }
}

// ---- 單一選區區塊 ----
function renderRace(e, race) {
  const rep = representative(race);
  if (!rep && race.stations.some(item => item.primary.length)) problems.push(`${e.slug}／${race.countyName}：找不到可讀取的代表截圖`);
  const interactive = stationId => '../index.html?' + new URLSearchParams({ year: e.year, ...(e.mayor ? { county: race.countyId } : {}), ...(stationId ? { source: stationId } : {}) }).toString();
  const off = race.off;
  const candidates = race.candidates;
  let figure = '<p class="note">此選區目前沒有已確認的轉播代表影格。</p>';
  if (rep) {
    const link = videoLink(rep.row, rep.item.station);
    const time = archive.frameTimeLabel(rep.row, true);
    const alt = `${e.label} ${race.countyName} ${rep.item.station.name} 開票畫面截圖，${time}`;
    figure = `<figure class="frame"><img src="../${esc(rep.row.frameHref)}" alt="${esc(alt)}" loading="lazy" decoding="async">`
      + `<figcaption>代表截圖：${esc(rep.item.station.name)}，${esc(time)}（${rep.row === rep.item.best?.row ? '此來源已收錄的最高完整票組畫面' : '此來源已收錄的主要觀測畫面'}）。`
      + (link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">原始影片連結</a>。` : '')
      + '<br>影音截圖及品牌標誌的相關權利歸原權利人，本站用於來源識別及研究說明。</figcaption></figure>';
  }
  const sourceLink = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
  const source = off?.sourceHref
    ? `${sourceLink(off.sourceHref, off.sourceLabel || new URL(off.sourceHref).hostname)}${off.profileHref ? '、' + sourceLink(off.profileHref, '有效票數') : ''}；最終結果以中央選舉委員會公告為準。`
    : '資料未附來源連結；最終結果以中央選舉委員會公告為準。';
  const officialTable = off
    ? `<div class="table-wrap"><table><caption>官方最終得票（${off.validVotes ? '有效票 ' + fmt.format(off.validVotes) + ' 票' + (off.profileHref ? '，共 ' + off.rows.length + ' 位候選人' : '') : '有效票數待核對，得票率缺值'}）</caption>`
      + '<thead><tr><th scope="col">候選人</th><th scope="col">政黨</th><th scope="col" class="n">官方得票</th><th scope="col" class="n">得票率</th></tr></thead><tbody>'
      + off.rows.map(row => `<tr><td>${esc(row.name)}${row.tracked ? '' : '<br><span class="note">轉播未追蹤</span>'}</td><td>${esc(row.party || '—')}</td><td class="n">${fmt.format(row.votes)}</td><td class="n">${row.percent}</td></tr>`).join('')
      + `</tbody></table></div><p class="note">官方資料來源：${source}${off.versionNote ? ' ' + esc(off.versionNote) : ''}</p>`
      + (off.partial ? `<p class="note">下表的開票進度以曲線比較組的最終票數合計 ${fmt.format(off.trackedTotal)} 票為分母。走勢偏差比較當選人在同一組候選人中的占比。</p>` : '')
    : '<p class="note">此選區目前沒有可核對的官方最終得票資料。</p>';
  const stationRows = race.stations.map(item => {
    const cells = candidates.map((candidate, i) => {
      if (!item.best) return '<td class="n">—</td>';
      const value = item.best.values[i];
      const final = off?.finalVotes[candidate.id];
      return `<td class="n">${fmt.format(value)}${Number.isSafeInteger(final) ? `<br><span class="note">（與官方 ${signed(value - final)}）</span>` : ''}</td>`;
    }).join('');
    const name = item.station.tallyOrigin ? `${item.station.name}（${item.station.tallyOrigin}）` : item.station.name;
    const record = item.record;
    return `<tr><th scope="row">${esc(name)}</th><td class="n">${fmt.format(item.primary.length)}${item.others ? `<br><span class="note">另有 ${fmt.format(item.others)} 筆補充／待確認</span>` : ''}</td>`
      + `<td class="n">${fmt.format(item.complete.length)}</td><td>${esc(coverage(record?.coverageStart))}～${esc(coverage(record?.coverageEnd))}</td>${cells}`
      + `<td class="n">${item.best && finite(item.progress) ? percent(item.progress) : '—'}</td>`
      + `<td class="n">${finite(record?.error?.value) ? decimal(record.error.value) + ' 百分點' : esc(record?.error?.exclusion || '缺值')}</td>`
      + `<td><a href="${esc(interactive(item.station.id))}">互動曲線</a></td></tr>`;
  }).join('');
  const stationTable = race.stations.length
    ? `<div class="table-wrap"><table><caption>各來源觀測數與官方得票對照；觀測票數為各來源已收錄的最高完整票組，不是官方真值</caption><thead><tr><th scope="col">來源</th><th scope="col" class="n">主要觀測數</th><th scope="col" class="n">完整票組數</th><th scope="col">已收錄時間範圍</th>`
      + candidates.map(candidate => `<th scope="col" class="n">${esc(candidate.name)}<br>最高完整票組</th>`).join('')
      + `<th scope="col" class="n">${off?.partial ? '占追蹤組最終票數' : '占官方基準'}</th><th scope="col" class="n">走勢偏差</th><th scope="col">查看</th></tr></thead><tbody>${stationRows}</tbody></table></div>`
    : '<p class="note">此選區目前沒有可顯示的來源資料。</p>';
  const id = e.mayor ? race.countyId : 'national';
  return `<section id="${esc(id)}" aria-labelledby="h-${esc(id)}"><h2 id="h-${esc(id)}">${esc(e.mayor ? race.countyName : '全國總統選舉')}</h2>`
    + `<p>${off?.winner ? `官方最終得票最高：${esc(off.winner.name)}。` : ''}<a href="${esc(interactive())}">在互動頁查看${esc(e.mayor ? race.countyName : '全國')}開票曲線</a></p>`
    + `${figure}<h3>官方最終得票</h3>${officialTable}<h3>各來源觀測數與官方得票對照</h3>${stationTable}</section>`;
}

const css = ':root{color-scheme:dark;--bg:#121619;--surface:#1c2429;--text:#edf2f4;--muted:#a8b7be;--border:#3d4b52;--link:#91d5f1;--gold:#edc46a}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.8 "Microsoft JhengHei","PingFang TC",sans-serif}a{color:var(--link);text-underline-offset:4px;overflow-wrap:anywhere}.page{width:min(100%,1100px);margin:auto;padding:26px 24px 48px}h1{font-size:clamp(24px,4vw,34px);line-height:1.4;margin:6px 0 12px}h2{font-size:22px;margin:40px 0 12px;border-top:1px solid var(--border);padding-top:22px}h3{font-size:16px;margin:22px 0 8px}.eyebrow,.lead,.note,figcaption,caption{color:var(--muted)}.lead{font-size:16px;max-width:46em}.nav{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}.nav a{display:inline-flex;align-items:center;min-height:44px;padding:6px 12px;border:1px solid var(--border);border-radius:5px;background:var(--surface);color:var(--text);text-decoration:none;font-size:13px}.nav a[aria-current=page]{color:var(--gold);border-color:var(--gold)}figure{margin:16px 0}figure img{display:block;width:100%;max-width:720px;aspect-ratio:16/9;object-fit:contain;background:#090c0e;border:1px solid var(--border)}figcaption{font-size:12px;margin-top:6px}.table-wrap{overflow-x:auto;border:1px solid var(--border);border-radius:5px}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}caption{text-align:left;padding:8px 10px;font-size:12px}th,td{padding:9px 10px;border-bottom:1px solid #29343b;text-align:left;vertical-align:top}th{color:var(--muted);font-weight:400}td.n,th.n{text-align:right}.note{font-size:12px}footer{margin-top:40px;border-top:1px solid var(--border);padding-top:16px;color:var(--muted);font-size:12px}';

function renderPage(e) {
  const url = `${origin}/elections/${e.slug}`;
  const counties = e.mayor ? e.election.counties || [] : [{ id: 'national', name: '全國', ...e.election }];
  const races = counties.map(county => buildRace(e, county));
  const stationCount = races.reduce((sum, race) => sum + race.stations.length, 0);
  const primaryTotal = races.reduce((sum, race) => sum + race.stations.reduce((n, item) => n + item.primary.length, 0), 0);
  const broadcasts = e.election.broadcasts || [];
  const television = new Set(broadcasts.filter(b => b.mediaType === '電視新聞品牌').map(b => b.brand));
  const otherMedia = [...new Set(broadcasts.filter(b => b.mediaType !== '電視新聞品牌').map(b => b.brand))];
  const sourceList = broadcasts.length ? `<details><summary>原始轉播（${television.size} 個電視新聞品牌、${esc(otherMedia.join('、'))}）</summary><ul>${broadcasts.map(b => `<li><a href="${esc(b.href)}" target="_blank" rel="noopener noreferrer">${esc(b.name)} · ${esc(b.title)}</a></li>`).join('')}</ul></details>` : '';
  const title = `${e.label}電視開票紀錄與官方得票對照｜開票研究`;
  const description = `${e.label}：${races.length} 個選區、${stationCount} 筆來源紀錄，共 ${fmt.format(primaryTotal)} 筆主要觀測；對照官方最終得票，並可回查代表截圖與互動曲線。`;
  const builtAt = typeof master.builtAt === 'string' ? new Date(master.builtAt) : null;
  const modified = builtAt && Number.isFinite(builtAt.getTime()) ? builtAt.toISOString() : null;
  const sections = races.map(race => renderRace(e, race));
  const firstRep = races.map(representative).find(Boolean);
  const graph = [
    { '@type': 'WebPage', '@id': `${url}#webpage`, url, name: title, description, inLanguage: 'zh-Hant',
      isPartOf: { '@type': 'WebSite', name: '開票研究', url: `${origin}/` },
      ...(modified ? { dateModified: modified } : {}),
      ...(firstRep ? { primaryImageOfPage: { '@type': 'ImageObject', contentUrl: `${origin}/${firstRep.row.frameHref}`, caption: `${e.label} ${firstRep.item.station.name} 開票畫面截圖` } } : {}) },
    { '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: '開票研究', item: `${origin}/` },
      { '@type': 'ListItem', position: 2, name: e.label, item: url }] }
  ];
  const nav = entries.map(item => `<a href="${item.slug}.html"${item.slug === e.slug ? ' aria-current="page"' : ''}>${esc(item.shortLabel)}</a>`).join('')
    + '<a href="../statistics.html">開票統計</a><a href="../index.html">互動曲線首頁</a>';
  const updated = modified ? `<p>資料整理日期：${new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(builtAt)}（臺北時間）。</p>` : '';
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<link rel="icon" type="image/svg+xml" href="../assets/favicon.svg">
<meta property="og:type" content="website">
<meta property="og:locale" content="zh_TW">
<meta property="og:site_name" content="開票研究">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${origin}/assets/social-preview.png">
<meta property="og:image:alt" content="開票研究：歷屆選舉開票曲線與統計">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${origin}/assets/social-preview.png">
<meta name="twitter:image:alt" content="開票研究：歷屆選舉開票曲線與統計">
<style>${css}</style>
<script type="application/ld+json">${jsonLd({ '@context': 'https://schema.org', '@graph': graph })}</script>
</head>
<body>
<main class="page">
<p class="eyebrow"><a href="../index.html">開票研究</a></p>
<h1>${esc(e.label)}：電視開票紀錄與官方得票對照</h1>
<p class="lead">${esc(description)}${esc(e.election.observationNote || '畫面票數來自已收錄的播出畫面，部分時間為估算，可能與官方結果不同。')}</p>
${sourceList}<nav class="nav" aria-label="各場選舉資料頁">${nav}</nav>
${sections.join('\n')}
<footer>
${updated}<p>資料來源與研究限制：本站整理公開開票資料與影音畫面，供研究及查核使用，並非即時開票服務或選舉預測；最終選舉結果以中央選舉委員會公告為準。影音截圖及品牌標誌的相關權利歸原權利人，本站用於來源識別及研究說明。</p>
<p><a href="https://github.com/papple23g/taiwan-election-counting/issues" target="_blank" rel="noopener noreferrer">問題回報與資料更正（GitHub Issues）</a></p>
</footer>
</main>
</body>
</html>
`;
}

// ---- statistics.html 預填 ----
function rankingLabel(ranking) {
  const labels = (ranking.entries || []).map(record => record.sourceLabel?.startsWith(record.sourceName) ? record.sourceLabel.slice(record.sourceName.length) : '');
  const origin = labels.length && labels.every(label => label && label === labels[0]) ? labels[0] : '';
  return (ranking.name || ranking.id || '未註明來源') + origin;
}

function replaceBetween(html, name, content) {
  const start = `<!--prerender:${name}-->`;
  const end = `<!--/prerender:${name}-->`;
  const i = html.indexOf(start);
  const j = html.indexOf(end);
  if (i < 0 || j < i) throw new Error(`statistics.html 缺少預填標記 ${name}`);
  return html.slice(0, i + start.length) + content + html.slice(j);
}

function prefillStatistics(html) {
  const rankings = statistics.aggregateRankings(records).slice().sort((a, b) => Number(Boolean(a.isReference)) - Number(Boolean(b.isReference)));
  const best = rankings.filter(item => !item.isReference && finite(item.meanError))[0];
  const story = best
    ? `在目前收錄的畫面中，${rankingLabel(best)} 的當選人得票率與最後結果平均差距為 ${decimal(best.meanError)} 個百分點，是此範圍中最小的。`
    : '目前篩選沒有可比較的得票率差距；缺讀不視為零，原因可在完整比較表查看。';
  const rows = rankings.map(ranking => {
    const years = Array.isArray(ranking.years) ? [...new Set(ranking.years.map(year => Number.parseInt(year, 10)).filter(Number.isFinite))].join('、') : '缺值';
    return `<tr><td>${ranking.isReference ? '參考' : finite(ranking.rank) ? ranking.rank : '未排名'}</td><td>${esc(rankingLabel(ranking))}</td>`
      + `<td class="numeric">${decimal(ranking.meanError)}</td><td class="numeric">${decimal(ranking.medianError)}</td>`
      + `<td class="numeric">${finite(ranking.raceCount) ? fmt.format(ranking.raceCount) : '缺值'}</td><td>${esc(years || '缺值')}</td><td class="numeric">${percent(ranking.coveragePercent)}</td></tr>`;
  }).join('') || '<tr><td colspan="7" class="empty-message">目前篩選沒有可計算偏差的紀錄。</td></tr>';
  return replaceBetween(replaceBetween(html, 'ranking-story', esc(story)), 'rankings-body', rows);
}

// ---- 寫檔／比對 ----
function emit(file, content) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (current === content) return;
  if (checkOnly) { stale.push(path.relative(outDir, file)); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  console.log('寫入', path.relative(outDir, file));
}

const scriptVersions = new Map();
function versionScripts(html) {
  return html.replace(/(<script\b[^>]*\bsrc=")(assets\/[\w./-]+\.js)(?:\?v=[\da-f]+)?(")/gi, (_, start, asset, end) => {
    if (!scriptVersions.has(asset)) {
      const digest = createHash('sha256').update(fs.readFileSync(path.join(root, asset))).digest('hex');
      scriptVersions.set(asset, digest.slice(0, 12));
    }
    return start + asset + '?v=' + scriptVersions.get(asset) + end;
  });
}

const outputs = entries.map(e => [path.join(outDir, 'elections', `${e.slug}.html`), renderPage(e)]);
const statisticsHtml = prefillStatistics(fs.readFileSync(path.join(root, 'statistics.html'), 'utf8'));
outputs.push([path.join(outDir, 'statistics.html'), statisticsHtml]);

// ---- 一致性：首頁靜態連結與 sitemap 必須涵蓋所有頁面 ----
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
outputs.push([path.join(outDir, 'index.html'), indexHtml]);
const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
for (const e of entries) {
  if (!indexHtml.includes(`href="elections/${e.slug}.html"`)) problems.push(`index.html 缺少 elections/${e.slug} 靜態連結`);
  if (!statisticsHtml.includes(`href="elections/${e.slug}.html"`)) problems.push(`statistics.html 缺少 elections/${e.slug} 靜態連結`);
  if (!sitemap.includes(`<loc>${origin}/elections/${e.slug}</loc>`)) problems.push(`sitemap.xml 缺少 ${origin}/elections/${e.slug}`);
}
if (!problems.length) for (const [file, content] of outputs) emit(file, versionScripts(content));
if (stale.length) problems.push('內容過期或缺漏（請重新執行，不加 --check）：' + stale.join('、'));
if (problems.length) { console.error(problems.map(item => '✗ ' + item).join('\n')); process.exitCode = 1; }
else console.log(checkOnly ? '✓ 靜態頁與預填內容皆為最新' : `✓ 完成：${entries.length} 頁＋statistics.html 預填`);
