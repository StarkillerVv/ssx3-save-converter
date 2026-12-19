/*
 * Test harness for the Xbox input path of the SSX 3 save editor
 * (converter.js: parseXboxZip, parseDataSsx, getXboxRiders,
 * applyXboxAttributeValues, resealDataSsx).
 *
 * Usage:
 *   node test/xbox-editor.test.mjs /path/to/save.gci [converted zip]
 *
 * The .gci is the tester's Steve GameCube save; the zip defaults to
 * ../ssx3-converted-steve-for-ssx3nx.zip, the published conversion of
 * that same save, so the GameCube and Xbox reads can be compared
 * record for record.
 *
 * Checks:
 *   - The zip parses: the career Data.ssx is found under
 *     UDATA/4541003c/<save id>/, the profile name is read, and the
 *     meta and image entries are listed.
 *   - The attributes read from the Xbox save equal the attributes
 *     read from the GameCube save in all ten records (record 8 is
 *     pinned to the sample's known bytes).
 *   - The slot rule difference is pinned: the GameCube side leaves
 *     the never started record 4 alone (FF name marker), the Xbox
 *     side has no such marker and treats its real, nonzero attribute
 *     block as editable; a record whose Xbox attribute block is all
 *     zero is not editable.
 *   - An unedited Xbox export is byte for byte the input: the
 *     Data.ssx, every other zip entry, and the whole repackaged zip.
 *   - An edited export differs only in the edited records' attribute
 *     blocks, the CRC dword and the signature; it reseals (CRC16
 *     residue zero, signature verifies); the input is never mutated.
 *   - The same holds for a bare Data.ssx.
 *   - Rejections: the Options save (zip and bare Data.ssx), a
 *     truncated Data.ssx, and a zip whose entries are deflated all
 *     fail with clear errors.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { deflateRawSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const C = require('../converter.js');

let failures = 0;
function check(label, cond, detail) {
  const status = cond ? 'PASS' : 'FAIL';
  if (!cond) failures++;
  console.log(`[${status}] ${label}${detail !== undefined ? ' -- ' + detail : ''}`);
}

function hex(bytes) { return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(''); }
function sameBytes(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function throwsWith(fn, needle) {
  try { fn(); } catch (err) { return err.message.includes(needle); }
  return false;
}

const gciPath = process.argv[2];
if (!gciPath) {
  console.error('usage: node test/xbox-editor.test.mjs /path/to/save.gci [converted zip]');
  process.exit(2);
}
const gci = new Uint8Array(readFileSync(gciPath));
const zipPath = process.argv[3] || new URL('../ssx3-converted-steve-for-ssx3nx.zip', import.meta.url).pathname;
const zipBytes = new Uint8Array(readFileSync(zipPath));
console.log('Inputs:', gciPath, '|', zipPath);

const { RECORD_SIZE, RECORD_COUNT, XBOX_ATTRIBUTE_OFFSET } = C.constants;

/* The zip parses and the career Data.ssx is located */
const save = C.parseXboxZip(zipBytes);
check('save folder id is read from the Data.ssx path', save.saveId === '2EC3DF04429A', save.saveId);
check('Data.ssx path is the UDATA career path',
  save.dataSsxPath === 'UDATA/4541003c/2EC3DF04429A/Data.ssx', save.dataSsxPath);
check('profile name is read from Xbox record 0', save.profileName === 'Steve', JSON.stringify(save.profileName));
check('the zip carries the meta and image files alongside Data.ssx',
  ['TitleMeta.xbx', 'TitleImage.xbx', 'SaveMeta.xbx', 'SaveImage.xbx']
    .every(n => save.files.some(f => f.path.endsWith(n))),
  save.files.map(f => f.path).join(', '));
check('no warnings on the converter produced save', save.warnings.length === 0, save.warnings.join(' '));

/* The Xbox record mapping: attributes equal the GameCube reads */
const gcInfo = C.getRiders(gci);
const xbInfo = C.getXboxRiders(save.dataSsx);
let allMatch = true;
for (let r = 0; r < RECORD_COUNT; r++) {
  if (JSON.stringify(gcInfo.riders[r].attributes) !== JSON.stringify(xbInfo.riders[r].attributes)) allMatch = false;
}
check('attributes read from the Xbox save equal the GameCube reads in all ten records', allMatch);
check('Xbox record 8 attributes match the pinned sample bytes (35,35,30,35,35,34,35)',
  JSON.stringify(xbInfo.riders[8].attributes) === JSON.stringify([35, 35, 30, 35, 35, 34, 35]),
  JSON.stringify(xbInfo.riders[8].attributes));

