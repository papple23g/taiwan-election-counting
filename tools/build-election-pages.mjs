#!/usr/bin/env node
// 產生各頁共用的頁首與年份導覽、預填統計排名，並為頁面引用的腳本與樣式加上內容版本。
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
for (const file of ['assets/election-runtime.js', 'assets/election-statistics.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file });
}
const archive = globalThis.ElectionArchive;
const statistics = globalThis.ElectionStatistics;
if (!archive || !statistics) throw new Error('無法載入 ElectionArchive／ElectionStatistics');
const master = await archive.loadData();
if (!master.elections) throw new Error('資料不含 elections');
const records = statistics.buildRecords(master, archive);

// ---- 格式化（與 assets/statistics-page.js 相同規則） ----
const fmt = new Intl.NumberFormat('zh-TW');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const decimal = (value, digits = 2) => finite(value) ? value.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: digits }) : '缺值';
const percent = value => finite(value) ? decimal(value, value !== 0 && Math.abs(value) < .01 ? Math.min(8, Math.ceil(-Math.log10(Math.abs(value))) + 1) : 2) + '%' : '缺值';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---- 2012 年起的選舉清單 ----
const entries = (master.electionYears || Object.keys(master.elections))
  .filter(year => Number.parseInt(year, 10) >= 2012 && master.elections[year])
  .map(year => {
    const election = master.elections[year];
    const mayor = Array.isArray(election.counties) || String(year).endsWith('-mayors') || election.kind === 'mayors';
    const number = Number.parseInt(year, 10);
    return { year, election, mayor, number,
      shortLabel: `${number} ${year === '2026-mayors' ? '縣市長' : mayor ? '市長' : '總統'}` };
  })
  .sort((a, b) => Number(a.mayor) - Number(b.mayor) || a.number - b.number);
if (!entries.length) throw new Error('缺少選舉資料');

function projectBar(homeHref) {
  const repo = 'https://github.com/papple23g/taiwan-election-counting';
  return `<div class="project-bar">
  <a class="site-name" href="${homeHref}">開票研究</a>
  <nav class="project-links" aria-label="專案與問題回報">
    <a href="${repo}" target="_blank" rel="noopener noreferrer" aria-label="GitHub 原始碼（另開分頁）">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1 1.72 2.63 1.22 3.27.93.1-.73.39-1.22.71-1.5-2.5-.28-5.13-1.25-5.13-5.56 0-1.23.44-2.23 1.16-3.02-.12-.29-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.15a10.8 10.8 0 0 1 5.64 0c2.15-1.46 3.1-1.15 3.1-1.15.61 1.55.23 2.69.11 2.98.72.79 1.16 1.79 1.16 3.02 0 4.32-2.64 5.27-5.15 5.55.4.35.76 1.03.76 2.08v3.11c0 .3.2.65.77.54A11.25 11.25 0 0 0 12 .75Z"/></svg>
      GitHub <span class="project-stars" hidden><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.8 5.7 6.3.9-4.5 4.4 1.1 6.2-5.7-3-5.7 3 1.1-6.2-4.5-4.4 6.3-.9Z"/></svg><span></span></span>
    </a>
    <a href="${repo}/issues" target="_blank" rel="noopener noreferrer" aria-label="問題回報（另開分頁）">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 3 1.5 3m6.5-3-1.5 3M9 6h6l2 3v7a5 5 0 0 1-10 0V9Zm-2 4H3m4 5H3m4 4-3 2m13-11h4m-4 5h4m-4 4 3 2M12 10v10"/></svg>
      問題回報
    </a>
  </nav>
</div>`;
}

