import test from 'node:test';
import assert from 'node:assert/strict';
import '../assets/election-runtime.js';
import '../assets/official-results.js';

const archive = globalThis.ElectionArchive;
const results = globalThis.OfficialResults;
const elections = (await archive.loadData()).elections;

test('截圖時間可簡寫估算依據，保留日期、誤差及待核實狀態', () => {
  const estimated = {x:'2026-11-29T00:06:00', timeEstimate:true, timeBasisLabel:'依影片位置估算'};
  assert.equal(archive.frameTimeLabel(estimated, true, false), '約 2026-11-29 00:06');
  assert.equal(archive.frameTimeLabel(estimated, true), '約 2026-11-29 00:06（依影片位置估算）');
  assert.equal(archive.frameTimeLabel({...estimated, timeVerification:'metadata_only'}, false, false), '直播時間待核實');
  assert.equal(archive.frameTimeLabel({}, false, false), '時計缺讀');
  const measured = {x:estimated.x, clockPrecision:'minute', timeUncertaintySeconds:30};
  assert.equal(archive.frameTimeLabel(measured, false, false), '00:06（約 ±30 秒）');
});

test('22 縣市的官方最終票組在各自曲線都收斂至同一占比及 100% 進度', () => {
  const counties = elections['2026-mayors'].counties;
  assert.equal(counties.length, 22);
  for (const county of counties) {
    const spec = county.ratioPlot;
    const total = county.comparisonCandidateIds.reduce((sum, id) => sum + spec.finalVotes[id], 0);
    const expected = 100 * spec.finalVotes[spec.numeratorId] / total;
    assert.equal(archive.comparisonVoteTotal(county), total, county.name);
    assert.equal(archive.comparisonFinalRatio(county), expected, county.name);
    assert.equal(archive.voteRatio({votes:spec.finalVotes},county), expected, county.name);
    assert.equal(archive.rowProgress({votes:spec.finalVotes},county), 100, county.name);
  }
  const penghu = counties.find(county => county.id === 'penghu');
  assert.equal(archive.comparisonFinalRatio(penghu).toFixed(2), '57.41');
  assert.equal(penghu.ratioPlot.finalRatio.toFixed(2), '42.24');
});

test('沒有完整最終票數的比較組保留缺值', () => {
  const context = {candidates:[{id:'a'},{id:'b'}],comparisonCandidateIds:['a','b'],
    ratioPlot:{unit:'percent',numeratorId:'a',denominatorIds:['a','b'],finalVotes:{a:100},validVotes:1000}};
  assert.equal(archive.comparisonFinalRatio(context),null);
  assert.equal(archive.rowProgress({votes:{a:40,b:20}},context),null);
});

test('歷史得票保留中選會公布的精度', () => {
  for (const [year,city,name,percent] of [
    ['2018-mayors','tainan','黃偉哲',38.01],
    ['2022-mayors','taipei','蔣萬安',42.29],
    ['2012','national','宋楚瑜',2.76],
    ['2016','national','宋楚瑜',12.83],
  ]) {
    const record = results.lookup(year,city);
    assert.equal(record.candidates.find(person => person.name === name)?.percent,percent);
    assert.equal(record.candidates.reduce((sum,person) => sum + person.votes,0),record.validVotes);
  }
});

test('各場轉播追蹤候選人的最終票數與中選會結果一致', () => {
  let checked = 0;
  for (const [year,election] of Object.entries(elections)) {
    if (Number.parseInt(year,10) < 2012) continue;
    for (const area of election.counties || [election]) {
      const areaId = election.counties ? area.id : 'national';
      const record = results.lookup(year,areaId);
      if (!record) continue;
      const context = {...election,...area};
      for (const candidate of context.candidates || []) {
        assert.equal(record.candidates.find(person => person.name === candidate.name)?.votes,
          context.ratioPlot?.finalVotes?.[candidate.id],year + '／' + areaId + '：' + candidate.name);
        checked++;
      }
    }
  }
  assert.ok(checked >= 50,'只核對到 ' + checked + ' 位候選人');
});

