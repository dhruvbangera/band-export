import { STREAMS, BATTERY, VERSION, START, CONTINUE, request, stripEnd, split, identity, toHex, buildExport, chatLink } from './band.js?v=4';

// Full UUID strings, because Bluefy rejects the short numeric form.
const uuid = short => `0000${short}-0000-1000-8000-00805f9b34fb`;
const SERVICE = uuid('fff0'), WRITE = uuid('fff6'), NOTIFY = uuid('fff7');
const PEOPLE = ['Dad', 'Mom']; // storage keys: renaming them would orphan saved records
const NAMES = { Dad: 'Vii', Mom: 'Dee' };
const $ = id => document.getElementById(id);
const say = text => { $('status').textContent = text; };

// ---- storage: one table of raw records, plus a small status entry per person ----
const db = await new Promise((resolve, reject) => {
  const r = indexedDB.open('band-export', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('records', { keyPath: 'key' }).createIndex('person', 'person');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const load = person => new Promise((resolve, reject) => {
  const r = db.transaction('records').objectStore('records').index('person').getAll(person);
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
// Resolves with the number of new records, only after the transaction is durable.
const save = rows => new Promise((resolve, reject) => {
  let added = 0;
  const tx = db.transaction('records', 'readwrite');
  const store = tx.objectStore('records');
  for (const row of rows) {
    const r = store.getKey(row.key);
    r.onsuccess = () => { if (r.result === undefined) { added++; store.put(row); } };
  }
  tx.oncomplete = () => resolve(added);
  tx.onerror = tx.onabort = () => reject(tx.error);
});
const info = person => JSON.parse(localStorage.getItem(person) ?? '{}');
const setInfo = (person, value) => localStorage.setItem(person, JSON.stringify(value));

// ---- Bluetooth ----
async function sync(person) {
  if (!navigator.bluetooth) throw new Error('This browser has no Bluetooth. On iPhone, open this page in the Bluefy app.');
  const known = info(person);
  say('Choosing the band…');
  const device = await navigator.bluetooth.requestDevice({
    filters: [known.band ? { name: known.band } : { namePrefix: 'Hume Band' }],
    optionalServices: [SERVICE],
  });
  const owner = PEOPLE.find(p => p !== person && info(p).band === device.name);
  if (owner) throw new Error(`${device.name} is ${NAMES[owner]}'s band. Nothing was read.`);
  if (known.band && known.band !== device.name) throw new Error(`${NAMES[person]}'s band is ${known.band}, not ${device.name}. Nothing was read.`);
  if (!known.band && !confirm(`Is "${device.name}" ${NAMES[person]}'s band? It will be remembered.`)) return 'Cancelled.';

  setInfo(person, { ...known, band: device.name }); // before reading, so a failed first sync cannot mix bands
  say('Connecting…');
  const queue = [];
  let wake = () => {};
  const next = ms => new Promise(resolve => {
    if (queue.length) return resolve(queue.shift());
    const timer = setTimeout(() => { wake = () => {}; resolve(null); }, ms);
    wake = () => { clearTimeout(timer); wake = () => {}; resolve(queue.shift()); };
  });
  try {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    const writer = await service.getCharacteristic(WRITE);
    const notifier = await service.getCharacteristic(NOTIFY);
    notifier.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value;
      queue.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice());
      wake();
    });
    await notifier.startNotifications();
    const send = (op, mode) => {
      const f = request(op, mode);
      return writer.writeValueWithoutResponse ? writer.writeValueWithoutResponse(f) : writer.writeValue(f);
    };
    const ask = async op => {
      await send(op);
      for (let p; (p = await next(3000));) if (p[0] === op) return p;
      return null;
    };

    const version = await ask(VERSION);
    const battery = await ask(BATTERY);
    const incomplete = [];
    let added = 0;
    for (const [stream, { op }] of Object.entries(STREAMS)) {
      say(`Reading ${stream}…`);
      queue.length = 0;
      const rows = [];
      const fetched = Date.now();
      let done = false, whole = true, packets = 0;
      await send(op, START);
      while (!done && Date.now() - fetched < 45000) {
        const packet = await next(1500);
        if (!packet) { await send(op, CONTINUE); continue; }
        if (packet[0] !== op) continue;
        const end = stripEnd(packet, op);
        done = end.done;
        const { records, ok } = split(stream, end.data);
        whole &&= ok;
        for (const r of records) rows.push({ key: `${person}|${stream}|${identity(stream, r)}`, person, stream, hex: toHex(r), fetched });
        if (!done && ++packets % 50 === 0) await send(op, CONTINUE);
      }
      added += await save(rows);
      if (!done || !whole) incomplete.push(stream);
    }
    setInfo(person, {
      band: device.name,
      lastSync: new Date().toISOString(),
      firmware: version && version.slice(1, 5).join('.'),
      incomplete,
    });
    return `${NAMES[person]}: ${added} new records${battery ? `, battery ${battery[1]}%` : ''}.` +
      (incomplete.length ? ` Incomplete: ${incomplete.join(', ')}. Please sync again.` : ' Complete.');
  } finally {
    device.gatt.disconnect();
  }
}

// ---- files ----
const PROMPT = 'Write my premium weekly health report from the attached band data. ' +
  'Follow "analysis_instructions" inside the file exactly, including its headings and tables, and run code over every row. ' +
  'I already have the free Hume app, so do not repeat metrics, scores or summaries it shows me. ' +
  'If no file is attached yet, ask me to attach it.';

function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// Opens the share sheet. Returns false if this browser cannot share the file.
async function share(file, text) {
  const data = text ? { files: [file], text } : { files: [file] };
  if (!navigator.canShare?.(data)) return false;
  try { await navigator.share(data); return true; }
  catch (e) { if (e.name === 'AbortError') throw new Error('Sharing was cancelled.'); return false; }
}
const jsonFile = (name, content) => new File([JSON.stringify(content)], name, { type: 'application/json' });
const today = () => new Date().toLocaleDateString('en-CA');

async function shareFile(person) {
  // Copied first, while the tap still counts, in case ChatGPT takes the file but drops the text.
  navigator.clipboard?.writeText(PROMPT).catch(() => {});
  const rows = await load(person);
  if (!rows.length) throw new Error(`No data for ${NAMES[person]} yet. Sync first.`);
  const file = jsonFile(`${NAMES[person].toLowerCase()}_health_${today()}.json`, buildExport(NAMES[person], rows, info(person)));
  if (await share(file, PROMPT)) return 'Sent. If the prompt is missing in ChatGPT, paste it: it is already copied.';
  download(file);
  return `Saved ${file.name}. Attach it in ChatGPT and paste the prompt, which is copied.`;
}
async function backup() {
  const records = (await Promise.all(PEOPLE.map(load))).flat();
  const file = jsonFile(`band_backup_${today()}.json`, { format: 'band-backup-1', info: Object.fromEntries(PEOPLE.map(p => [p, info(p)])), records });
  if (!await share(file)) download(file);
  return `Backup ready: ${file.name}`;
}
async function restore(file) {
  const b = JSON.parse(await file.text());
  const valid = b.format === 'band-backup-1' && b.records.every(r => PEOPLE.includes(r.person) && STREAMS[r.stream] && /^([0-9a-f]{2})+$/.test(r.hex));
  if (!valid) throw new Error('That is not a backup file from this app.');
  const added = await save(b.records);
  for (const p of PEOPLE) if (!info(p).band && b.info[p]?.band) setInfo(p, b.info[p]);
  return `Restored ${added} records.`;
}

// ---- screen ----
async function render() {
  for (const person of PEOPLE) {
    const { band, lastSync, incomplete = [] } = info(person);
    const rows = await load(person);
    const count = rows.length;
    // A plain link tapped by the user is what lets iOS open the ChatGPT app.
    const link = $(`${person}-quick`);
    link.hidden = !count;
    if (count) {
      const { url, text } = chatLink(buildExport(NAMES[person], rows, info(person)));
      link.href = url;
      link.onclick = () => { navigator.clipboard?.writeText(text).catch(() => {}); }; // in case the app opens empty
    }
    $(`${person}-info`).textContent = lastSync
      ? `${band}\nLast sync: ${new Date(lastSync).toLocaleString()}\n${count} records${incomplete.length ? `, incomplete: ${incomplete.join(', ')}` : ''}`
      : 'Never synced';
  }
}
async function run(action) {
  document.querySelectorAll('button').forEach(b => { b.disabled = true; });
  say('');
  try { say(await action()); }
  catch (e) { say(e?.name === 'NotFoundError' ? 'No band chosen. Close the Hume app on the phone that uses this band, then try again.' : `Problem${$('status').textContent && ` during "${$('status').textContent}"`}: ${e?.message ?? `Bluetooth error ${JSON.stringify(e)}`}`); }
  document.querySelectorAll('button').forEach(b => { b.disabled = false; });
  await render();
}
for (const person of PEOPLE) {
  $(`${person}-sync`).onclick = () => run(() => sync(person));
  $(`${person}-analyze`).onclick = () => run(() => shareFile(person));
}
$('backup').onclick = () => run(backup);
$('restore').onchange = e => { const [file] = e.target.files; e.target.value = ''; if (file) run(() => restore(file)); };
navigator.storage?.persist?.();
await render();
say('Ready. Version 4.');
