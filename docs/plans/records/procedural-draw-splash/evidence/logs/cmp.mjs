import fs from 'node:fs';
import { PNG } from 'pngjs';
const [a, b] = process.argv.slice(2);
for (const n of ['yard', 'relief-u', 'relief-v', 'flat']) {
  const A = PNG.sync.read(fs.readFileSync(`${a}/${n}.png`)), B = PNG.sync.read(fs.readFileSync(`${b}/${n}.png`));
  let diff = 0, max = 0;
  for (let i = 0; i < A.data.length; i += 4) { const d = Math.max(...[0,1,2].map(k => Math.abs(A.data[i+k]-B.data[i+k]))); if (d) diff++; max = Math.max(max, d); }
  console.log(n, `${A.width}x${A.height}`, 'pixels differing', diff, 'max channel diff', max);
}
