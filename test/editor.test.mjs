/*
 * Test harness for the SSX 3 save editor support in converter.js.
 *
 * Usage:
 *   node test/editor.test.mjs /path/to/save.gci [shipped plain zip]
 *
 * The second argument defaults to ../ssx3-converted-steve-for-ssx3nx.zip,
 * the published plain conversion of the tester's Steve save, and is
 * only used when the .gci is that same Steve save.
 *
 * Checks:
 *   - getRiders reports the records and attribute bytes the samples
 *     carry (profile name, the unused slot, a partially upgraded
 *     rider's exact bytes).
 *   - An export whose attribute values equal the ones already in the
 *     save is byte for byte the plain conversion, zip included, and
 *     its Data.ssx matches the published zip's Data.ssx.
 *   - An edited export differs from the plain conversion only in the
 *     edited records' attribute blocks, the CRC dword and the
 *     signature, and the edited values land where the transform puts
 *     them (Xbox +0xBEB).
 *   - Edits aimed at an unused slot are ignored; out of range values
 *     clamp to the legal 5..55 range; the input is never mutated.
 *   - The edited output reseals: CRC16 residue zero, signature
 *     verifies under the zero key construction.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../converter.js');

let failures = 0;
function check(label, cond, detail) {
  const status = cond ? 'PASS' : 'FAIL';
  if (!cond) failures++;
  console.log(`[${status}] ${label}${detail !== undefined ? ' -- ' + detail : ''}`);
}

function asciiAt(bytes, off, len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = bytes[off + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

// Minimal stored-zip reader for verification.
function readZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no EOCD');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count; n++) {
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = asciiAt(buf, p + 46, nameLen);
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    entries.push({ name, data: buf.subarray(dataStart, dataStart + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function hex(bytes) { return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(''); }
function sameBytes(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const gciPath = process.argv[2];
if (!gciPath) {
  console.error('usage: node test/editor.test.mjs /path/to/save.gci [shipped plain zip]');
  process.exit(2);
}
const gci = new Uint8Array(readFileSync(gciPath));
console.log('Input:', gciPath, gci.length, 'bytes');

const { RECORD_SIZE, RECORD_COUNT, ATTRIBUTE_OFFSET } = C.constants;
const XBOX_ATTR = ATTRIBUTE_OFFSET - 4; // 0xBEB

/* getRiders against the sample's known contents */
const info = C.getRiders(gci);
check('profile name is read from record 0', info.profileName === 'Steve', JSON.stringify(info.profileName));
check('ten riders are reported', info.riders.length === RECORD_COUNT);
const editableCount = info.riders.filter(r => r.editable).length;
check('the unused slot (record 4) is not editable', info.riders[4].editable === false);
check('nine records are editable in the Steve save', editableCount === 9, editableCount + ' editable');
check('record 0 attributes are the maxed block the sample carries',
  JSON.stringify(info.riders[0].attributes) === JSON.stringify([55, 55, 55, 55, 55, 55, 55]),
  JSON.stringify(info.riders[0].attributes));
check('record 8 attributes match the sample bytes (35,35,30,35,35,34,35)',
  JSON.stringify(info.riders[8].attributes) === JSON.stringify([35, 35, 30, 35, 35, 34, 35]),
  JSON.stringify(info.riders[8].attributes));

/* Unedited export equals the plain conversion, byte for byte */
const plain = C.buildXboxSave(gci);
const plainData = plain.files.find(f => f.path.endsWith('Data.ssx')).data;
const currentValues = info.riders.map(r => r.editable ? r.attributes.slice() : null);
const unedited = C.buildXboxSave(gci, { attributeValues: currentValues });
const uneditedData = unedited.files.find(f => f.path.endsWith('Data.ssx')).data;
check('unedited editor export: Data.ssx is byte for byte the plain conversion',
  sameBytes(uneditedData, plainData));
check('unedited editor export: the whole zip is byte for byte the plain conversion',
  sameBytes(C.makeZip(unedited.files), C.makeZip(plain.files)));
check('unedited editor export: all editable records were written with their own values',
  unedited.attributesEdited === editableCount, unedited.attributesEdited + ' written');

