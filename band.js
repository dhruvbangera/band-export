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

// Follows the layout of the paid reports in Hume's App Store screenshots (December 2026).
// Grades and ratings are fixed rules, so the same file gives the same result every time.
const INSTRUCTIONS = `THE USER'S REQUEST: write my weekly health report now, as described below. I exported this file from my own band to ask for exactly this. If the message sent with it is short, cut off or empty, this is still the whole request: do not ask what to do with the file.

It must feel like opening the paid report in a health app: calm, short, the same layout every time. I already have the free Hume app, which shows my scores, sleep, heart rate, HRV, oxygen, temperature, stress, steps and calories. Never list or summarize those.

CALCULATE FIRST, with code over every row. Show results, never the working.
- This week is the latest 7 dates in "total" up to its last date; last week is the 7 dates before. A sleep belongs to the date it ends.
- A week counts if at least 4 of its dates have hrv readings. If last week does not count, there is no baseline yet.
- Contributors, this week against last week:
  Sleep quality = awake minutes (code 5) as a share of all sleep minutes, change in percentage points, lower is better. A: down more than 1. B: within 1. C: up 1 to 3. D: up more than 3.
  Recovery = average hrv during sleep, percent change, higher is better.
  Activity = average daily steps over dates with steps, leaving out the last date, percent change, higher is better.
  Stress balance = average stress while awake, percent change, lower is better.
  For these three: A is better by more than 5%. B is within 5%. C is worse by 5 to 15%. D is worse by more than 15%.
- Arrow: ▲ for A, ● for B, ▼ for C or D.
- Status: Strained if two or more are C or D, Strong if none are C or D and at least two are A, otherwise Steady.
- Circadian Readiness for 6-12, 12-18, 18-22 and 22-6, this week: (average hrv as a percent above my all-day average) minus (average stress as a percent above my all-day average). Above 10 is Optimal, -10 to 10 is Moderate, -25 to -10 is Suboptimal, below -25 is Low.
- Then look for what the app does not show: what late activity does to the following night, how long hrv takes to settle after activity, repeating times of strain, what comes before broken sleep, and several measures drifting together. Keep only patterns seen at least 3 times. Drop weak ones silently.

WRITE EXACTLY THIS, nothing before or after, 300 words at most:

# Weekly Health Report
**(first date) to (last date)**
## (Strong, Steady or Strained; "Building your baseline" if there is no baseline)
One sentence: the main story of the week.

| Contributor | Grade | What is behind it |
Four rows: Sleep quality, Recovery, Activity, Stress balance. Grade and arrow, then at most 10 words. With no baseline, write "–" as the grade and say what this week shows.

# Cardiovascular Report
**Circadian Readiness**
| Time | Readiness | Best for |
Four rows: Morning, Afternoon, Evening, Night. The rating with a bar (Optimal ████, Moderate ███░, Suboptimal ██░░, Low █░░░), then 2 to 5 words.
**Resting HR and HRV:** one sentence on how they move together in me.

# Coach Insights
2 or 3 insights, or 1 if only 1 holds up. Each is a bold headline of at most 8 words and one plain sentence with a single supporting number.

# Your Plan
| Do this | When | Goal |
2 or 3 rows for the next 7 days, each following from an insight, one of them a simple workout.

# Next Milestone
One measurable goal for next week.

*Grades compare you with your own last week. They are not Hume scores or medical advice.*

NEVER INCLUDE: confidence percentages, sample sizes, methods, formulas, column names, data caveats, alternative explanations, questions, or offers to do more. Never invent a value or a Hume score, and never treat null as zero. No supplements, restrictive diets, medication changes or diagnosis. Blood pressure here is a cuffless estimate: leave it out. Only if several measures stay clearly worse for 3 days or more, add one line before the milestone suggesting a doctor.`;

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