test('未標註票源的影格沿用同一段，明確更換票源時分段', () => {
  const rows = ['甲',null,'甲',null,'乙'].map((source,index) => ({id:index,tallySource:source,panelGroup:'main',videoHref:'one',presentationRole:'primary'}));
  assert.deepEqual(archive.observationSegments({observations:rows}).map(segment => segment.map(row=>row.id)),[[0,1,2,3],[4]]);
});

const segmentIds = rows => archive.observationSegments({videoHref:'one',observations:rows.map((row,id) => ({id,presentationRole:'primary',...row}))})
  .map(segment => segment.map(row => row.id));

test('不同票板輪流出現且讀值一致時，依時間串成同一段', () => {
  const rows = [['main',10],['ticker',20],['main',30],['main',40],['ticker',50],['main',60]]
    .map(([panelGroup,votes]) => ({panelGroup,votes:{a:votes,b:votes}}));
  assert.deepEqual(segmentIds(rows),[[0,1,2,3,4,5]]);
});

test('換票板後單筆讀值低於曲線時列為離群點，不打斷主線', () => {
  const rows = [['main',100],['other',40],['ticker',120],['main',130]].map(([panelGroup,votes]) => ({panelGroup,votes:{a:votes}}));
  assert.deepEqual(segmentIds(rows),[[0,2,3],[1]]);
});

test('換票板後讀值持續低於曲線時，從該筆另起一段', () => {
  const rows = [['main',100],['ticker',60],['ticker',70],['main',80]].map(([panelGroup,votes]) => ({panelGroup,votes:{a:votes}}));
  assert.deepEqual(segmentIds(rows),[[0],[1,2,3]]);
});

test('往後判斷能否接回曲線時略過缺讀列', () => {
  const rows = [['main',100],['other',40],['main',null],['main',120]].map(([panelGroup,votes]) => ({panelGroup,votes:{a:votes}}));
  assert.deepEqual(segmentIds(rows),[[0,2,3],[1]]);
});

test('單筆或連續兩筆過高的誤讀尖峰列為離群點，曲線不畫下降段', () => {
  const single = [[10,10],[20,20],[900,30],[40,40],[50,50]].map(([a,b]) => ({panelGroup:'main',votes:{a,b}}));
  assert.deepEqual(segmentIds(single),[[0,1,3,4],[2]]);
  const double = [10,20,800,810,40,50].map(a => ({panelGroup:'main',votes:{a}}));
  assert.deepEqual(segmentIds(double),[[0,1,4,5],[2],[3]]);
});

test('同一影格兩塊票板讀值不同時不互相連線', () => {
  const rows = [['main',1,10],['other',2,20],['ticker',2,30],['main',3,40]]
    .map(([panelGroup,videoOffset,a]) => ({panelGroup,videoOffset,votes:{a}}));
  assert.deepEqual(segmentIds(rows),[[0,2,3],[1]]);
});

test('逐票板的斷點與時間段只在前一點同票板時生效', () => {
  const rows = [
    {panelGroup:'main',votes:{a:10}},
    {panelGroup:'ticker',votes:{a:20},timeSegmentId:'ticker-clock',gapBefore:true},
    {panelGroup:'ticker',votes:{a:30},timeSegmentId:'ticker-clock',gapBefore:true},
    {panelGroup:'ticker',votes:{a:40},timeSegmentId:'other-clock'},
    {panelGroup:'main',votes:{a:50},timeSegmentId:'main-clock'},
  ];
  assert.deepEqual(segmentIds(rows),[[0,1],[2],[3],[4]]);
});

