import test from 'node:test';
import assert from 'node:assert/strict';
import '../assets/election-runtime.js';
import '../assets/official-results.js';

const archive = globalThis.ElectionArchive;
const results = globalThis.OfficialResults;
const elections = (await archive.loadData()).elections;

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