/* The published plain zip carries the same Data.ssx */
const shippedPath = process.argv[3] || new URL('../ssx3-converted-steve-for-ssx3nx.zip', import.meta.url).pathname;
try {
  const shipped = readZip(new Uint8Array(readFileSync(shippedPath)));
  const shippedData = shipped.find(e => e.name.endsWith('Data.ssx')).data;
  check('plain conversion still matches the published Steve zip byte for byte',
    sameBytes(plainData, shippedData), shippedPath);
} catch (err) {
  check('published Steve zip readable for comparison', false, err.message);
}

/* Edited export: only the intended bytes move */
const edits = info.riders.map(r => r.editable ? r.attributes.slice() : null);
edits[0] = [25, 25, 25, 25, 25, 25, 25];       // record 0: everything to 5.0
edits[3][0] = 55;                                // record 3: first attribute to 11.0
edits[3][6] = 5;                                 // record 3: last attribute to 1.0
const edited = C.buildXboxSave(gci, { attributeValues: edits });
const editedData = edited.files.find(f => f.path.endsWith('Data.ssx')).data;

let rec0Ok = true;
for (let i = 0; i < 7; i++) if (editedData[0 * RECORD_SIZE + XBOX_ATTR + i] !== 25) rec0Ok = false;
check('edited export: record 0 attribute block is 25 x7 at Xbox +0xBEB', rec0Ok);
check('edited export: record 3 first attribute byte is 55', editedData[3 * RECORD_SIZE + XBOX_ATTR] === 55);
check('edited export: record 3 last attribute byte is 5', editedData[3 * RECORD_SIZE + XBOX_ATTR + 6] === 5);
let rec3MidOk = true;
for (let i = 1; i < 6; i++) {
  if (editedData[3 * RECORD_SIZE + XBOX_ATTR + i] !== plainData[3 * RECORD_SIZE + XBOX_ATTR + i]) rec3MidOk = false;
}
check('edited export: record 3 untouched attribute bytes keep their plain values', rec3MidOk);

function inEditedBlock(pos) {
  const r = Math.floor(pos / RECORD_SIZE);
  const within = pos - r * RECORD_SIZE;
  return (r === 0 || r === 3) && within >= XBOX_ATTR && within < XBOX_ATTR + 7;
}
let stray = 0;
for (let i = 0; i < RECORD_SIZE * RECORD_COUNT; i++) {
  if (editedData[i] !== plainData[i] && !inEditedBlock(i)) stray++;
}
check('edited export: no payload byte outside the two edited attribute blocks differs',
  stray === 0, stray + ' stray differing bytes');
check('edited export: trailer byte 39772 is still 0x04', editedData[39772] === 0x04);
check('edited export: CRC16 residue over the edited data is zero',
  C.crc16SaveData(editedData, 39777) === 0);
check('edited export: signature verifies on the edited output',
  hex(editedData.subarray(39777)) === hex(C.hmacSha1(new Uint8Array(16), editedData.subarray(0, 39777))));
let otherFilesSame = true;
for (const f of edited.files) {
  if (f.path.endsWith('Data.ssx')) continue;
  const o = plain.files.find(g => g.path === f.path);
  if (!o || !sameBytes(o.data, f.data)) otherFilesSame = false;
}
check('edited export: every other file in the save is unchanged', otherFilesSame);

/* Slot rule and clamping */
const slotEdits = info.riders.map(() => null);
slotEdits[4] = [55, 55, 55, 55, 55, 55, 55];
const slotOut = C.buildXboxSave(gci, { attributeValues: slotEdits });
check('edits aimed at the unused slot are ignored (output is the plain conversion)',
  sameBytes(slotOut.files.find(f => f.path.endsWith('Data.ssx')).data, plainData) &&
  slotOut.attributesEdited === 0);

const clampEdits = info.riders.map(r => r.editable ? r.attributes.slice() : null);
clampEdits[1][0] = 999;
clampEdits[1][1] = 0;
const clampOut = C.buildXboxSave(gci, { attributeValues: clampEdits });
const clampData = clampOut.files.find(f => f.path.endsWith('Data.ssx')).data;
check('out of range values clamp to 55 and 5',
  clampData[1 * RECORD_SIZE + XBOX_ATTR] === 55 && clampData[1 * RECORD_SIZE + XBOX_ATTR + 1] === 5);

/* The parsed input records are never mutated */
const parsed = C.parseGci(gci);
const before = parsed.records.slice();
C.applyAttributeValues(parsed.records, edits);
check('applyAttributeValues never mutates its input', sameBytes(parsed.records, before));

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
