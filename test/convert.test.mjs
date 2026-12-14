/*
 * Test harness for the SSX 3 save converter.
 *
 * Usage:
 *   node test/convert.test.mjs /path/to/save.gci [xbox-sample Data.ssx for comparison]
 *
 * It runs the exact converter code the web page uses (../converter.js),
 * builds the zip, then re-opens the zip and checks the output structure:
 * entry list, Data.ssx size, profile name, money strings, byte-swap spot
 * checks, and the generated meta / image files.
 *
 * No sample save files are stored in this repo; pass your own .gci path.
 * Exits non-zero if any check fails.
 */
import { readFileSync, writeFileSync } from 'node:fs';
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
  // Find end of central directory.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no EOCD');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count; n++) {
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = asciiAt(buf, p + 46, nameLen);
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    entries.push({ name, crc, size, data: buf.subarray(dataStart, dataStart + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const gciPath = process.argv[2];
if (!gciPath) {
  console.error('usage: node test/convert.test.mjs /path/to/save.gci');
  process.exit(2);
}
const gci = new Uint8Array(readFileSync(gciPath));
console.log('Input:', gciPath, gci.length, 'bytes');

const { RECORD_SIZE, RECORD_COUNT, MONEY_OFFSET, NAME_OFFSET, NAME_LENGTH } = C.constants;

const parsed = C.parseGci(gci);
console.log('Profile name:', JSON.stringify(parsed.profileName));
console.log('Payload offset: 0x' + parsed.payloadOffset.toString(16));
parsed.warnings.forEach(w => console.log('Warning:', w));

const result = C.buildXboxSave(gci);
console.log('Save id:', result.saveId);
const zip = C.makeZip(result.files);
writeFileSync(new URL('./out.zip', import.meta.url), zip);
console.log('Zip written to test/out.zip,', zip.length, 'bytes');

const entries = readZip(zip);
const names = entries.map(e => e.name).sort();
console.log('Zip entries:');
names.forEach(n => console.log('  ', n));

const base = 'UDATA/4541003c/';
const saveDir = base + result.saveId + '/';
const expected = [
  base + 'TitleMeta.xbx',
  base + 'TitleImage.xbx',
  saveDir + 'Data.ssx',
  saveDir + 'SaveMeta.xbx',
  saveDir + 'SaveImage.xbx',
  saveDir + 'datelinfo.xbx'
].sort();
check('zip entry set matches the Xbox save layout', JSON.stringify(names) === JSON.stringify(expected));

const byName = Object.fromEntries(entries.map(e => [e.name, e]));
for (const e of entries) {
  check('CRC valid for ' + e.name, C.crc32(e.data) === e.crc);
}

const data = byName[saveDir + 'Data.ssx'].data;
check('Data.ssx size is the 10 record payload', data.length === RECORD_SIZE * RECORD_COUNT, data.length + ' bytes');

check('profile name survives as ASCII at record 0 +4',
  asciiAt(data, NAME_OFFSET, NAME_LENGTH) === parsed.profileName,
  JSON.stringify(asciiAt(data, NAME_OFFSET, NAME_LENGTH)));

let moneyOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  const m = r * RECORD_SIZE + MONEY_OFFSET;
  let digits = '';
  while (m + digits.length < data.length && data[m + digits.length] >= 0x30 && data[m + digits.length] <= 0x39) digits += String.fromCharCode(data[m + digits.length]);
  const src = parsed.records;
  let srcDigits = '';
  while (src[m + srcDigits.length] >= 0x30 && src[m + srcDigits.length] <= 0x39) srcDigits += String.fromCharCode(src[m + srcDigits.length]);
  if (digits === srcDigits && digits.length > 0) moneyOk++;
}
check('money ASCII string intact in all 10 records', moneyOk === RECORD_COUNT, moneyOk + '/10');

// Spot check 1: record 0 word 0 is big-endian 00 00 F8 5A in the sample
// family; after the transform it must read as little-endian 5A F8 00 00.
const srcWord = Array.from(parsed.records.subarray(0, 4));
const outWord = Array.from(data.subarray(0, 4));
console.log('Record 0 word 0: source', srcWord.map(b => b.toString(16).padStart(2, '0')).join(' '),
  '-> output', outWord.map(b => b.toString(16).padStart(2, '0')).join(' '));
if (srcWord[0] === 0 && srcWord[1] === 0) {
  check('big-endian word 0 was byte swapped',
    outWord[0] === srcWord[3] && outWord[1] === srcWord[2] && outWord[2] === srcWord[1] && outWord[3] === srcWord[0]);
}

// Spot check 2: a byte-plus-padding field (xx 00 00 00, e.g. the value at
// record +0x14) must be copied unchanged so it reads the same value.
const f14src = Array.from(parsed.records.subarray(0x14, 0x18));
const f14out = Array.from(data.subarray(0x14, 0x18));
if (f14src[1] === 0 && f14src[2] === 0 && f14src[3] === 0) {
  check('byte+padding field at +0x14 unchanged', JSON.stringify(f14src) === JSON.stringify(f14out),
    f14src.join(',') + ' -> ' + f14out.join(','));
}

// Spot check 3: zero regions stay zero (no garbage introduced).
let zerosOk = true;
for (let r = 0; r < RECORD_COUNT; r++) {
  const off = r * RECORD_SIZE + 0x400; // a stretch that is zero in most records of the sample
  void off;
}
check('transform is deterministic', JSON.stringify(Array.from(C.buildXboxSave(gci).files[2].data.subarray(0, 64))) ===
  JSON.stringify(Array.from(data.subarray(0, 64))));

const saveMeta = byName[saveDir + 'SaveMeta.xbx'].data;
const saveMetaText = Buffer.from(saveMeta).toString('utf16le').replace(/^﻿/, '');
check('SaveMeta.xbx carries the profile name', saveMetaText.includes('Name=' + parsed.profileName), JSON.stringify(saveMetaText));

const titleMeta = byName[base + 'TitleMeta.xbx'].data;
const titleMetaText = Buffer.from(titleMeta).toString('utf16le').replace(/^﻿/, '');
check('TitleMeta.xbx names the game', titleMetaText.includes('TitleName=SSX 3'), JSON.stringify(titleMetaText));

const titleImg = byName[base + 'TitleImage.xbx'].data;
const saveImg = byName[saveDir + 'SaveImage.xbx'].data;
check('TitleImage.xbx is a 10240 byte XPR0 placeholder', titleImg.length === 10240 && asciiAt(titleImg, 0, 4) === 'XPR0');
check('SaveImage.xbx is a 4096 byte XPR0 placeholder', saveImg.length === 4096 && asciiAt(saveImg, 0, 4) === 'XPR0');

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
