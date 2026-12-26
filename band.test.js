// Run: node --test      (synthetic records only, no real health data)
import test from 'node:test';
import assert from 'node:assert/strict';
import { request, stripEnd, split, identity, decode, fromHex, toHex, buildExport, chatLink, STREAMS } from './band.js';

test('only read requests can be built', () => {
  assert.equal(toHex(request(0x56, 2)), '56020000000000000000000000000058');
  const allowed = [];
  for (let op = 0; op < 256; op++) for (let mode = 0; mode < 256; mode++) {
    try { request(op, mode); allowed.push(`${op}/${mode}`); } catch { /* blocked */ }
  }
  const expected = [0x13, 0x27].map(o => `${o}/0`).concat(Object.values(STREAMS).flatMap(s => [`${s.op}/0`, `${s.op}/2`]));
  assert.deepEqual(allowed.sort(), expected.sort());
});

test('the end marker is the opcode pair, not any FF byte', () => {
  assert.deepEqual(stripEnd(fromHex('55ff'), 0x55), { done: true, data: new Uint8Array() });
  assert.equal(stripEnd(fromHex('5500002606051613305955ff'), 0x55).data.length, 10);
  assert.equal(stripEnd(fromHex('560000ff'), 0x56).done, false);
});

test('decodes the published sample records', () => {
  assert.deepEqual(decode('hr', fromHex('55000026060516133059')), ['2026-06-05 16:13:30', 89]);
  assert.deepEqual(decode('spo2', fromHex('66000026060515502861')), ['2026-06-05 15:50:28', 97]);
  assert.deepEqual(decode('temp', fromHex('6500002606051000006a01')), ['2026-06-05 10:00:00', 36.2]);
  assert.deepEqual(decode('hrv', fromHex('5600002606060817072c385a387240')), ['2026-06-06 08:17:07', 44, 56, 90, 56, 114, 64]);
  assert.deepEqual(decode('steps', fromHex('5200002606051549093700c200030000280f00000000000000')), ['2026-06-05 15:49:09', 55, 1.94, 0.03]);
});

test('sleep stages, unmeasured zeros and bad dates', () => {
  const sleep = new Uint8Array(130);
  sleep.set(fromHex('53000026060606555903050202'));
  assert.deepEqual(decode('sleep', sleep), ['2026-06-06 06:55:59', 3, '5x1 2x2']);
  assert.deepEqual(decode('hrv', fromHex('5600002606060817072c3800380000')).slice(3), [null, 56, null, null]);
  assert.equal(decode('hr', fromHex('55000026199916133059')), null);
});

test('daily totals use stride 26 or 27, and leftover bytes are reported', () => {
  for (const stride of [26, 27]) {
    const r = new Uint8Array(stride);
    r.set(fromHex('51002606050f270000'));
    r[stride - 4] = 42;
    const { records, ok } = split('total', new Uint8Array([...r, ...r]));
    assert.equal(ok, true);
    assert.equal(records.length, 2);
    assert.deepEqual(decode('total', records[1]), ['2026-06-05', 9999, 0, 0, 0, 42]);
  }
  assert.equal(split('hr', new Uint8Array(13)).ok, false);
});

test('a renumbered record is a duplicate; a different value at the same time is not', () => {
  const id = h => identity('hr', fromHex(h));
  assert.equal(id('55000026060516133059'), id('55070026060516133059'));
  assert.notEqual(id('55000026060516133059'), id('5500002606051613305a'));
});

test('export keeps the newest copy of a growing record and every distinct vital', () => {
  const row = (stream, hex, fetched) => ({ key: `${stream}|${hex}`, stream, hex, fetched });
  const day = steps => `51002606050${steps}` + '0'.repeat(52 - 12);
  const out = buildExport('Mom', [
    row('total', day(9), 2), row('total', day(5), 1),
    row('hr', '55000026060516133059', 1), row('hr', '5500002606051613305a', 1),
  ], {});
  assert.deepEqual(out.data.total.rows.map(r => r[1]), [9]);
  assert.equal(out.data.hr.rows.length, 2);
  assert.equal(out.subject, 'Mom');
});

test('the ChatGPT link joins sleep blocks, survives decoding and stays under the limit', () => {
  const data = Object.fromEntries(Object.keys(STREAMS).map(s => [s, { rows: [] }]));
  for (let d = 1; d <= 20; d++) {
    const day = `2026-06-${String(d).padStart(2, '0')}`;
    data.total.rows.push([day, 1000 + d, 0, 1, 200.4, 30]);
    for (let h = 0; h < 24; h++) {
      const at = `${day} ${String(h).padStart(2, '0')}:10:00`;
      data.hrv.rows.push([at, 40, 50, 60, 50, 120, 70]);
      data.steps.rows.push([at, 500, 1, 1]);
    }
  }
  data.sleep.rows.push(['2026-06-20 01:00:00', 120, '2x60 5x10 1x50'], ['2026-06-20 03:00:00', 60, '3x60']);
  data.hr.rows.push(['2026-06-20 01:30:00', 60], ['2026-06-20 03:30:00', 50]);
  const { url, text } = chatLink({ data });
  assert.ok(url.length <= 6500);
  assert.equal(new URL(url).searchParams.get('q'), text);
  assert.match(text, /\n06-20_0100_50_60_60_10_1_60_50_50_150_40_40__50\n/);
  assert.match(text, /\n06-20_1020_30_200_60_40_50\n/);
  assert.match(text, /\n06-20\nhr_60_60/);
  assert.match(text, /THIS WEEK 06-14 to 06-20, LAST WEEK 06-07 to 06-13/);
  assert.doesNotMatch(text, /\n06-06_/);
  assert.doesNotMatch(text, /NaN|undefined|null/);
});