/* Slot rules on both platforms */
check('GameCube side: the never started record 4 is not editable (FF name marker)',
  gcInfo.riders[4].editable === false);
check('Xbox side: record 4 carries a real default attribute block and is editable (no marker exists on Xbox)',
  xbInfo.riders[4].editable === true &&
  JSON.stringify(xbInfo.riders[4].attributes) === JSON.stringify([5, 5, 5, 5, 5, 5, 5]),
  JSON.stringify(xbInfo.riders[4].attributes));
const zeroed = new Uint8Array(save.dataSsx);
for (let i = 0; i < 7; i++) zeroed[2 * RECORD_SIZE + XBOX_ATTRIBUTE_OFFSET + i] = 0;
const zeroedInfo = C.getXboxRiders(C.resealDataSsx(zeroed));
check('Xbox side: a record whose attribute block is all zero is not editable',
  zeroedInfo.riders[2].editable === false);

/* Resealing an untouched save reproduces it exactly */
check('resealDataSsx on the shipped Data.ssx is byte for byte identical',
  sameBytes(C.resealDataSsx(save.dataSsx), save.dataSsx));

/* Unedited Xbox export is byte for byte the input */
const currentValues = xbInfo.riders.map(r => r.editable ? r.attributes.slice() : null);
const unedited = C.applyXboxAttributeValues(save.dataSsx, currentValues);
check('unedited Xbox export: Data.ssx is byte for byte the input Data.ssx',
  sameBytes(unedited.dataSsx, save.dataSsx));
check('unedited Xbox export: every editable record was written with its own values',
  unedited.edited === xbInfo.riders.filter(r => r.editable).length, unedited.edited + ' written');
const repackaged = C.makeZip(C.replaceFileData(save.files, save.dataSsxPath, unedited.dataSsx));
check('unedited Xbox export: the whole repackaged zip is byte for byte the input zip',
  sameBytes(repackaged, zipBytes));

/* Edited Xbox export: only the intended bytes move */
const edits = xbInfo.riders.map(r => r.editable ? r.attributes.slice() : null);
edits[0] = [25, 25, 25, 25, 25, 25, 25];
edits[3][0] = 55;
edits[3][6] = 5;
const before = save.dataSsx.slice();
const edited = C.applyXboxAttributeValues(save.dataSsx, edits);
check('applyXboxAttributeValues never mutates its input', sameBytes(save.dataSsx, before));
check('edited export: record 0 attribute block is 25 x7 at Xbox +0xBEB',
  Array.from(edited.dataSsx.subarray(XBOX_ATTRIBUTE_OFFSET, XBOX_ATTRIBUTE_OFFSET + 7)).every(v => v === 25));
check('edited export: record 3 first attribute byte is 55, last is 5',
  edited.dataSsx[3 * RECORD_SIZE + XBOX_ATTRIBUTE_OFFSET] === 55 &&
  edited.dataSsx[3 * RECORD_SIZE + XBOX_ATTRIBUTE_OFFSET + 6] === 5);
function inEditedBlock(pos) {
  const r = Math.floor(pos / RECORD_SIZE);
  const within = pos - r * RECORD_SIZE;
  return (r === 0 || r === 3) && within >= XBOX_ATTRIBUTE_OFFSET && within < XBOX_ATTRIBUTE_OFFSET + 7;
}
let stray = 0;
for (let i = 0; i < RECORD_SIZE * RECORD_COUNT; i++) {
  if (edited.dataSsx[i] !== save.dataSsx[i] && !inEditedBlock(i)) stray++;
}
check('edited export: no payload byte outside the two edited attribute blocks differs',
  stray === 0, stray + ' stray differing bytes');
let framingDiffs = 0;
for (let i = RECORD_SIZE * RECORD_COUNT; i < 39773; i++) {
  if (edited.dataSsx[i] !== save.dataSsx[i]) framingDiffs++;
}
check('edited export: trailer bytes before the CRC dword are unchanged', framingDiffs === 0);
check('edited export: CRC16 residue over the edited data is zero',
  C.crc16SaveData(edited.dataSsx, 39777) === 0);
