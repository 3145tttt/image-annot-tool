const table = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let n = i;
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  table[i] = n;
}
export function crc(data: Uint8Array, previous = 0) {
  let n = ~previous;
  for (const value of data) n = table[(n ^ value) & 255]! ^ (n >>> 8);
  return ~n >>> 0;
}
