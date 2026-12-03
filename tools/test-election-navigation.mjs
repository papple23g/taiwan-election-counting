import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import '../assets/election-runtime.js';

const root = new URL('../', import.meta.url);
const code = readFileSync(new URL('assets/site-navigation.js', root), 'utf8');
const base = 'https://example.test/';
const read = file => readFileSync(new URL(file, root), 'utf8');
const attribute = (tag, name) => tag.match(new RegExp(' ' + name + '="([^"]*)"'))?.[1];
const master = await globalThis.ElectionArchive.loadData();
const electionYears = (master.electionYears || Object.keys(master.elections))
  .filter(year => Number.parseInt(year, 10) >= 2012 && master.elections[year]);

function navigation(file) {
  const html = read(file);
  const nav = html.match(/<nav class="site-navigation"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(nav, file + ' 缺少主導覽');
  const anchors = [...nav.matchAll(/<a\b[^>]*>/g)].map(match => match[0]);
  const sidebar = html.match(/<nav id="year-list"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(sidebar, file + ' 缺少年份清單');
  const years = [...sidebar.matchAll(/<a\b[^>]*data-election[^>]*>/g)].map(match => match[0]);
  return { nav, anchors, years, sidebar, html };
}

test('曲線、統計和錯誤頁的主導覽只有開票曲線與開票統計', () => {
  for (const file of ['index.html', 'statistics.html', '404.html']) {
    const { nav, anchors, years, sidebar, html } = navigation(file);
    const page = attribute(nav, 'data-page');
    assert.doesNotMatch(html, /id="(?:election-nav|election-select|year-filter)"|class="year-tab"/);
    assert.doesNotMatch(html, /elections\/|選舉資料|data-destination="data"/, file + ' 仍引用已移除的選舉資料頁');
    assert.equal(anchors.length, 2);
    for (const [destination, target] of [['curve', '/index.html'], ['statistics', '/statistics.html']]) {
      const link = anchors.filter(a => attribute(a, 'data-destination') === destination);
      assert.equal(link.length, 1, file + ' ' + destination);
      const url = new URL(attribute(link[0], 'href'), new URL(file, base));
      assert.equal(url.pathname, target);
    }
    assert.deepEqual(years.map(link => attribute(link, 'data-election')).sort(), [...electionYears].sort());
    assert.equal(sidebar.includes('data-all-years'), page === 'statistics');
    for (const link of years) {
      const href = new URL(attribute(link, 'href'), new URL(file, base));
      assert.equal(href.pathname, page === 'statistics' ? '/statistics.html' : '/index.html');
      assert.equal(href.searchParams.get('year'), attribute(link, 'data-election'));
    }
  }
});

test('選舉資料頁已移除，舊網址導回同一場的開票曲線', () => {
  assert.equal(existsSync(new URL('elections/', root)), false);
  assert.doesNotMatch(read('sitemap.xml'), /\/elections\//);
  const rules = read('_redirects').split(/\r?\n/).filter(line => line.startsWith('/elections/')).map(line => line.split(/\s+/));
  const pretty = rules.filter(([from]) => !from.includes('*'));
  assert.equal(pretty.length, electionYears.length * 2);
  for (const year of electionYears) {
    const number = Number.parseInt(year, 10);
    const slug = number + (String(year).endsWith('-mayors') ? '-mayor' : '-president');
    // 站內舊連結寫成 .html，兩種網址都導回同一場。
    for (const path of ['/elections/' + slug, '/elections/' + slug + '.html']) {
      assert.deepEqual(pretty.find(([from]) => from === path), [path, '/?year=' + year, '301']);
    }
  }
  assert.deepEqual(rules[rules.length - 1], ['/elections/*', '/', '301']);
});

test('轉址規則數量在 Cloudflare Pages 上限內', () => {
  const rules = read('_redirects').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const dynamic = rules.filter(line => /[*:]/.test(line.split(/\s+/)[0])).length;
  assert.ok(rules.length - dynamic <= 2000, '靜態轉址 ' + (rules.length - dynamic) + ' 條，超過 2,000 條上限');
  assert.ok(dynamic <= 100, '動態轉址 ' + dynamic + ' 條，超過 100 條上限');
});

test('首頁結構化資料的各場網址指向同一場的開票曲線', () => {
  const json = JSON.parse(read('index.html').match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const items = json['@graph'].find(node => node['@type'] === 'CollectionPage').mainEntity.itemListElement;
  const origin = 'https://taiwan-votetrace.papple23g.com';
  const years = items.filter(item => new URL(item.url).searchParams.has('year'));
  assert.deepEqual(years.map(item => new URL(item.url).searchParams.get('year')).sort(), [...electionYears].sort());
  for (const item of years) assert.equal(item.url, origin + '/?year=' + encodeURIComponent(new URL(item.url).searchParams.get('year')));
  assert.deepEqual(items.filter(item => !years.includes(item)).map(item => item.url), [origin + '/statistics']);
  assert.deepEqual(items.map(item => item.position), items.map((_, index) => index + 1));
});

function destinations(file, href) {
  const { nav, years } = navigation(file);
  function mockLink() {
    const attributes = new Map();
    return {setAttribute: (key, value) => attributes.set(key, value), removeAttribute: key => attributes.delete(key), getAttribute: key => attributes.get(key)};
  }
  const links = years.map(a => ({
    ...mockLink(),
    dataset: { election: attribute(a, 'data-election'), counties: attribute(a, 'data-counties') },
    hasAttribute: key => key === 'data-default' && a.includes(' data-default'), textContent: attribute(a, 'data-election')
  }));
  const targets = {curve: {}, statistics: {}};
  const all = file === 'statistics.html' ? mockLink() : null;
  const list = {querySelector: () => all, querySelectorAll: () => links, addEventListener() {}};
  const element = {
    dataset: { page: attribute(nav, 'data-page'), home: attribute(nav, 'data-home') },
    querySelector: selector => targets[selector.match(/"(.*?)"/)[1]]
  };
  const document = {querySelector: () => element, baseURI: href, getElementById: id => id === 'year-list' ? list : {}};
  const window = {addEventListener() {}, matchMedia: () => ({matches: false})};
  vm.runInNewContext(code, { window, document, location: new URL(href), URL, URLSearchParams });
  return { ...targets, update: window.ElectionNavigation.update, links, all };
}

test('縣市長的同一場、選區和電視台可以從曲線經統計往返', () => {
  const from = destinations('index.html', base);
  from.update('2026-mayors', 'newtaipei', 'mirror');
  const to = new URL(from.statistics.href);
  assert.equal(to.pathname, '/statistics');
  assert.deepEqual(Object.fromEntries(to.searchParams), {year:'2026-mayors',county:'newtaipei',curveSource:'mirror'});
  const back = new URL(destinations('statistics.html', to.href).curve.href);
  assert.equal(back.pathname, '/');
  assert.deepEqual(Object.fromEntries(back.searchParams), {year:'2026-mayors',county:'newtaipei',source:'mirror'});
});

test('統計頁左欄換場保留統計視圖，重設不相容選區與來源', () => {
  const href = base + 'statistics?year=2026-mayors&county=taipei&curveSource=mirror&view=votes%3Ataipei&mark=p75#threshold-heading';
  const {links, all} = destinations('statistics.html', href);
  const same = links.find(a => a.dataset.election === '2026-mayors');
  assert.equal(same.getAttribute('aria-current'), 'page');
  assert.equal(same.href, href);
  const president = new URL(links.find(a => a.dataset.election === '2024').href);
  assert.equal(president.pathname, '/statistics');
  assert.equal(president.searchParams.get('year'), '2024');
  assert.equal(president.searchParams.has('curveSource'), false);
  assert.equal(president.searchParams.has('county'), false);
  assert.equal(president.searchParams.get('mark'), 'p75');
  assert.equal(president.hash, '#threshold-heading');
  assert.equal(new URL(all.href).searchParams.has('year'), false);
});

test('總統場次的全部選區仍可還原電視台，跨屆只選全國時開啟最近的總統選舉', () => {
  const stats = destinations('statistics.html', base + 'statistics');
  stats.update('2012', 'all', 'cts');
  assert.equal(new URL(stats.curve.href).search, '?year=2012&source=cts');
  stats.update('all', 'national', '');
  const mayor = year => Array.isArray(master.elections[year].counties) || String(year).endsWith('-mayors') || master.elections[year].kind === 'mayors';
  const latest = Math.max(...electionYears.filter(year => !mayor(year)).map(year => Number.parseInt(year, 10)));
  assert.equal(new URL(stats.curve.href).search, '?year=' + latest);
});

test('本機檔案模式也能用同一組網址往返', () => {
  const local = destinations('statistics.html', 'file:///C:/sample/statistics.html?year=2012&curveSource=cts');
  assert.equal(local.curve.href, 'file:///C:/sample/index.html?year=2012&source=cts');
});