test('所有選舉的曲線都不會跨過同來源另一段曲線的觀測時間', () => {
  const millis = row => Date.parse(archive.rowAxisX(row) + 'Z');
  const stations = Object.values(elections).flatMap(election => election.counties
    ? election.counties.flatMap(county => county.stations || []) : election.stations?.length ? election.stations : [election]);
  const crossings = [];
  for (const station of stations) {
    const segments = archive.observationSegments(station)
      .map(rows => rows.filter(row => archive.rowAxisX(row)).map(millis).sort((left,right) => left-right));
    segments.forEach((times,index) => {
      for (let point = 1; point < times.length; point++) {
        const crossed = segments.some((other,otherIndex) => otherIndex !== index && other.length > 1
          && other.some(time => time > times[point-1] && time < times[point]));
        if (crossed) crossings.push(station.id + ' ' + new Date(times[point-1]).toISOString().slice(11,16));
      }
    });
  }
  assert.deepEqual(crossings,[]);
  for (const station of stations) for (const rows of archive.observationSegments(station)) {
    for (let index = 1; index < rows.length; index++) for (const [id,value] of Object.entries(rows[index].votes || {})) {
      const previous = rows.slice(0,index).reverse().find(row => Number.isSafeInteger(row.votes?.[id]))?.votes[id];
      if (Number.isSafeInteger(value) && value < previous) crossings.push(station.id + ' ' + rows[index].id + ' ' + id);
    }
  }
  assert.deepEqual(crossings,[],'同一段曲線不應出現票數下降');
  const taipei = elections['2026-mayors'].counties.find(county => county.id === 'taipei');
  for (const [sourceId,time] of [['sanli','16:14:49'],['sanli','20:11:52'],['mirror','19:20:00'],['mirror','20:17:00']]) {
    const station = taipei.stations.find(item => item.id === sourceId);
    const segment = archive.observationSegments(station).find(rows => rows.some(row => row.x.endsWith(time)));
    assert.ok(segment.some(row => row.panelGroup === 'main'),sourceId + ' ' + time + ' 應與主票板同段');
  }
});

test('兩張圖的連線順序：各段依序接成一條線，離群點與誤讀尖峰只畫點', () => {
  const station = rows => ({videoHref:'one',observations:rows.map((row,id) => ({id,presentationRole:'primary',...row}))});
  const order = (rows, pick = list => list) => {
    const subject = station(rows);
    return archive.curveRowOrder(subject,pick(subject.observations));
  };
  const restarts = [
    {panelGroup:'main',votes:{a:10}},
    {panelGroup:'ticker',votes:{a:20},timeSegmentId:'ticker-clock',gapBefore:true},
    {panelGroup:'ticker',votes:{a:30},timeSegmentId:'ticker-clock',gapBefore:true},
    {panelGroup:'ticker',votes:{a:40},timeSegmentId:'other-clock'},
    {panelGroup:'main',votes:{a:50},timeSegmentId:'main-clock'},
  ];
  assert.deepEqual(order(restarts),[0,1,2,3,4]);
  const lower = [['main',100],['ticker',60],['ticker',70],['main',80]].map(([panelGroup,votes]) => ({panelGroup,votes:{a:votes}}));
  assert.deepEqual(order(lower),[0,1,2,3]);
  const outlier = [['main',100],['other',40],['ticker',120],['main',130]].map(([panelGroup,votes]) => ({panelGroup,votes:{a:votes}}));
  assert.deepEqual(order(outlier),[0,2,3,null,1]);
  const spikes = [10,20,800,810,40,50].map(a => ({panelGroup:'main',votes:{a}}));
  assert.deepEqual(order(spikes),[0,1,4,5,null,2,null,3]);
  // 只回傳圖上的資料列，索引以傳入的 rows 為準。
  assert.deepEqual(order(spikes,list => [list[5],list[3],list[0]]),[0,2,null,1]);
});

