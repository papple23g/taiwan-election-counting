(() => {
  'use strict';

  const nav = document.querySelector('.site-navigation');
  if (!nav) return;
  const list = document.getElementById('year-list');
  const elections = [...list.querySelectorAll('[data-election]')];
  const allYears = list.querySelector('[data-all-years]');
  const rail = document.getElementById('year-rail');
  const drawer = document.getElementById('year-drawer');
  const menu = document.getElementById('year-menu');
  const narrow = window.matchMedia('(max-width: 760px)');
  const latest = elections.find(link => link.hasAttribute('data-default')) || elections[0];
  let onYearChange;
  const page = nav.dataset.page;
  const home = new URL(nav.dataset.home, document.baseURI);
  const http = location.protocol === 'http:' || location.protocol === 'https:';

  function pageUrl(path) {
    const url = new URL(path, home);
    if (http) url.pathname = url.pathname.replace(/index\.html$/, '').replace(/\.html$/, '');
    return url;
  }

  function update(year, county, source) {
    const current = elections.find(link => link.dataset.election === year);
    const coversCounty = link => link?.dataset.counties.split(' ').includes(county);
    const target = current || (coversCounty(latest) ? latest : elections.find(coversCounty)) || latest;
    const district = coversCounty(target) ? county : '';
    const curve = pageUrl('index.html');
    const statistics = pageUrl('statistics.html');
    if (current || district) curve.searchParams.set('year', target.dataset.election);
    if (current) statistics.searchParams.set('year', year);
    if (district && district !== 'national') curve.searchParams.set('county', district);
    if (district) statistics.searchParams.set('county', district);
    if (source && current && (!county || county === 'all' || district)) {
      curve.searchParams.set('source', source);
      statistics.searchParams.set('curveSource', source);
    }
    const curveLink = nav.querySelector('[data-destination="curve"]');
    const statisticsLink = nav.querySelector('[data-destination="statistics"]');
    curveLink.href = page === 'curve' ? location.href : curve.href;
    curveLink.title = '查看' + target.textContent + '開票曲線';
    statisticsLink.href = page === 'statistics' ? location.href : statistics.href;
    document.getElementById('menu-election').textContent = current?.textContent || (page === 'statistics' ? '全部場次' : '選擇場次');

    function statisticsYearUrl(nextYear, keepCounty) {
      const url = new URL(location.href);
      if (nextYear) url.searchParams.set('year', nextYear);
      else url.searchParams.delete('year');
      if (!keepCounty) url.searchParams.delete('county');
      if (nextYear !== year) url.searchParams.delete('curveSource');
      return url;
    }
    if (allYears) {
      allYears.href = statisticsYearUrl(null, county && county !== 'all').href;
      setCurrent(allYears, !current);
    }
    for (const link of elections) {
      const id = link.dataset.election;
      const same = link === current;
      let url;
      if (page === 'statistics') {
        url = statisticsYearUrl(id, coversCounty(link));
      } else {
        url = pageUrl('index.html');
        url.searchParams.set('year', id);
        if (coversCounty(link) && county !== 'national') url.searchParams.set('county', county);
        if (same && curve.searchParams.has('source')) url.searchParams.set('source', source);
      }
      link.href = url.href;
      setCurrent(link, same);
    }
  }

  function setCurrent(link, active) {
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  if (typeof drawer.showModal === 'function') {
    document.documentElement.classList.add('year-drawer-ready');
    menu.addEventListener('click', () => {
      drawer.append(list);
      drawer.showModal();
      menu.setAttribute('aria-expanded', 'true');
      (list.querySelector('[aria-current]') || list.querySelector('a')).focus();
    });
    document.getElementById('close-years').addEventListener('click', () => drawer.close());
    drawer.addEventListener('click', event => {
      if (event.target === drawer && event.clientX > drawer.getBoundingClientRect().right) drawer.close();
    });
    drawer.addEventListener('close', () => {
      rail.append(list);
      menu.setAttribute('aria-expanded', 'false');
      (narrow.matches ? menu : list.querySelector('[aria-current]') || list.querySelector('a')).focus({preventScroll:true});
    });
    narrow.addEventListener('change', () => { if (!narrow.matches && drawer.open) drawer.close(); });
  }
  list.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (drawer.open) drawer.close();
    if (!onYearChange || location.protocol === 'file:') return;
    event.preventDefault();
    if (link.getAttribute('aria-current') === 'page') return;
    window.history.pushState(null, '', link.href);
    onYearChange();
  });
  window.ElectionNavigation = { update, onYearChange(handler) { onYearChange = handler; } };

  const query = new URLSearchParams(location.search);
  update(query.get('year') || (page === 'curve' ? latest.dataset.election : ''),
    query.get('county'), query.get(page === 'curve' ? 'source' : 'curveSource'));
})();
