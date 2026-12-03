(() => {
  'use strict';

  const state = { year: 'all', county: 'all', view: 'progress', progressZoom: false, mark: 'p50', verifiedOnly: false, records: [], filtered: [], selectedBin: null, loaded: false };
  const percentileSpecs = [
    { id: 'p25', label: 'P25', fraction: .25, color: '#edc46a', dash: 'dot' },
    { id: 'p50', label: 'P50（中位數）', fraction: .5, color: '#8de1b8', dash: 'solid' },
    { id: 'p75', label: 'P75', fraction: .75, color: '#ffb79a', dash: 'dash' },
    { id: 'p90', label: 'P90', fraction: .9, color: '#e6c5ff', dash: 'dashdot' }
  ];
  const formatNumber = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 });
  let countyDefinitions = [];
  let plotly;
  let statistics;
  let rendering = false;
  let pending = false;
  let pendingFull = false;
  let pendingResize = false;
  let pendingTimeChange = false;
  let chartResizeObserver;
  let synchronizedSearch;
  const binModels = new Map();
  const hoverBoundGraphs = new WeakSet();
  let hoveredGraph;
  let hoverFrame;

  const byId = id => document.getElementById(id);
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const count = value => formatNumber.format(value);
  const decimal = (value, digits = 2) => finite(value) ? value.toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: digits }) : '缺值';
  const percent = value => finite(value) ? decimal(value, value !== 0 && Math.abs(value) < .01 ? Math.min(8, Math.ceil(-Math.log10(Math.abs(value))) + 1) : 2) + '%' : '缺值';
  const sourceName = record => record.sourceLabel || record.sourceName || record.sourceId || '未註明來源';
  const yearName = record => record.yearLabel || String(record.year);
  const hasThreshold = record => Boolean(record.threshold);
  const thresholdRecords = records => records.filter(hasThreshold);
  const hasRankingError = record => record.status !== 'excluded' && finite(record.error?.value);
  const median = values => values.length ? statistics.median(values) : null;
  const raceCount = records => new Set(records.map(record => String(record.year) + '|' + record.countyId)).size;
  const filterKey = snapshot => snapshot.year + '|' + snapshot.county;

  function syncUrlState(pushEntry = false) {
    const url = new URL(window.location.href);
    for (const [key, value, defaultValue] of [
      ['year', state.year, 'all'], ['county', state.county, 'all'],
      ['view', state.view, 'progress'], ['zoom', state.progressZoom && state.view === 'progress' ? 'early' : '', ''], ['mark', state.mark, 'p50'], ['verified', state.verifiedOnly ? '1' : '', '']
    ]) {
      if (value === defaultValue) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    const previous = new URLSearchParams(window.location.search);
    if (previous.get('year') !== url.searchParams.get('year') || previous.get('county') !== url.searchParams.get('county')) url.searchParams.delete('curveSource');
    if (url.href !== window.location.href) {
      try {
        if (pushEntry) window.history.pushState(null, '', url.href);
        else window.history.replaceState(window.history.state, '', url.href);
      }
      catch (error) { if (window.location.protocol !== 'file:') throw error; }
    }
    window.ElectionNavigation.update(state.year, state.county, url.searchParams.get('curveSource'));
    synchronizedSearch = window.location.search;
    byId('statistics-election-name').textContent = byId('menu-election').textContent;
  }

  function restoreUrlState() {
    const query = new URL(window.location.href).searchParams;
    const valueOrDefault = (id, key) => {
      const value = query.get(key);
      return [...byId(id).options].some(option => option.value === value) ? value : 'all';
    };
    const requestedYear = query.get('year');
    state.year = state.records.some(record => String(record.year) === requestedYear) ? requestedYear : 'all';
    state.county = valueOrDefault('county-filter', 'county');
    syncCountyOptions();
    const view = query.get('view');
    state.view = view?.startsWith('votes:') && countyDefinitions.some(([id]) => 'votes:' + id === view) ? view : 'progress';
    state.progressZoom = query.get('zoom') === 'early';
    state.mark = percentileSpecs.some(spec => spec.id === query.get('mark')) ? query.get('mark') : 'p50';

    state.verifiedOnly = query.get('verified') === '1';
    byId('county-filter').value = state.county;
    byId('verified-time-only').checked = state.verifiedOnly;
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  }

  function interactiveHref(value) {
    // 乾淨網址模式直接指向 /?…，避免多一次 index.html 轉址；舊 file: 模式維持 index.html?…。
    return typeof value === 'string' && window.location.protocol !== 'file:' ? value.replace(/^index\.html\?/, './?') : value;
  }

  function safeHref(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const parsed = new URL(value, window.location.href);
      return ['http:', 'https:', 'file:'].includes(parsed.protocol) ? value : null;
    } catch (_) {
      return null;
    }
  }

  function appendLink(parent, label, href) {
    const safe = safeHref(interactiveHref(href));
    if (!safe) return;
    const link = element('a', label);
    link.href = safe;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    parent.append(link);
  }

  function videoAtOffset(href, offset) {
    if (typeof href !== 'string' || !finite(offset)) return href;
    const hashIndex = href.indexOf('#');
    const hash = hashIndex < 0 ? '' : href.slice(hashIndex);
    const withoutHash = hashIndex < 0 ? href : href.slice(0, hashIndex);
    const queryIndex = withoutHash.indexOf('?');
    const path = queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex);
    const query = new URLSearchParams(queryIndex < 0 ? '' : withoutHash.slice(queryIndex + 1));
    query.set('t', String(Math.max(0, Math.floor(offset))) + 's');
    return path + '?' + query.toString() + hash;
  }

  function coverageLabel(value) {
    if (typeof value !== 'string' || !value) return '缺少時間';
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? value.slice(0, 16).replace('T', ' ') : value;
  }

  function clockLabel(value) {
    if (!finite(value)) return '缺少時間';
    const minute = Math.round(value);
    const day = Math.floor(minute / 1440);
    const inDay = ((minute % 1440) + 1440) % 1440;
    const clock = String(Math.floor(inDay / 60)).padStart(2, '0') + ':' + String(inDay % 60).padStart(2, '0');
    const prefix = day === 0 ? '' : day === 1 ? '翌日 ' : day === -1 ? '前日 ' : day > 1 ? day + ' 日後 ' : Math.abs(day) + ' 日前 ';
    return prefix + clock;
  }

  function qualityLabel(value) {
    return ({ verified: '已核對', estimated: '估計', unverified: '未核對', missing: '缺少時間' })[value] || '未註明品質';
  }

  function statusLabel(record) {
    return ({ confirmed: '可判定', inconclusive: '無法判定', 'no-complete': '無完整可讀畫面', excluded: '已排除' })[record.status] || (record.threshold ? '可判定' : '無法判定');
  }

  function recordRow(record) {
    const row = element('tr');
    row.append(element('td', yearName(record)), element('td', record.countyName), element('td', sourceName(record)));
    const status = element('td', statusLabel(record));
    if (record.reason) status.append(element('span', record.reason, 'reason'));
    status.append(element('span', '完整票組 ' + (finite(record.completeCount) ? count(record.completeCount) : '缺值') + ' 筆／可讀 ' + (finite(record.readableCount) ? count(record.readableCount) : '缺值') + ' 筆', 'reason'));
    status.append(element('span', '已收錄時間範圍：' + coverageLabel(record.coverageStart) + '～' + coverageLabel(record.coverageEnd), 'reason'));
    row.append(status, element('td', record.winnerName || '缺值'));
    const threshold = record.threshold;
    row.append(element('td', finite(threshold?.totalVotes) ? count(threshold.totalVotes) : '缺值', 'numeric'));
    row.append(element('td', percent(threshold?.progress), 'numeric'));
    row.append(element('td', threshold && finite(threshold.clockMinutes) ? clockLabel(threshold.clockMinutes) + ' · ' + qualityLabel(threshold.timeQuality) : '缺少時間'));
    row.append(element('td', threshold ? (threshold.leftCensored ? '第一張完整畫面就已領先' : '較晚的畫面才見持續領先') : '—'));
    const evidenceCell = element('td');
    const evidence = element('div', undefined, 'evidence');
    appendLink(evidence, '各場曲線', record.curveHref);
    if (threshold) {
      appendLink(evidence, '首個穩定影格', threshold.frameHref);
      appendLink(evidence, '前一完整影格', threshold.previousFrameHref);
      appendLink(evidence, '最後完整影格', threshold.finalFrameHref);
      appendLink(evidence, '影片', videoAtOffset(threshold.videoHref, threshold.videoOffset));
    }
    (record.excludedFrames || []).forEach((frame, index) => appendLink(evidence, '影格 ' + (index + 1), frame));
    if (!evidence.childNodes.length) evidence.textContent = '缺少連結';
    evidenceCell.append(evidence);
    row.append(evidenceCell);
    return row;
  }

  function renderRecordRows(target, records) {
    const body = byId(target);
    const fragment = document.createDocumentFragment();
    for (const record of records) fragment.append(recordRow(record));
    if (!records.length) {
      const cell = element('td', '目前篩選沒有紀錄。', 'empty-message');
      cell.colSpan = 10;
      const row = element('tr');
      row.append(cell);
      fragment.append(row);
    }
    body.replaceChildren(fragment);
  }

  function clearBin() {
    state.selectedBin = null;
    const dialog = byId('bin-details-section');
    if (dialog.open) dialog.close();
    byId('bin-records-body').replaceChildren();
  }

  function openBin(model, bin, opener) {
    if (!bin.records.length) return;
    if (model.filterKey !== filterKey(state) || (model.kind === 'time' && model.verifiedOnly !== state.verifiedOnly)) return;
    if (model.kind !== 'time' && model.viewKey !== state.view) return;
    if (model.kind === 'progress' && model.zoom !== state.progressZoom) return;
    state.selectedBin = { chartId: model.id, lower: bin.lower, upper: bin.upper, count: bin.records.length };
    byId('bin-description').textContent = model.title + ' · ' + rangeLabel(model.kind, bin.lower, bin.upper) + ' · ' + count(bin.records.length) + ' 筆';
    renderRecordRows('bin-records-body', bin.records);
    const dialog = byId('bin-details-section');
    if (!dialog.open) {
      opener.focus({ preventScroll: true });
      dialog.showModal();
    }
    byId('bin-table-wrap').scrollTo(0, 0);
  }

  function updateSummary(records) {
    const thresholds = thresholdRecords(records);
    const left = thresholds.filter(record => record.threshold.leftCensored).length;
    const excluded = records.filter(record => record.status === 'excluded').length;
    const inconclusive = records.length - thresholds.length - excluded;
    const exceptions = [excluded ? count(excluded) + ' 筆完整票組不足而排除' : '', inconclusive ? count(inconclusive) + ' 筆無法判定' : ''].filter(Boolean);
    byId('limits-story').textContent = thresholds.length
      ? '可判定的 ' + count(thresholds.length) + ' 筆紀錄中，有 ' + count(left) + ' 筆第一張完整畫面就由當選人領先，之後的已收錄完整畫面也都領先；實際開始時間可能更早。' + (exceptions.length ? '另有 ' + exceptions.join('，') + '；可在原始紀錄查看原因。' : '')
      : '目前篩選沒有可判定的持續領先畫面；' + (records.length ? '原始紀錄保留排除與無法判定的原因及影格。' : '這個年份與選區組合沒有收錄紀錄。');
    byId('all-records-summary').textContent = '所有來源紀錄（' + count(records.length) + ' 筆）';
    renderRecordRows('all-records-body', records);
  }

  function rankingLabel(ranking) {
    const labels = (ranking.entries || []).map(record => record.sourceLabel?.startsWith(record.sourceName) ? record.sourceLabel.slice(record.sourceName.length) : '');
    const origin = labels.length && labels.every(label => label && label === labels[0]) ? labels[0] : '';
    return (ranking.name || ranking.id || '未註明來源') + origin;
  }

  function placeHoverLabel() {
    if (!hoveredGraph || hoverFrame) return;
    hoverFrame = window.requestAnimationFrame(() => {
      hoverFrame = null;
      const label = hoveredGraph?.querySelector('.hoverlayer .hovertext');
      if (!label) return;
      // Plotly centers the label on the hovered point, which can be just below the sticky range controls.
      label.style.translate = '';
      const scopeBottom = byId('statistics-scope').getBoundingClientRect().bottom;
      const offset = Math.ceil(scopeBottom + 6 - label.getBoundingClientRect().top);
      if (offset > 0) label.style.translate = '0 ' + offset + 'px';
    });
  }

  function setupPlotHover(graph) {
    if (typeof graph.on !== 'function' || hoverBoundGraphs.has(graph)) return;
    hoverBoundGraphs.add(graph);
    graph.on('plotly_hover', () => { hoveredGraph = graph; placeHoverLabel(); });
    graph.on('plotly_unhover', () => { if (hoveredGraph === graph) hoveredGraph = null; });
  }

  function rankingDetail(entries) {
    const wrapper = element('div');
    wrapper.append(element('p', '各場偏差分數與進度覆蓋情況；缺值保留為缺值，排除的來源不納入平均。'));
    const table = element('table');
    const head = element('thead');
    const headers = element('tr');
    ['選舉', '選區', '來源', '偏差（百分點）', '有效點數 n', '實際進度範圍', '10–90% 覆蓋率', '查看'].forEach(label => headers.append(element('th', label)));
    head.append(headers);
    const body = element('tbody');
    for (const record of entries) {
      const row = element('tr');
      const error = record.error;
      const source = element('td', sourceName(record));
      const exclusion = record.status === 'excluded' ? record.reason : error?.exclusion;
      if (exclusion) source.append(element('span', exclusion, 'reason'));
      row.append(element('td', yearName(record)), element('td', record.countyName), source);
      row.append(element('td', exclusion ? '未納入' : decimal(error?.value), 'numeric'), element('td', finite(error?.pointCount) ? count(error.pointCount) : '缺值', 'numeric'));
      row.append(element('td', finite(error?.minProgress) && finite(error?.maxProgress) ? percent(error.minProgress) + '–' + percent(error.maxProgress) : '缺值'));
      row.append(element('td', percent(error?.coveragePercent), 'numeric'));
      const evidence = element('td');
      appendLink(evidence, '各場曲線', record.curveHref);
      row.append(evidence);
      body.append(row);
    }
    table.append(head, body);
    wrapper.append(table);
    return wrapper;
  }

  function renderRankings(records) {
    const rankings = statistics.aggregateRankings(records).slice().sort((left, right) => Number(Boolean(left.isReference)) - Number(Boolean(right.isReference)));
    const fragment = document.createDocumentFragment();
    rankings.forEach((ranking, index) => {
      const row = element('tr');
      row.append(element('td', ranking.isReference ? '參考' : finite(ranking.rank) ? ranking.rank : '未排名'));
      const source = element('td');
      const toggle = element('button', rankingLabel(ranking), 'source-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      const detailId = 'ranking-detail-' + index;
      toggle.setAttribute('aria-controls', detailId);
      source.append(toggle);
      row.append(source, element('td', decimal(ranking.meanError), 'numeric'), element('td', decimal(ranking.medianError), 'numeric'));
      row.append(element('td', finite(ranking.raceCount) ? count(ranking.raceCount) : '缺值', 'numeric'));
      const rankingYears = Array.isArray(ranking.years) ? [...new Set(ranking.years.map(year => Number.parseInt(year, 10)).filter(Number.isFinite))].join('、') : '缺值';
      row.append(element('td', rankingYears || '缺值'));
      row.append(element('td', percent(ranking.coveragePercent), 'numeric'));
      const detail = element('tr', undefined, 'ranking-detail');
      detail.id = detailId;
      detail.hidden = true;
      const detailCell = element('td');
      detailCell.colSpan = 7;
      detailCell.append(rankingDetail(ranking.entries || []));
      detail.append(detailCell);
      toggle.addEventListener('click', () => {
        detail.hidden = !detail.hidden;
        toggle.setAttribute('aria-expanded', String(!detail.hidden));
      });
      fragment.append(row, detail);
    });
    if (!rankings.length) {
      const row = element('tr');
      const cell = element('td', '目前篩選沒有可計算偏差的紀錄。', 'empty-message');
      cell.colSpan = 7;
      row.append(cell);
      fragment.append(row);
    }
    byId('rankings-body').replaceChildren(fragment);
    const included = records.filter(hasRankingError).length;
    const excluded = records.length - included;
    byId('rankings-note').textContent = '目前可計算偏差的來源紀錄：' + count(included) + ' 筆。' + (excluded ? '另有 ' + count(excluded) + ' 筆未納入偏差比較。' : '');
    return rankings;
  }

  async function renderRankingChart(rankings) {
    const ranked = rankings.filter(ranking => !ranking.isReference && finite(ranking.meanError));
    const best = ranked[0];
    byId('ranking-story').textContent = best
      ? rankingLabel(best) + '的平均差距最小：' + decimal(best.meanError) + ' 個百分點。'
      : '這個範圍沒有可比較的得票率。原因可在下方比較表查看。';
    const graph = byId('ranking-chart');
    const height = Math.max(300, ranked.length * 34 + 86);
    graph.style.height = height + 'px';
    graph.setAttribute('role', 'group');
    graph.setAttribute('aria-label', '電視臺平均偏差，越小越接近最後結果；' + ranked.length + ' 個來源。' + (best ? rankingLabel(best) + ' ' + decimal(best.meanError) + ' 百分點。完整數據可展開下方總表。' : '目前沒有可比較分數。'));
    await plotly.react(graph, ranked.length ? [{type:'bar',orientation:'h',x:ranked.map(item=>item.meanError),y:ranked.map(rankingLabel),
      marker:{color:ranked.map((_,index)=>index===0?'#8de1b8':'#82c9ff')},text:ranked.map(item=>decimal(item.meanError)),textposition:'outside',cliponaxis:false,
      customdata:ranked.map(item=>[item.raceCount,percent(item.coveragePercent)]),hovertemplate:'%{y}<br>平均偏差 %{x:.2f} 百分點<br>有效場數 %{customdata[0]}<br>進度覆蓋率 %{customdata[1]}<extra></extra>'}] : [],
      {autosize:true,height,paper_bgcolor:'#121619',plot_bgcolor:'#121619',font:{color:'#a8b7be',family:'Microsoft JhengHei, PingFang TC, sans-serif',size:12},
        margin:{l:132,r:48,t:12,b:62},xaxis:{title:{text:'距最終得票率的平均偏差（百分點）',font:{size:12}},range:[0,Math.max(.1,...ranked.map(item=>item.meanError))*1.2],gridcolor:'#29343b',zeroline:false,automargin:true},
        yaxis:{autorange:'reversed',automargin:true,tickfont:{size:12}},bargap:.32,showlegend:false,dragmode:false,
        annotations:ranked.length?[]:[{xref:'paper',yref:'paper',x:.5,y:.5,text:'此篩選沒有可比較分數',showarrow:false}]},
      {responsive:true,displaylogo:false,displayModeBar:false});
    setupPlotHover(graph);
  }

  function viewDefinition() {
    const countyId = state.view.startsWith('votes:') ? state.view.slice(6) : null;
    const countyName = countyDefinitions.find(item=>item[0]===countyId)?.[1];
    return {id:'threshold-hist',kind:countyId?'votes':'progress',countyId,viewKey:state.view,title:countyId?countyName+' · 票數分布':'開票比例分布'};
  }

  function syncUnits(records) {
    const available = new Set(records.map(record => record.countyId));
    const county = byId('vote-county');
    for (const option of county.options) {
      option.disabled = !available.has(option.value);
      option.hidden = option.disabled;
    }
    const previous = state.view.startsWith('votes:') ? state.view.slice(6) : county.value;
    const preferred = [state.county, previous, ...countyDefinitions.map(([id]) => id)].find(id => available.has(id));
    const votes = state.view !== 'progress' && Boolean(preferred);
    state.view = votes ? 'votes:' + preferred : 'progress';
    county.value = preferred || '';
    byId('unit-progress').setAttribute('aria-pressed', String(!votes));
    byId('unit-progress').disabled = false;
    byId('unit-votes').setAttribute('aria-pressed', String(votes));
    byId('unit-votes').disabled = !preferred;
    const canChooseVoteCounty = votes && state.county === 'all' && available.size > 1;
    byId('vote-county-field').hidden = !canChooseVoteCounty;
    byId('vote-county-note').hidden = !canChooseVoteCounty;
    syncUrlState();
  }

  function selectView(value) {
    if(state.view===value) return;
    state.view=value;
    syncUrlState();
    clearBin();
    requestRender();
  }

  function selectProgressZoom(zoom) {
    if (state.progressZoom === zoom) return;
    state.progressZoom = zoom;
    syncUrlState();
    clearBin();
    requestRender();
  }

  function populateUnits() {
    const county = byId('vote-county');
    for (const [id, name] of countyDefinitions) county.append(new Option(name, id));
    byId('unit-progress').addEventListener('click', () => selectView('progress'));
    byId('unit-votes').addEventListener('click', () => selectView('votes:' + county.value));
    county.addEventListener('change', () => selectView('votes:' + county.value));
    byId('threshold-marks').addEventListener('change', event => {
      state.mark = event.target.value;
      syncUrlState();
      requestRender(false, true);
    });
  }

  function setupBinPickers() {
    for (const id of ['time', 'threshold']) {
      const button = byId('open-' + id + '-bin');
      button.addEventListener('click', () => {
        const model = binModels.get(id + '-hist');
        const selected = byId(id + '-bin').value;
        const bin = selected !== '' && model?.bins[Number(selected)];
        if (bin) openBin(model, bin, button);
      });
    }
    const dialog = byId('bin-details-section');
    dialog.addEventListener('close', () => { if (!dialog.open) clearBin(); });
  }

  function niceStep(value) {
    if (!(value > 0)) return 1;
    const power = 10 ** Math.floor(Math.log10(value));
    const fraction = value / power;
    const multiplier = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
    return multiplier * power;
  }

  function rangeLabel(kind, lower, upper) {
    if (kind === 'time') return clockLabel(lower) + ' 至 ' + clockLabel(upper) + ' 前';
    if (kind === 'votes') return (upper - lower === 1 ? count(lower) : count(lower) + '–' + count(upper - 1)) + ' 票';
    return decimal(lower) + '% 至 ' + decimal(upper) + '% 前';
  }

  function distributionBins(kind, values, zoom) {
    if (kind === 'votes') return window.ElectionVoteHistogram.voteBins(values);
    const width = zoom ? .25 : kind === 'progress' ? 5 : 10;
    const low = kind === 'progress' ? Math.min(0, ...values) : values.length ? Math.min(...values) : 960;
    const high = kind === 'progress' ? Math.max(100, ...values) : values.length ? Math.max(...values) : 1320;
    const start = zoom ? 0 : Math.floor(low / width) * width;
    const end = zoom ? 5 : (Math.floor(high / width) + 1) * width;
    return {logarithmic: false, edges: Array.from({length: Math.round((end - start) / width) + 1}, (_, i) => start + i * width)};
  }

  function makeModel(definition, snapshot) {
    const records = snapshot.records.filter(record => record.threshold && (!definition.countyId || record.countyId === definition.countyId));
    const usable = records.map(record => ({ record, value: definition.kind === 'progress' ? record.threshold.progress : definition.kind === 'votes' ? record.threshold.totalVotes : record.threshold.clockMinutes }))
      .filter(item => finite(item.value) && (definition.kind !== 'votes' || (Number.isSafeInteger(item.value) && item.value >= 0)) && (definition.kind !== 'time' || item.record.threshold.timeQuality !== 'missing') && (definition.kind !== 'time' || !snapshot.verifiedOnly || item.record.threshold.timeQuality === 'verified'));
    const values = usable.map(item => item.value);
    const zoom = definition.kind === 'progress' && snapshot.progressZoom;
    const {edges, logarithmic} = distributionBins(definition.kind, values, zoom);
    const start = edges[0], end = edges.at(-1);
    const width = logarithmic ? null : edges[1] - start;
    const scale = definition.kind === 'votes' && !logarithmic && end >= 10000 && width >= 100 ? 10000 : 1;
    const bins = edges.slice(1).map((upper, i) => ({lower: edges[i], upper, records: [], left: 0, changed: 0}));
    for (const item of usable) {
      item.binIndex = bins.findIndex(bin => item.value >= bin.lower && item.value < bin.upper);
      if (item.binIndex < 0) continue;
      const bin = bins[item.binIndex];
      bin.records.push(item.record);
      bin[item.record.threshold.leftCensored ? 'left' : 'changed'] += 1;
    }
    const medianValue = median(values);
    const percentiles = percentileSpecs.map(spec => ({
      ...spec, value: spec.id === 'p50' ? medianValue : statistics.nearestRank(values, spec.fraction)
    }));
    return { ...definition, bins, values, width, start, end, scale, logarithmic, zoom, median: medianValue, percentiles,
      shownCount: bins.reduce((total, bin) => total + bin.records.length, 0),
      filterKey: filterKey(snapshot), verifiedOnly: snapshot.verifiedOnly, usable };
  }

  function plotX(model, value) {
    return model.logarithmic ? Math.log10(value) : value / model.scale;
  }

  function graphTraces(model, plotWidth) {
    const traces = [
      { key: 'left', name: '首張完整畫面就領先', color: '#82c9ff' },
      { key: 'changed', name: '後來才持續領先', color: '#d09bfa' }
    ].map(group => ({
      type: 'bar', name: group.name,
      x: model.bins.map(bin => (plotX(model, bin.lower) + plotX(model, bin.upper)) / 2),
      y: model.bins.map(bin => bin[group.key]),
      width: model.bins.map(bin => (plotX(model, bin.upper) - plotX(model, bin.lower)) * .92),
      marker: { color: group.color, line: { width: 0 } },
      customdata: model.bins.map(bin => [rangeLabel(model.kind, bin.lower, bin.upper), bin.records.length]),
      hovertemplate: '%{customdata[0]}<br>' + group.name + '：%{y} 筆<br>區間總計：%{customdata[1]} 筆<extra></extra>'
    }));
    if(model.kind === 'votes' && model.usable.length) {
      const totals = new Map();
      for(const item of model.usable) totals.set(item.value,(totals.get(item.value)||0)+1);
      const x = model.usable.map(item => plotX(model, item.value));
      const span = plotX(model, model.end) - plotX(model, model.start);
      const positions = x.map(value => (value - plotX(model, model.start)) / span * Math.max(1, plotWidth));
      const levels = window.ElectionVoteHistogram.rugLanes(positions, 8);
      model.rugLevels = Math.max(...levels);
      traces.push({type:'scatter',mode:'markers',name:'原始觀測',yaxis:'y2',meta:{kind:'observations'},
        x, y:levels,
        marker:{symbol:'line-ns',size:9,color:model.usable.map(item=>item.record.threshold.leftCensored?'#82c9ff':'#d09bfa'),line:{width:1.5,color:model.usable.map(item=>item.record.threshold.leftCensored?'#82c9ff':'#d09bfa')}},
        customdata:model.usable.map(item=>[yearName(item.record),item.record.countyName,sourceName(item.record),item.value,item.binIndex,totals.get(item.value)]),
        hovertemplate:'%{customdata[0]}／%{customdata[1]}<br>%{customdata[2]}<br>已收錄候選人票數合計 %{customdata[3]:,d} 票<br>同票數 %{customdata[5]} 筆<extra></extra>'});
    }
    return traces;
  }

  function percentileAnnotations(model, graphWidth) {
    const marks = model.percentiles.filter(mark => (model.kind === 'time' || mark.id === state.mark) && finite(mark.value)
      && (!model.zoom || (mark.value >= model.start && mark.value < model.end)));
    if (model.kind !== 'time') {
      return {marks: model.values.length > 1 && new Set(model.values).size > 1 ? marks : [], annotations: [], marginTop: 16};
    }
    const plotWidth = Math.max(1, graphWidth - 68);
    const context = document.createElement('canvas').getContext('2d');
    if (context) context.font = '12px "Microsoft JhengHei", "PingFang TC", sans-serif';
    const lanes = [];
    const annotations = marks.map(mark => {
      const text = mark.id.toUpperCase() + ' ' + percentileValueLabel(model, mark.value);
      const textWidth = context ? context.measureText(text).width : text.length * 12;
      const labelWidth = Math.min(plotWidth, textWidth + 12);
      const position = (mark.value - model.start) / (model.end - model.start) * plotWidth;
      const center = Math.max(labelWidth / 2, Math.min(plotWidth - labelWidth / 2, position));
      const interval = { left: center - labelWidth / 2, right: center + labelWidth / 2 };
      let lane = lanes.findIndex(row => row.every(item => interval.right + 4 <= item.left || interval.left >= item.right + 4));
      if (lane < 0) { lane = lanes.length; lanes.push([]); }
      lanes[lane].push(interval);
      return { xref: 'x', x: mark.value / model.scale, yref: 'paper', y: 1, text, showarrow: true,
        arrowhead: 0, arrowwidth: 1, arrowcolor: mark.color, ax: center - position, ay: -(14 + lane * 23),
        xanchor: 'center', yanchor: 'middle', bgcolor: '#121619', borderpad: 2, captureevents: false,
        font: { color: mark.color, size: 12, family: 'Microsoft JhengHei, PingFang TC, sans-serif' } };
    });
    return { marks, annotations, marginTop: Math.max(44, 22 + lanes.length * 23) };
  }

  function graphLayout(model, graphWidth, margins) {
    const range = [plotX(model, model.start), plotX(model, model.end)];
    const axisTitle = model.kind === 'time' ? '選舉日時間（每 10 分鐘）' : model.kind === 'progress' ? '開票比例（每 ' + (model.zoom ? '0.25' : '5') + ' 個百分點）' : '已收錄候選人票數（' + (model.logarithmic ? '對數刻度' : model.scale === 10000 ? '萬票' : '票') + '）';
    const xaxis = { title: { text: axisTitle, font: { size: 11 }, standoff: 12 }, range, gridcolor: '#29343b', zeroline: false, linecolor: '#3d4b52', tickfont: { size: 11 }, nticks: 5, automargin: true };
    if (model.kind === 'time') {
      const tickStep = niceStep((model.end - model.start) / 4 / 10) * 10;
      xaxis.tickvals = [];
      for (let value = Math.ceil(model.start / tickStep) * tickStep; value <= model.end; value += tickStep) xaxis.tickvals.push(value);
      xaxis.ticktext = xaxis.tickvals.map(clockLabel);
    } else if (model.logarithmic) {
      const edges = model.bins.map(bin => bin.lower).concat(model.end);
      const ticks = range[1] - range[0] < 2 ? edges : edges.filter(value => Number.isInteger(Math.log10(value)));
      xaxis.tickmode = 'array';
      xaxis.tickvals = ticks.map(value => plotX(model, value));
      xaxis.ticktext = ticks.map(value => value >= 10000 ? count(value / 10000) + '萬' : count(value));
    } else {
      const digits = model.kind === 'votes' ? Math.min(2, Math.max(0, -Math.floor(Math.log10(model.width / model.scale)))) : 0;
      xaxis.tickformat = ',.' + digits + 'f';
      if (model.kind === 'progress') xaxis.ticksuffix = '%';
    }
    const highestCount = Math.max(1, ...model.bins.map(bin => bin.records.length));
    const labels = percentileAnnotations(model, graphWidth);
    const layout = {
      autosize: true, paper_bgcolor: '#121619', plot_bgcolor: '#121619', font: { color: '#a8b7be', family: 'Microsoft JhengHei, PingFang TC, sans-serif', size: 11 },
      margin: { ...margins, t: labels.marginTop, b: 68 }, xaxis,
      yaxis: { title: { text: '紀錄數（來源×場次）', font: { size: 11 }, standoff: 8 }, range: [0, highestCount * 1.2], gridcolor: '#29343b', zeroline: false, automargin: true, dtick: highestCount <= 5 ? 1 : undefined, tickformat: ',d' },
      barmode: 'stack', bargap: .08, showlegend: false, hovermode: 'closest', dragmode: false,
      shapes: [], annotations: labels.annotations
    };
    for (const mark of labels.marks) {
      layout.shapes.push({ type: 'line', xref: 'x', yref: 'paper', x0: plotX(model, mark.value), x1: plotX(model, mark.value), y0: 0, y1: 1,
        line: { color: '#121619', width: 6, dash: 'solid' } });
    }
    for (const mark of labels.marks) {
      layout.shapes.push({ type: 'line', xref: 'x', yref: 'paper', x0: plotX(model, mark.value), x1: plotX(model, mark.value), y0: 0, y1: 1,
        line: { color: mark.color, width: mark.id === 'p50' ? 2.5 : 2, dash: mark.dash } });
    }
    if (!model.values.length) {
      layout.annotations.push({ xref: 'paper', yref: 'paper', x: .5, y: .5, text: '此篩選沒有可用紀錄（n=0）', showarrow: false, font: { color: '#a8b7be', size: 12 } });
    } else if (model.zoom && !model.shownCount) {
      layout.annotations.push({ xref: 'paper', yref: 'paper', x: .5, y: .5, text: '0–5% 範圍內沒有紀錄', showarrow: false, font: { color: '#a8b7be', size: 12 } });
    }
    if(model.kind === 'votes' && model.usable.length) {
      if (graphWidth < 370) {
        layout.yaxis.title.text = '筆數';
        layout.yaxis.title.standoff = 2;
      }
      const rugHeight = Math.min(.4, Math.max(.09, (model.rugLevels + 1) * .046));
      layout.yaxis.domain = [rugHeight + .065, 1];
      layout.yaxis2 = {domain:[0,rugHeight],range:[-.55,model.rugLevels+.55],anchor:'x',visible:false,fixedrange:true};
      layout.xaxis.anchor = 'free';
      layout.xaxis.position = 0;
      for (const shape of layout.shapes) shape.y0 = layout.yaxis.domain[0];
    }
    return layout;
  }

  function percentileValueLabel(model, value) {
    if (!finite(value)) return '缺值';
    return '約 ' + (model.kind === 'time' ? clockLabel(value) : model.kind === 'votes' ? decimal(value, 1) + ' 票' : percent(value));
  }

  function renderPercentileSummary(model) {
    const fragment = document.createDocumentFragment();
    fragment.append(element('span', '可用 ' + count(model.values.length) + ' 筆', 'percentile-count'));
    for (const mark of model.percentiles) {
      const item = element('span', undefined, 'percentile-item');
      const symbol = element('i', undefined, 'percentile-key ' + mark.id);
      symbol.setAttribute('aria-hidden', 'true');
      const outside = model.zoom && finite(mark.value) && (mark.value < model.start || mark.value >= model.end);
      item.append(symbol, element('span', mark.label + '：' + percentileValueLabel(model, mark.value) + (outside ? '（圖外）' : '')));
      fragment.append(item);
    }
    if (model.values.length > 0 && model.values.length < 10) {
      fragment.append(element('span', '樣本較少，結果容易受個別紀錄影響。', 'percentile-note'));
    }
    byId(model.id + '-summary').replaceChildren(fragment);
  }

  function renderThresholdControls(model) {
    const field = byId('threshold-marks');
    field.disabled = new Set(model.values).size < 2;
    for (const mark of model.percentiles) {
      const outside = model.zoom && finite(mark.value) && (mark.value < model.start || mark.value >= model.end);
      const value = !finite(mark.value) ? '—' : model.kind === 'votes' ? decimal(mark.value, 1) + ' 票' : percent(mark.value);
      byId('threshold-value-' + mark.id).textContent = value + (outside ? '（圖外）' : '');
      field.querySelector('input[value="' + mark.id + '"]').checked = state.mark === mark.id;
    }
    const n = model.values.length;
    const first = model.usable.filter(item => item.record.threshold.leftCensored).length;
    byId('threshold-sample').textContent = n ? '共 ' + count(n) + ' 筆。' + (first ? '首張完整畫面已領先 ' + count(first) + ' 筆，實際可能更早。' : '') + (n < 10 ? '樣本較少。' : '') : '沒有可計算分位數的紀錄。';
  }

  function renderBinPicker(model) {
    const id = model.id.replace('-hist', '');
    const select = byId(id + '-bin');
    const previous = binModels.get(model.id);
    const sameFilter = previous?.filterKey === model.filterKey;
    const sameView = model.kind === 'time' ? previous?.verifiedOnly === model.verifiedOnly : previous?.viewKey === model.viewKey && previous?.zoom === model.zoom;
    const keep = sameFilter && sameView ? select.value : null;
    binModels.set(model.id, model);
    const options = model.bins.flatMap((bin, index) => bin.records.length
      ? [new Option(rangeLabel(model.kind, bin.lower, bin.upper) + ' · ' + count(bin.records.length) + ' 筆', String(index))] : []);
    select.replaceChildren(...(options.length ? options : [new Option('沒有可選區間', '')]));
    if (options.some(option => option.value === keep)) select.value = keep;
    select.disabled = byId('open-' + id + '-bin').disabled = !options.length;
  }

  async function renderGraph(definition, snapshot) {
    const model = makeModel(definition, snapshot);
    const graph = byId(definition.id);
    const width = graph.clientWidth;
    const margins = model.kind === 'votes' && width < 370 ? {l: 30, r: 4} : {l: 54, r: 14};
    const traces = graphTraces(model, width - margins.l - margins.r);
    const layout = graphLayout(model, width, margins);
    graph.style.setProperty('--percentile-extra-height', Math.max(0, layout.margin.t - 44) + 'px');
    if (model.kind === 'time') renderPercentileSummary(model);
    else renderThresholdControls(model);
    renderBinPicker(model);
    if (model.kind === 'time') {
      const qualities = ['verified', 'estimated', 'unverified'].map(quality => qualityLabel(quality) + ' ' + model.usable.filter(item => item.record.threshold.timeQuality === quality).length);
      byId('time-hist-extra').textContent = qualities.join(' · ') + '。缺少時間的紀錄未列入。';
    } else {
      byId('threshold-view-title').textContent=definition.title;
      byId('progress-range-options').hidden = model.kind !== 'progress';
      byId('progress-range-full').setAttribute('aria-pressed', String(!model.zoom));
      byId('progress-range-zoom').setAttribute('aria-pressed', String(model.zoom));
      const limited = model.values.length && (model.values.length<3 || new Set(model.values).size===1);
      byId('threshold-hist-extra').textContent=model.kind==='votes'
        ? (model.values.length ? (model.logarithmic ? '橫軸按倍數展開。' : '每格 ' + count(model.width) + ' 票。') + '下方每條短線是一筆紀錄。' + (limited ? '可搭配原始紀錄查看。' : '') : '沒有可用的票數紀錄。')
        : (model.zoom
          ? '顯示 0% 至未滿 5%（'+count(model.shownCount)+'／'+count(model.values.length)+' 筆）。分位數仍用全部紀錄。'
          : '每格 5 個百分點。比例以比較組的最終票數為準。');
    }
    const percentileLabels = model.percentiles.map(mark => mark.label + ' ' + percentileValueLabel(model, mark.value)
      + (model.zoom && finite(mark.value) && (mark.value < model.start || mark.value >= model.end) ? '，圖外' : '')).join('；');
    graph.setAttribute('role', 'group');
    graph.setAttribute('aria-label', definition.title + '；有效 ' + model.values.length + ' 筆；' + percentileLabels
      + (model.zoom ? '；顯示 0% 以上、未滿 5%，畫面內 ' + model.shownCount + ' 筆' : '') + '。可在圖下方選擇區間查看紀錄。');
    await plotly.react(graph, traces, layout, { responsive: true, displaylogo: false, displayModeBar: false });
    setupPlotHover(graph);
    if (typeof graph.removeAllListeners === 'function') graph.removeAllListeners('plotly_click');
    if (typeof graph.on === 'function') graph.on('plotly_click', event => {
      const point = event?.points?.[0];
      const index = point?.data?.meta?.kind === 'observations' ? point.customdata?.[4] : point?.pointIndex ?? point?.pointNumber;
      if (Number.isInteger(index) && model.bins[index]) openBin(model, model.bins[index], graph);
    });
  }

  async function renderLoop() {
    if (rendering) return;
    rendering = true;
    byId('article-charts').setAttribute('aria-busy', 'true');
    try {
      while (pending) {
        const full = pendingFull;
        const resize = pendingResize;
        const timeChange = pendingTimeChange;
        pending = false;
        pendingFull = false;
        pendingResize = false;
        pendingTimeChange = false;
        const snapshot = { year: state.year, county: state.county, verifiedOnly: state.verifiedOnly, progressZoom: state.progressZoom, records: state.records.filter(record => (state.year === 'all' || String(record.year) === state.year) && (state.county === 'all' || record.countyId === state.county)) };
        state.filtered = snapshot.records;
        byId('load-status').textContent = '正在更新圖表…';
        let rankings;
        if (full) {
          clearBin();
          syncUnits(snapshot.records);
          updateSummary(snapshot.records);
          rankings = renderRankings(snapshot.records);
        } else if (timeChange && state.selectedBin?.chartId === 'time-hist') clearBin();
        const selected = [{id:'time-hist',kind:'time',title:'持續領先時間'}];
        if(full || resize) selected.push(viewDefinition());
        const jobs = selected.map(definition => renderGraph(definition, snapshot));
        if(full) jobs.push(renderRankingChart(rankings));
        const results = await Promise.allSettled(jobs);
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
      byId('load-status').textContent = '統計已更新。';
      byId('load-status').classList.remove('error');
      byId('load-status').classList.add('sr-only');
    } catch (error) {
      showError(error);
    } finally {
      rendering = false;
      byId('article-charts').setAttribute('aria-busy', 'false');
      if (pending) void renderLoop();
    }
  }

  function requestRender(full = true, resizeOnly = false) {
    pending = true;
    pendingFull = pendingFull || full;
    pendingResize = pendingResize || resizeOnly;
    pendingTimeChange = pendingTimeChange || (!full && !resizeOnly);
    void renderLoop();
  }

  function setupChartResize() {
    const graphs = [byId('time-hist'), byId('threshold-hist')];
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', () => { if (state.loaded) requestRender(false, true); });
      return;
    }
    const widths = new WeakMap();
    chartResizeObserver = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const width = Math.round(entry.contentRect.width);
        if (!width) continue;
        const previous = widths.get(entry.target);
        widths.set(entry.target, width);
        if (previous !== undefined && previous !== width) changed = true;
      }
      if (changed && state.loaded) requestRender(false, true);
    });
    for (const graph of graphs) {
      widths.set(graph, Math.round(graph.getBoundingClientRect().width));
      chartResizeObserver.observe(graph);
    }
  }

  function syncCountyOptions() {
    const available = new Set(state.records.filter(record => state.year === 'all' || String(record.year) === state.year).map(record => record.countyId));
    for (const option of byId('county-filter').options) {
      option.disabled = option.value !== 'all' && !available.has(option.value);
      option.hidden = option.disabled;
    }
    if (state.county !== 'all' && !available.has(state.county)) state.county = 'all';
    byId('county-filter').value = state.county;
  }

  function populateFilters() {
    const counties = new Map();
    for (const record of state.records) {
      if (!counties.has(record.countyId)) counties.set(record.countyId, record.countyName || record.countyId);
    }
    const canonical = ['全國', '臺北', '新北', '桃園', '臺中', '臺南', '高雄'];
    const countyOrder = item => {
      if (item[0] === 'national') return 0;
      const normalized = String(item[1]).replaceAll('台', '臺');
      const index = canonical.findIndex(name => normalized.includes(name));
      return index < 0 ? 99 : index;
    };
    countyDefinitions = [...counties.entries()].sort((a, b) => countyOrder(a) - countyOrder(b));
    for (const [id, name] of countyDefinitions) {
      const option = element('option', name);
      option.value = id;
      byId('county-filter').append(option);
    }
    byId('county-filter').disabled = false;
    byId('county-filter').addEventListener('change', event => { state.county = event.target.value; syncUrlState(true); requestRender(); });
  }

  function showError(error) {
    const status = byId('load-status');
    status.textContent = '無法更新統計。請重新整理頁面。';
    status.classList.remove('sr-only');
    status.classList.add('error');
    console.error(error);
  }

  window.StatisticsPage = Object.freeze({
    getState: () => ({ loaded: state.loaded, year: state.year, county: state.county, view: state.view, progressZoom: state.progressZoom, verifiedOnly: state.verifiedOnly, recordCount: state.records.length, filteredRecordCount: state.filtered.length, raceCount: raceCount(state.filtered), thresholdCount: thresholdRecords(state.filtered).length, rankingRecordCount: state.filtered.filter(hasRankingError).length, selectedBin: state.selectedBin ? { ...state.selectedBin } : null, chartCount: 3, rendering })
  });

  function setupScope() {
    const yearMenu = byId('year-menu');
    const electionName = byId('menu-election');
    byId('statistics-election-name').textContent = electionName.textContent;
    if (document.documentElement.classList.contains('year-drawer-ready')) {
      const label = element('span', '選舉年份', 'sr-only');
      yearMenu.replaceChildren(yearMenu.querySelector('.menu-lines'), label, electionName);
      byId('statistics-scope').prepend(yearMenu);
    }
    document.querySelector('.statistics-jumps a[href="#all-records-summary"]').addEventListener('click', () => {
      byId('all-records-details').open = true;
    });
    window.addEventListener('scroll', placeHoverLabel, { passive: true });
  }

  async function initialize() {
    setupScope();
    if (!window.ElectionArchive || !window.ElectionStatistics) throw new Error('缺少共用資料載入或統計計算元件。');
    statistics = window.ElectionStatistics;
    const [master, library] = await Promise.all([window.ElectionArchive.loadData(), window.ElectionArchive.loadPlotly()]);
    const builtAt = typeof master.builtAt === 'string' ? new Date(master.builtAt) : null;
    if (builtAt && Number.isFinite(builtAt.getTime())) {
      const date = byId('data-updated-time');
      date.dateTime = builtAt.toISOString();
      date.textContent = new Intl.DateTimeFormat('zh-TW', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(builtAt);
      byId('data-updated').hidden = false;
    }
    plotly = library?.react ? library : window.Plotly;
    if (!plotly?.react) throw new Error('Plotly 尚未載入。');
    const result = await statistics.buildRecords(master);
    const records = Array.isArray(result) ? result : result?.records;
    if (!Array.isArray(records)) throw new Error('統計紀錄格式不符。');
    state.records = records.filter(record => Number.parseInt(record.year, 10) >= 2012);
    populateFilters();
    populateUnits();
    setupBinPickers();
    restoreUrlState();
    const restoreFilters = () => {
      restoreUrlState();
      requestRender();
    };
    window.ElectionNavigation.onYearChange(restoreFilters);
    window.addEventListener('popstate', () => { if (window.location.search !== synchronizedSearch) restoreFilters(); });
    setupChartResize();
    byId('verified-time-only').disabled = false;
    byId('verified-time-only').addEventListener('change',event=>{state.verifiedOnly=event.target.checked;syncUrlState();requestRender(false);});
    byId('progress-range-full').addEventListener('click', () => selectProgressZoom(false));
    byId('progress-range-zoom').addEventListener('click', () => selectProgressZoom(true));
    state.loaded = true;
    requestRender();
  }

  void initialize().catch(showError);
})();
