// J2208 / Hume Band V2 history protocol: read-only requests and decoding.
// Ported from https://github.com/brendangooden/j2208-band-tools (MIT, (c) 2026 Brendan Gooden).

export const STREAMS = {
  total: { op: 0x51, stride: 26 }, // stride is 26 or 27, see split()
  steps: { op: 0x52, stride: 25 },
  sleep: { op: 0x53, stride: 130 },
  hr: { op: 0x55, stride: 10 },
  hrv: { op: 0x56, stride: 15 },
  temp: { op: 0x65, stride: 11 },
  spo2: { op: 0x66, stride: 10 },
};
export const BATTERY = 0x13, VERSION = 0x27, START = 0, CONTINUE = 2;
const HISTORY_OPS = new Set(Object.values(STREAMS).map(s => s.op));

// Every write goes through here. Mode 0x99 deletes history, so modes are checked as well as opcodes.
export function request(op, mode = 0) {
  const allowed = HISTORY_OPS.has(op) ? mode === START || mode === CONTINUE
    : (op === BATTERY || op === VERSION) && mode === 0;
  if (!allowed) throw new Error(`Blocked command ${op}/${mode}`);
  const f = new Uint8Array(16);
  f[0] = op;
  f[1] = mode;
  f[15] = (op + mode) & 0xff;
  return f;
}

export const toHex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
export const fromHex = h => Uint8Array.from(h.match(/../g) ?? [], x => parseInt(x, 16));

// The stream ends with the pair <op> FF, alone or appended to the last data packet.
export function stripEnd(packet, op) {
  const n = packet.length;
  const done = n >= 2 && packet[n - 2] === op && packet[n - 1] === 0xff;
  return { done, data: done ? packet.slice(0, -2) : packet };
}

// Splits a packet into whole records. `ok` is false if bytes were left over.
export function split(stream, packet) {
  let { stride } = STREAMS[stream];
  if (stream === 'total' && packet.length % 26) stride = 27;
  const records = [];
  for (let i = 0; i + stride <= packet.length; i += stride) records.push(packet.slice(i, i + stride));
  return { records, ok: packet.length % stride === 0 };
}

// The band renumbers records from newest to oldest, so the index must not be part of the identity.
export const identity = (stream, record) => toHex(record.slice(stream === 'total' ? 2 : 3));

const bcd = b => (b >> 4) * 10 + (b & 15);
const pad = n => String(n).padStart(2, '0');
const u16 = (r, i) => r[i] | (r[i + 1] << 8);
const u32 = (r, i) => (u16(r, i) | (u16(r, i + 2) << 16)) >>> 0;

function time(stream, r) {
  const at = stream === 'total' ? 2 : 3;
  const [y, mo, d, h, mi, s] = Array.from(r.slice(at, at + 6), bcd);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const date = `20${pad(y)}-${pad(mo)}-${pad(d)}`;
  if (stream === 'total') return date;
  return h < 24 && mi < 60 && s < 60 ? `${date} ${pad(h)}:${pad(mi)}:${pad(s)}` : null;
}

// Run-length text, one code per minute: [5,2,2] -> "5x1 2x2"
function runs(codes) {
  const out = [];
  for (const c of codes) {
    if (out.at(-1)?.[0] === c) out.at(-1)[1]++;
    else out.push([c, 1]);
  }
  return out.map(([c, n]) => `${c}x${n}`).join(' ');
}

export const COLUMNS = {
  total: ['date', 'steps', 'exercise_raw', 'distance_km', 'calories_kcal', 'active_minutes'],
  steps: ['time', 'steps', 'calories_kcal', 'distance_km'],
  sleep: ['start', 'minutes', 'stage_codes'],
  hr: ['time', 'bpm'],
  hrv: ['time', 'hrv', 'vascular_aging', 'bpm', 'stress', 'systolic_estimate', 'diastolic_estimate'],
  temp: ['time', 'celsius'],
  spo2: ['time', 'percent'],
};

// One row in COLUMNS order, or null if the timestamp is invalid. Zero means "not measured" for vitals.
export function decode(stream, r) {
  const t = time(stream, r);
  if (!t) return null;
  const v = i => r[i] || null;
  switch (stream) {
    case 'total': return [t, u32(r, 5), u32(r, 9), u32(r, 13) / 100, u32(r, 17) / 100, u32(r, r.length - 4)];
    case 'steps': return [t, u16(r, 9), u16(r, 11) / 100, u16(r, 13) / 100];
    case 'sleep': return [t, r[9], runs(r.slice(10, 10 + r[9]))];
    case 'hrv': return [t, v(9), v(10), v(11), v(12), v(13), v(14)];
    case 'temp': return [t, u16(r, 9) / 10 || null];
    default: return [t, v(9)];
  }
}