test('走勢圖依影片先後連線：同一影片維持觀測順序，沒有時間的影片跟在前一支之後', () => {
  const row = (id,videoHref,x) => ({id,videoHref,x,presentationRole:'primary'});
  const observations = [
    row(0,'late','2014-11-29T21:04:33'),row(1,'late','2014-11-29T22:03:57'),
    row(2,'early','2014-11-29T16:49:00'),row(3,'early','2014-11-29T17:46:46'),
    row(4,'untimed',null),row(5,'untimed',null),
    // 同片時計誤讀（18:59 排在 19:00 之後）仍照影片位置。
    row(6,'middle','2014-11-29T19:00:00'),row(7,'middle','2014-11-29T18:59:00'),
    // 沒寫影片的列屬於來源預設影片。
    row(8,undefined,'2014-11-29T22:10:00'),
  ];
  const ordered = archive.videoOrderedRows({videoHref:'late',observations},observations);
  assert.deepEqual(ordered.map(item => item.id),[2,3,4,5,6,7,0,1,8]);
  const single = observations.slice(0,2);
  assert.equal(archive.videoOrderedRows({videoHref:'late'},single),single);
});

test('連線重排：主線略過缺值，離群點只畫點，頭尾與相鄰處不留多餘的 null', () => {
  const trace = y => ({x:y.map((_,index) => index),y,customdata:y.map((_,index) => 'row' + index),connectgaps:true});
  const same = trace([1,2,3]);
  assert.equal(archive.segmentedTrace(same,[0,1,2]),same);
  const arranged = archive.segmentedTrace(trace([10,null,30,5]),[0,1,2,null,3]);
  assert.deepEqual({x:arranged.x,y:arranged.y,customdata:arranged.customdata,connectgaps:arranged.connectgaps},
    {x:[0,2,null,3],y:[10,30,null,5],customdata:['row0','row2',null,'row3'],connectgaps:false});
  assert.deepEqual(archive.segmentedTrace(trace([10,20]),[null,0,null,1]).y,[10,null,20]);
  assert.deepEqual(archive.segmentedTrace(trace([10,20,null]),[0,1,null,2]).y,[10,20]);
  assert.deepEqual(archive.segmentedTrace(trace([10,null,30]),[0,null,1,null,2]).y,[10,null,30]);
});

const point = (time,votes) => ({time,votes});

test('領先背景：同一人領先整段上色，換人時在直線交叉處換色', () => {
  const points = [point(0,{a:10,b:5}),point(10,{a:20,b:8}),point(20,{a:22,b:30}),point(30,{a:25,b:40})];
  assert.deepEqual(archive.leaderIntervals(points,['a','b'],['a','b']),[
    {id:'a',start:0,end:10+10*12/20},{id:'b',start:16,end:30}]);
});

test('領先背景：缺值換人時到後一個觀測點才換色，第三人兩端可讀時在交叉處換色', () => {
  const thirdUnread = [point(0,{a:10,b:5}),point(10,{a:12,b:6,c:30})];
  assert.deepEqual(archive.leaderIntervals(thirdUnread,['a','b','c'],['a','b']),[{id:'a',start:0,end:10}]);
  const thirdCrosses = [point(0,{a:10,b:5,c:1}),point(10,{a:12,b:6,c:33})];
  assert.deepEqual(archive.leaderIntervals(thirdCrosses,['a','b','c'],['a','b']),[{id:'a',start:0,end:3},{id:'c',start:3,end:10}]);
});

test('領先背景：同票點視為交叉點，前兩名缺讀或兩端同票時留白，無票板影格直接略過', () => {
  const tie = [point(0,{a:10,b:10}),point(10,{a:12,b:20}),point(20,{a:30,b:30}),point(30,{a:31,b:30})];
  assert.deepEqual(archive.leaderIntervals(tie,['a','b'],['a','b']),[{id:'b',start:0,end:20},{id:'a',start:20,end:30}]);
  const missing = [point(0,{a:10,b:5}),point(10,{a:12}),point(20,{a:15,b:6}),point(30,{a:16,b:7})];
  assert.deepEqual(archive.leaderIntervals(missing,['a','b'],['a','b']),[{id:'a',start:20,end:30}]);
  const noBoard = [point(0,{a:10,b:5}),point(10,{a:null,b:null}),point(20,{a:15,b:30})];
  assert.deepEqual(archive.leaderIntervals(noBoard,['a','b'],['a','b']),[{id:'a',start:0,end:20*5/20},{id:'b',start:5,end:20}]);
  const minorMissing = [point(0,{a:10,b:5}),point(10,{a:12,b:6})];
  assert.deepEqual(archive.leaderIntervals(minorMissing,['a','b','c'],['a','b']),[{id:'a',start:0,end:10}]);
  assert.deepEqual(archive.leaderIntervals([point(0,{a:1,b:1}),point(10,{a:2,b:2})],['a','b'],['a','b']),[]);
  assert.deepEqual(archive.leaderIntervals([point(5,{a:1,b:0}),point(5,{a:0,b:1})],['a','b'],['a','b']),[]);
});

