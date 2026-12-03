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
