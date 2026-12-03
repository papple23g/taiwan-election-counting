import assert from 'node:assert/strict';
import test from 'node:test';
import '../assets/election-runtime.js';
import '../assets/election-statistics.js';
import '../assets/vote-histogram.js';

const {voteBins, rugLanes} = globalThis.ElectionVoteHistogram;
const statistics = globalThis.ElectionStatistics;

test('全國總統的 22 筆觀測依原始票數分箱，兩類紀錄及四個分位一致', async () => {
  const records = statistics.buildRecords(await globalThis.ElectionArchive.loadData())
    .filter(record => record.countyId === 'national' && record.threshold);
  const votes = records.map(record => record.threshold.totalVotes);
  const {edges, logarithmic} = voteBins(votes);
  assert.equal(logarithmic, true);
  assert.deepEqual(edges, [100,200,500,1000,2000,5000,10000,20000,50000,100000,200000,500000,1000000,2000000]);
  const groups = edges.slice(1).map((upper, i) => records.filter(record => record.threshold.totalVotes >= edges[i] && record.threshold.totalVotes < upper));
  assert.deepEqual(groups.map(group => group.length), [1,2,1,1,1,3,0,8,2,1,0,1,1]);
  assert.equal(groups[7].filter(record => record.threshold.leftCensored).length, 4);
  assert.equal(groups.flat().length, votes.length);
  assert.deepEqual([statistics.nearestRank(votes,.25), statistics.median(votes), statistics.nearestRank(votes,.75), statistics.nearestRank(votes,.90)], [2823,27512.5,40342,114907]);
});

test('分布含零、缺少樣本或範圍小時，等寬整數區間仍涵蓋所有票數', () => {
  for (const values of [[], [0], [600,600], [0,17,25000], [900,901,902]]) {
    const {edges, logarithmic} = voteBins(values);
    assert.equal(logarithmic, false);
    const step = edges[1] - edges[0];
    assert.ok(step >= 1);
    assert.ok(edges.slice(1).every((edge,i) => edge-edges[i] === step));
    for (const value of values) assert.ok(edges[0] <= value && value < edges.at(-1));
  }
  assert.deepEqual(voteBins([100,1000]).edges, [100,200,500,1000,2000]);
  assert.deepEqual(voteBins([1,100]).edges, [1,2,5,10,20,50,100,200]);
  for (const bad of [-1, NaN, null, 2.5]) assert.throws(() => voteBins([bad]), RangeError);
});

test('相同或靠近的觀測短線可分行，足夠遠時沿用同一行', () => {
  const positions = [3,2,20,2,23,36];
  const levels = rugLanes(positions, 8);
  assert.deepEqual(levels, [2,0,0,1,1,0]);
});
