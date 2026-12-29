
'use strict';
const { buildLanguages } = require('../lib/builder');

(async () => {
  const args = process.argv.slice(2).filter(a => !a.startsWith('-'));
  const ids = args.length ? args : ['c', 'rust', 'java', 'js', 'python', 'asm'];
  console.log('开始构建：' + ids.join(', '));
  const m = await buildLanguages(ids);
  let failed = 0;
  for (const id of ids) {
    const e = m.languages[id];
    if (!e) continue;
    console.log('[' + (e.ok ? 'OK  ' : 'FAIL') + '] ' + id.padEnd(7) + ' ' + String(e.sizeKB).padStart(9) + ' KB  ' + String(e.buildMs).padStart(6) + ' ms  ' + e.compiler);
    if (!e.ok) { failed++; console.error(e.log); }
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