test('領先背景：同票後由第三人領先時，取同票者中與其交叉的時刻換色', () => {
  const tieToThird = [point(0,{a:10,b:10,c:1}),point(10,{a:11,b:12,c:15})];
  assert.deepEqual(archive.leaderIntervals(tieToThird,['a','b','c'],['a','b']),[{id:'b',start:0,end:7.5},{id:'c',start:7.5,end:10}]);
  const thirdToTie = [point(0,{a:11,b:12,c:15}),point(10,{a:20,b:20,c:16})];
  assert.deepEqual(archive.leaderIntervals(thirdToTie,['a','b','c'],['a','b']),[{id:'c',start:0,end:30/7},{id:'b',start:30/7,end:10}]);
});

test('領先背景：少於兩名比較對象不上色', () => {
  const points = [point(0,{a:10,b:5}),point(10,{a:12,b:20})];
  assert.deepEqual(archive.leaderIntervals(points,['a','b'],['a']),[]);
});

test('所有選舉的領先背景都涵蓋應上色區段、在無法判定處留白，且與觀測點的領先者一致', () => {
  const readable = value => Number.isSafeInteger(value) && value >= 0;
  const millis = row => Date.parse(archive.rowAxisX(row) + 'Z');
  const contexts = Object.values(elections).flatMap(election => (election.counties ? election.counties
    : election.stations?.length ? [election] : []).map(context => ({context,date:context.electionDate || election.electionDate})));
  const problems = [];
  let charts = 0, changes = 0, coveredPairs = 0, blankPairs = 0;
  for (const {context,date} of contexts) {
    const ids = (context.candidates || []).map(candidate => candidate.id);
    const window = [date + 'T16:00:00',date + 'T22:00:00'];
    for (const station of context.stations || []) {
      const outliers = new Set(archive.observationSegments(station).filter(rows => archive.isOutlierSegment(rows)).flat());
      // 與 index.html 的 leaderShapes 相同：growthRows（主要觀測、有圖上時間、落在 16:00–22:00）去掉離群點。
      const rows = station.observations.filter(row => {
        const x = archive.rowAxisX(row);
        return archive.isPrimaryPresentation(row) && x !== null && x >= window[0] && x <= window[1] && !outliers.has(row);
      }).sort((left,right) => millis(left) - millis(right) || left.index - right.index);
      const latest = id => rows.reduce((last,row) => readable(row.votes?.[id]) ? row.votes[id] : last,-1);
      const contenders = ids.map((id,index) => ({id,index,votes:latest(id)})).filter(item => item.votes >= 0)
        .sort((left,right) => right.votes - left.votes || left.index - right.index).slice(0,2).map(item => item.id);
      if (contenders.length < 2) continue;
      const points = rows.map(row => ({time:millis(row),votes:row.votes}));
      const intervals = archive.leaderIntervals(points,ids,contenders);
      charts++;
      changes += intervals.filter((interval,index) => index && intervals[index-1].id !== interval.id).length;
      const label = time => station.id + ' ' + new Date(time).toISOString().slice(0,19);
      intervals.forEach((interval,index) => {
        if (!(interval.end > interval.start) || (index && interval.start < intervals[index-1].end) || !ids.includes(interval.id))
          problems.push(label(interval.start) + ' 區間順序或候選人錯誤');
      });
      const covered = (id,start,end) => {
        let reach = start;
        for (const interval of intervals) if (interval.id === id && interval.start <= reach && interval.end > reach) reach = interval.end;
        return reach >= end;
      };
      const overlaps = (start,end) => intervals.some(interval => interval.start < end && interval.end > start);
      // 預期值：略過無票板影格後，逐對檢查相鄰兩點。
      const boards = points.filter(item => ids.some(id => readable(item.votes?.[id])));
      const leaderOf = item => {
        if (!contenders.every(id => readable(item.votes?.[id]))) return null;
        const top = Math.max(...ids.filter(id => readable(item.votes?.[id])).map(id => item.votes[id]));
        const leaders = ids.filter(id => readable(item.votes?.[id]) && item.votes[id] === top);
        return leaders.length === 1 ? leaders[0] : 'tie';
      };
      for (let index = 1; index < boards.length; index++) {
        const start = boards[index-1], end = boards[index];
        if (!(end.time > start.time)) continue;
        const before = leaderOf(start), after = leaderOf(end);
        if (before === null || after === null || (before === 'tie' && after === 'tie')) {
          blankPairs++;
          if (overlaps(start.time,end.time)) problems.push(label(start.time) + ' 應留白');
        } else if (before === after) {
          coveredPairs++;
          if (!covered(before,start.time,end.time)) problems.push(label(start.time) + ' 應整段為 ' + before);
        } else if (before !== 'tie' && after !== 'tie') {
          // 換人：舊領先者從前一點延續到換色時刻（交叉點或後一點），其後到後一點由新領先者上色。
          const handoff = intervals.find(interval => interval.id === before && interval.start <= start.time && interval.end > start.time);
          const switchAt = handoff ? Math.min(handoff.end,end.time) : null;
          const gap = item => readable(item.votes?.[before]) && readable(item.votes?.[after]) ? item.votes[before] - item.votes[after] : null;
          const crosses = gap(start) > 0 && gap(end) < 0;
          const expected = crosses ? start.time + (end.time - start.time) * gap(start) / (gap(start) - gap(end)) : end.time;
          if (switchAt === null || Math.abs(switchAt - expected) > 1 || (switchAt < end.time && !covered(after,switchAt,end.time)))
            problems.push(label(start.time) + ' 換手區段錯誤');
        }
      }
      // 區間內部的觀測點必須由該區間的候選人領先（同票點須包含該候選人）。
      const sameMoment = item => boards.some(other => other !== item && other.time === item.time && leaderOf(other) !== null);
      for (const item of boards) {
        const inside = intervals.filter(interval => interval.start < item.time && item.time < interval.end);
        if (!inside.length) continue;
        const leader = leaderOf(item);
        if (leader === null && sameMoment(item)) continue;
        const top = Math.max(...ids.filter(id => readable(item.votes?.[id])).map(id => item.votes[id]));
        if (leader === null || inside.some(interval => !(readable(item.votes?.[interval.id]) && item.votes[interval.id] === top)))
          problems.push(label(item.time) + ' 區間內領先者不符');
      }
    }
  }
  assert.deepEqual(problems,[]);
  assert.ok(charts > 500 && changes > 100 && coveredPairs > 10000 && blankPairs > 100,
    '應涵蓋全部圖表：' + charts + ' 張、換手 ' + changes + ' 次、上色 ' + coveredPairs + ' 對、留白 ' + blankPairs + ' 對');
});