check('edited export: signature verifies on the edited output',
  hex(edited.dataSsx.subarray(39777)) === hex(C.hmacSha1(new Uint8Array(16), edited.dataSsx.subarray(0, 39777))));
const editedZip = C.makeZip(C.replaceFileData(save.files, save.dataSsxPath, edited.dataSsx));
const editedSave = C.parseXboxZip(editedZip);
let othersSame = true;
for (const f of editedSave.files) {
  if (f.path === editedSave.dataSsxPath) continue;
  const o = save.files.find(g => g.path === f.path);
  if (!o || !sameBytes(o.data, f.data)) othersSame = false;
}
check('edited export: SaveMeta.xbx, SaveImage.xbx and the title files are carried over unchanged', othersSame);
check('edited export: the repackaged zip parses and shows the edited values',
  JSON.stringify(C.getXboxRiders(editedSave.dataSsx).riders[0].attributes) === JSON.stringify([25, 25, 25, 25, 25, 25, 25]));

/* Bare Data.ssx input follows the same path */
const bareInfo = C.getXboxRiders(save.dataSsx);
check('bare Data.ssx: riders read back with the same values',
  JSON.stringify(bareInfo.riders.map(r => r.attributes)) === JSON.stringify(xbInfo.riders.map(r => r.attributes)));
const bareEdited = C.applyXboxAttributeValues(save.dataSsx, edits);
check('bare Data.ssx: edited export matches the zip path edit byte for byte',
  sameBytes(bareEdited.dataSsx, edited.dataSsx));

/* Rejections */
const optionsZipPath = new URL('../ssx3-converted-steve-options-for-ssx3nx.zip', import.meta.url).pathname;
const optionsZip = new Uint8Array(readFileSync(optionsZipPath));
check('the Options save zip is rejected as not a career save',
  throwsWith(() => C.parseXboxZip(optionsZip), 'Options save'));
const optEntries = C.readZipEntries(optionsZip);
const optData = optEntries.find(e => e.name.endsWith('Data.ssx')).data;
check('a bare Options Data.ssx is rejected with its size named',
  throwsWith(() => C.parseDataSsx(optData), '2,656 bytes'));
check('a truncated Data.ssx is rejected',
  throwsWith(() => C.parseDataSsx(save.dataSsx.subarray(0, 20000)), 'this file is 20000 bytes'));
const corrupted = save.dataSsx.slice();
corrupted[1000] ^= 0xFF;
check('a Data.ssx with a damaged record is rejected on its checksum',
  throwsWith(() => C.parseDataSsx(corrupted), 'checksum'));

/* A deflated zip is refused by the synchronous reader, clearly */
// Build a one entry zip whose Data.ssx is deflated, with the same
// writer shape makeZip uses but method 8 and compressed data.
function deflatedZip(path, data) {
  const name = Array.from(path).map(c => c.charCodeAt(0));
  const comp = new Uint8Array(deflateRawSync(data));
  const crc = C.crc32(data);
  const u16 = v => [v & 0xFF, (v >> 8) & 0xFF];
  const u32 = v => [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF];
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const local = [].concat(u32(0x04034b50), u16(20), u16(0), u16(8), u16(0), u16(dosDate),
    u32(crc), u32(comp.length), u32(data.length), u16(name.length), u16(0), name);
  const central = [].concat(u32(0x02014b50), u16(20), u16(20), u16(0), u16(8), u16(0), u16(dosDate),
    u32(crc), u32(comp.length), u32(data.length), u16(name.length),
    u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), name);
  const eocd = [].concat(u32(0x06054b50), u16(0), u16(0), u16(1), u16(1),
    u32(central.length), u32(local.length + comp.length), u16(0));
  const out = new Uint8Array(local.length + comp.length + central.length + eocd.length);
  out.set(local, 0);
  out.set(comp, local.length);
  out.set(central, local.length + comp.length);
  out.set(eocd, local.length + comp.length + central.length);
  return out;
}
const dz = deflatedZip(save.dataSsxPath, save.dataSsx);
const dzEntries = C.readZipEntries(dz);
check('readZipEntries reports the deflated entry and its method',
  dzEntries.length === 1 && dzEntries[0].method === 8, dzEntries.map(e => e.method).join(','));
check('parseXboxZip refuses deflated entries with a clear message',
  throwsWith(() => C.parseXboxZip(dz), 'compressed'));

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