const NOTES = {
  total: 'Daily totals. The newest day may be incomplete. exercise_raw has an unconfirmed unit.',
  steps: 'Activity in roughly 10-minute intervals; only intervals with movement are recorded.',
  sleep: 'Blocks of up to 120 minutes; consecutive blocks belong to one sleep. stage_codes is run-length text, one code per minute ("2x30" = code 2 for 30 minutes). Likely mapping, inferred and not confirmed by the vendor: 1 deep, 2 light, 3 REM, 5 awake.',
  hr: 'On tested firmware this stream is recorded only during sleep. Daytime heart rate is the bpm column of hrv.',
  hrv: 'hrv is probably RMSSD in ms (unconfirmed). stress is a vendor scale. vascular_aging equalled stress in every record on tested firmware: treat it as a duplicate, not an age. Blood pressure is a cuffless estimate, not a clinical reading. null means not measured.',
  temp: 'Sensor temperature in Celsius; not a core body temperature.',
  spo2: 'Wearable blood oxygen estimate, percent.',
};

const INSTRUCTIONS = `You are a careful health-data analyst, not a doctor. Use only this file, for the person named in "subject".

THE READER ALREADY HAS THE FREE HUME APP. It shows them their scores, sleep duration and stages, heart rate, HRV, blood oxygen, temperature, stress, steps and calories. Do not repeat any of that: no list of averages, ranges, totals, latest readings or per-metric summaries. Quote a number only as evidence for a finding the app does not show. If a paragraph could be read off a Hume screen, delete it.

HOW TO WORK
- Run code over every row. Do not estimate from a sample of the file.
- Match streams by time (nearest reading within 10 minutes) and separate sleep from waking hours.
- Compare the person with their own baseline, not with population averages.
- For each finding give the size of the effect, how many readings or nights support it, and your confidence (high, medium or low).
- Separate what was measured from what you infer. Never invent values, treat null as zero, or recreate Hume's own scores.
- With fewer than 14 days, do not claim trends or links between one day and the next. Look at patterns within days and nights instead, and say what more data would unlock.
- You are testing many patterns, so some will appear by chance. Leave out weak ones.

LOOK FOR
1. Links between metrics: what stress, HRV, heart rate, temperature and activity do together, and which moves first.
2. Inside the night: when heart rate reaches its low point, how HRV recovers from the first to the second half, whether oxygen dips cluster by stage or time, and what happens just before awakenings.
3. Recovery: how long heart rate, HRV and stress take to settle after activity, and how late activity or naps relate to the following night.
4. Daily rhythm: repeating times of high strain or good recovery, and how regular the body clock is.
5. Early warnings: several metrics drifting from baseline together, such as higher heart rate and temperature with lower HRV.

ANSWER WITH
1. The 3 to 5 most useful findings the app does not show, strongest first. For each: what you found, the evidence, the likely explanation, another possible explanation, and confidence. Give fewer if fewer hold up.
2. What to do in the coming days: at most 3 specific actions, each tied to a finding, with what should change in the data if it works. No supplements, restrictive diets or medication changes.
3. What to watch, and anything persistent worth raising with a doctor, without diagnosing. Blood pressure values are cuffless estimates: use only their direction, and suggest a validated upper-arm cuff to confirm.
4. One or two lines on the limits of this data, and up to 3 questions whose answers would sharpen the next analysis.`;

// rows: [{ stream, hex, fetched }] for one person.
export function buildExport(person, rows, info) {
  const data = {};
  let undecodable = 0;
  const sorted = [...rows].sort((a, b) => a.fetched - b.fetched);
  for (const stream of Object.keys(STREAMS)) {
    const seen = new Map();
    for (const row of sorted.filter(r => r.stream === stream)) {
      const d = decode(stream, fromHex(row.hex));
      if (!d) { undecodable++; continue; }
      // These records grow while the day, interval or sleep is in progress: the newest copy wins.
      seen.set(['total', 'steps', 'sleep'].includes(stream) ? d[0] : row.key, d);
    }
    const values = [...seen.values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    data[stream] = {
      note: NOTES[stream],
      from: values[0]?.[0] ?? null,
      to: values.at(-1)?.[0] ?? null,
      columns: COLUMNS[stream],
      rows: values,
    };
  }
  return {
    analysis_instructions: INSTRUCTIONS,
    subject: person,
    exported_at: new Date().toISOString(),
    time_note: 'Record times are the band\'s own local clock, without a time zone.',
    last_sync: info.lastSync ?? null,
    incomplete_streams_last_sync: info.incomplete ?? [],
    firmware: info.firmware ?? null,
    undecodable_records: undecodable,
    not_available: 'Hume app or cloud scores, coaching and reports are not stored on the band and are not included.',
    data,
  };
}
