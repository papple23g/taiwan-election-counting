(() => {
  'use strict';

  function linearEdges(low, high, samples) {
    const desired = low === high ? Math.max(1, low * .05) : (high - low) / Math.ceil(Math.sqrt(samples));
    const power = 10 ** Math.floor(Math.log10(Math.max(1, desired)));
    const multiple = [1, 2, 5, 10].find(value => value * power >= desired) || 10;
    const width = multiple * power;
    const first = Math.floor(low / width) * width;
    return Array.from({length: Math.floor((high - first) / width) + 2}, (_, i) => first + i * width);
  }

  function voteBins(values) {
    if (values.some(value => !Number.isSafeInteger(value) || value < 0)) throw new RangeError('票數必須是非負整數');
    if (!values.length) return {logarithmic: false, edges: [0, 1]};
    const low = Math.min(...values), high = Math.max(...values);
    if (low <= 0 || high < low * 10) {
      return {logarithmic: false, edges: linearEdges(low, high, values.length)};
    }
    const edges = [];
    for (let unit = 10 ** Math.floor(Math.log10(low)); ; unit *= 10) {
      for (const step of [1, 2, 5]) {
        const boundary = unit * step;
        if (boundary <= low) edges[0] = boundary;
        else edges.push(boundary);
        if (boundary > high) return {logarithmic: true, edges};
      }
    }
  }

  // 同一水平位置附近的短線分行排列，保留每筆紀錄在票數軸的正確位置。
  function rugLanes(positions, minDistance) {
    const rightmost = [];
    const lanes = new Array(positions.length);
    const sorted = positions.map((x, index) => ({x, index})).sort((a, b) => a.x - b.x);
    for (const {x, index} of sorted) {
      let lane = rightmost.findIndex(last => x - last >= minDistance);
      if (lane < 0) lane = rightmost.length;
      rightmost[lane] = x;
      lanes[index] = lane;
    }
    return lanes;
  }

  globalThis.ElectionVoteHistogram = Object.freeze({voteBins, rugLanes});
})();