function siteNavigation(page) {
  const prefix = page === 'missing' ? '/' : '';
  const home = prefix + 'index.html';
  const ordered = [...entries].sort((a, b) => b.number - a.number);
  const latest = ordered.find(item => item.year === master.activeYear) || ordered[0];
  const selected = page === 'curve' ? latest : null;
  const here = destination => page === destination ? ' aria-current="page"' : '';
  const links = ordered.map(item => {
    const districts = item.election.counties?.map(county => county.id).join(' ') || 'national';
    const active = item === selected ? ' aria-current="page"' : '';
    const defaultYear = item === latest ? ' data-default' : '';
    const path = (page === 'statistics' ? prefix + 'statistics.html' : home) + '?year=' + encodeURIComponent(item.year);
    const kind = item.shortLabel.slice(String(item.number).length).trim();
    return `<a href="${path}" data-election="${esc(item.year)}" data-counties="${esc(districts)}"${defaultYear}${active}><span class="year-number">${item.number}</span> <span class="year-kind">${esc(kind)}</span></a>`;
  }).join('\n');
  const allYears = page === 'statistics' ? `<a href="${prefix}statistics.html" data-all-years aria-current="page">全部場次</a>` : '';
  return `<nav class="site-navigation" aria-label="主要導覽" data-page="${page}" data-home="${home}">
  <a data-destination="curve" href="${home}"${here('curve')}>開票曲線</a>
  <a data-destination="statistics" href="${prefix}statistics.html"${here('statistics')}>開票統計</a>
</nav>
<button id="year-menu" class="year-menu" type="button" aria-expanded="false" aria-controls="year-drawer" aria-haspopup="dialog"><span class="menu-lines" aria-hidden="true"></span>選舉年份<strong id="menu-election">${esc(selected?.shortLabel || (page === 'statistics' ? '全部場次' : '選擇場次'))}</strong></button>
<aside id="year-rail" class="year-rail" aria-label="選舉年份側欄">
  <h2>選舉年份</h2>
  <nav id="year-list" class="year-list" aria-label="選舉年份">${allYears}${links}</nav>
</aside>
<dialog id="year-drawer" class="year-drawer" aria-labelledby="drawer-heading"><div class="drawer-heading"><strong id="drawer-heading">選舉年份</strong><button type="button" id="close-years" aria-label="關閉年份選單">關閉</button></div></dialog>
<script src="${prefix}assets/site-navigation.js"></script>`;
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
  if (i < 0 || j < i) throw new Error(`缺少預填標記 ${name}`);
  return html.slice(0, i + start.length) + content + html.slice(j);
}

function prefillStatistics(html) {
  const rankings = statistics.aggregateRankings(records).slice().sort((a, b) => Number(Boolean(a.isReference)) - Number(Boolean(b.isReference)));
  const best = rankings.filter(item => !item.isReference && finite(item.meanError))[0];
  const story = best
    ? `${rankingLabel(best)}的平均差距最小：${decimal(best.meanError)} 個百分點。`
    : '這個範圍沒有可比較的得票率。原因可在下方比較表查看。';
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

const assetVersions = new Map();
function versionAssets(html) {
  return html.replace(/(<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)=")((?:\.\.\/|\/)?)(assets\/[\w./-]+\.(?:js|css))(?:\?v=[\da-f]+)?(")/gi, (_, start, prefix, asset, end) => {
    if (!assetVersions.has(asset)) {
      const digest = createHash('sha256').update(fs.readFileSync(path.join(root, asset))).digest('hex');
      assetVersions.set(asset, digest.slice(0, 12));
    }
    return start + prefix + asset + '?v=' + assetVersions.get(asset) + end;
  });
}

const outputs = [];
const statisticsHtml = replaceBetween(prefillStatistics(fs.readFileSync(path.join(root, 'statistics.html'), 'utf8')), 'navigation', siteNavigation('statistics'));
outputs.push([path.join(outDir, 'statistics.html'), replaceBetween(statisticsHtml, 'project-bar', projectBar('index.html'))]);
const notFoundHtml = replaceBetween(fs.readFileSync(path.join(root, '404.html'), 'utf8'), 'navigation', siteNavigation('missing'));
outputs.push([path.join(outDir, '404.html'), replaceBetween(notFoundHtml, 'project-bar', projectBar('/'))]);

// ---- 一致性：sitemap 只列首頁與統計頁 ----
const indexHtml = replaceBetween(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), 'navigation', siteNavigation('curve'));
outputs.push([path.join(outDir, 'index.html'), replaceBetween(indexHtml, 'project-bar', projectBar('index.html'))]);
const sitemap = fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8');
const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
const expected = [origin + '/', origin + '/statistics'];
if (listed.join('\n') !== expected.join('\n')) problems.push('sitemap.xml 應只列出 ' + expected.join('、'));
if (!problems.length) for (const [file, content] of outputs) emit(file, versionAssets(content));
if (stale.length) problems.push('內容過期或缺漏（請重新執行，不加 --check）：' + stale.join('、'));
if (problems.length) { console.error(problems.map(item => '✗ ' + item).join('\n')); process.exitCode = 1; }
else console.log(checkOnly ? '✓ 頁首、導覽與預填內容皆為最新' : '✓ 已更新全站頁首、導覽與統計預填內容');