test('所有選舉的兩張圖除離群點外都接成一條線，跨影片的連線不倒退時間', () => {
  const millis = row => Date.parse(archive.rowAxisX(row) + 'Z');
  const contexts = Object.values(elections).flatMap(election => (election.counties ? election.counties
    : election.stations?.length ? [election] : []).map(context => ({context,date:context.electionDate || election.electionDate})));
  const problems = [];
  let charts = 0, junctions = 0, outlierPoints = 0;
  for (const {context,date} of contexts) {
    const window = [date + 'T16:00:00',date + 'T22:00:00'];
    for (const station of context.stations || []) {
      const segments = archive.observationSegments(station);
      const outliers = new Set(segments.filter(rows => archive.isOutlierSegment(rows)).flat());
      assert.ok(segments.filter(rows => archive.isOutlierSegment(rows)).every(rows => rows.length === 1), station.id + ' 離群點應各自成段');
      // 與 index.html 相同：票數圖依時間排序，走勢圖依影片先後、片內沿用觀測順序。
      const growth = station.observations.filter(row => {
        const x = archive.rowAxisX(row);
        return archive.isPrimaryPresentation(row) && x !== null && x >= window[0] && x <= window[1];
      }).sort((left,right) => millis(left) - millis(right) || left.index - right.index);
      const ratio = archive.videoOrderedRows(station,station.observations.filter(row => archive.isPrimaryPresentation(row)
        && Number.isFinite(archive.rowProgress(row,context)) && Number.isFinite(archive.voteRatio(row,context))));
      const videoOf = row => row.videoHref || station.videoHref;
      const votesOf = id => row => Number.isSafeInteger(row.votes?.[id]) && row.votes[id] >= 0 ? row.votes[id] : null;
      const plots = [['票數圖',growth,(context.candidates || []).map(candidate => votesOf(candidate.id))],
        ['走勢圖',ratio,[row => archive.voteRatio(row,context)]]];
      for (const [name,rows,curves] of plots) {
        if (!rows.length) continue;
        charts++;
        const order = archive.curveRowOrder(station,rows);
        const split = order.indexOf(null);
        const line = split < 0 ? order : order.slice(0,split);
        const expected = rows.flatMap((row,index) => outliers.has(row) ? [null,index] : []);
        const label = station.id + ' ' + name;
        if (line.some((index,position) => position && index <= line[position-1])) problems.push(label + ' 主線順序錯誤');
        if (line.length + expected.length / 2 !== rows.length) problems.push(label + ' 有資料列未畫出');
        if (JSON.stringify(order.slice(line.length)) !== JSON.stringify(expected)) problems.push(label + ' 離群點未單獨畫點');
        for (let position = 1; position < line.length; position++) {
          const before = rows[line[position-1]], after = rows[line[position]];
          const backward = videoOf(before) === videoOf(after) ? name === '走勢圖' && after.index < before.index
            : archive.rowAxisX(before) !== null && archive.rowAxisX(after) !== null && millis(after) < millis(before);
          if (backward) problems.push(label + ' 第 ' + before.index + '→' + after.index + ' 筆連線倒退');
        }
        // 與 index.html 同樣經 segmentedTrace：頭尾與相鄰處沒有多餘的 null，有值的點都畫出。
        for (const value of curves) {
          const y = rows.map(value);
          const trace = archive.segmentedTrace({x:rows.map(row => row.id),y,customdata:rows.map(row => row.index)},order);
          if (trace.connectgaps !== false) continue;
          const drawn = trace.y.filter(item => item !== null).length;
          if (trace.x.length !== trace.y.length || trace.customdata.length !== trace.y.length) problems.push(label + ' 曲線欄位長度不一致');
          if (trace.y[0] === null || trace.y.at(-1) === null || trace.y.some((item,index) => item === null && trace.y[index-1] === null)) problems.push(label + ' 曲線有多餘的 null');
          if (drawn !== y.filter(item => item !== null).length) problems.push(label + ' 曲線少畫了點');
        }
        const inChart = new Set(rows);
        junctions += Math.max(0,segments.filter(segment => !archive.isOutlierSegment(segment) && segment.some(row => inChart.has(row))).length - 1);
        outlierPoints += expected.length / 2;
      }
    }
  }
  assert.deepEqual(problems,[]);
  assert.ok(charts > 900 && junctions > 1000 && outlierPoints > 20,
    '應涵蓋全部圖表：' + charts + ' 張、接點 ' + junctions + ' 處、離群點 ' + outlierPoints + ' 個');
});
