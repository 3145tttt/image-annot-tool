export type Stretch = { mode: 'auto' | 'range' | 'manual'; level: number; window: number };

export function limits(samples: Uint16Array, channels: number) {
  const histogram = new Uint32Array(65536);
  let count = 0;
  for (let i = 0; i < samples.length; i++) {
    if (channels % 2 === 0 && (i + 1) % channels === 0) continue;
    const value = samples[i]!;
    histogram[value] = histogram[value]! + 1;
    count++;
  }
  function quantile(ratio: number) {
    let rank = Math.floor((count - 1) * ratio);
    for (let i = 0; i < histogram.length; i++) {
      rank -= histogram[i]!;
      if (rank < 0) return i;
    }
    return 65535;
  }
  const min = quantile(0),
    max = quantile(1),
    low = quantile(0.02),
    high = quantile(0.98);
  const range = min === max ? [0, 65535] : [min, max];
  return { range, auto: low === high ? range : [low, high] };
}

export function intensityTable(low: number, high: number, gamma: number) {
  const table = new Uint8ClampedArray(65536);
  for (let i = 0; i < table.length; i++)
    table[i] = 255 * Math.pow(Math.max(0, Math.min(1, (i - low) / (high - low))), 1 / gamma);
  return table;
}
