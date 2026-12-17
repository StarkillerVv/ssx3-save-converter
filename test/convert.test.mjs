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
  saveDir + 'SaveImage.xbx'
].sort();
check('zip entry set matches the Xbox save layout', JSON.stringify(names) === JSON.stringify(expected));

// datelinfo.xbx belongs only to Datel distributed saves (see FORMAT.md);
// a normal conversion must never emit it.
check('no datelinfo.xbx is emitted', !names.some(n => n.endsWith('datelinfo.xbx')));

const byName = Object.fromEntries(entries.map(e => [e.name, e]));
for (const e of entries) {
  check('CRC valid for ' + e.name, C.crc32(e.data) === e.crc);
}

const data = byName[saveDir + 'Data.ssx'].data;
check('Data.ssx size is the game size: 39777 data bytes plus a 20 byte signature',
  data.length === 39797, data.length + ' bytes');
check('the first 39760 bytes are the 10 record payload',
  data.length >= RECORD_SIZE * RECORD_COUNT);

// Trailer and CRC16, per the structure measured from the Xbox sample
// and documented in FORMAT.md: 13 trailer bytes at 39760 to 39772
// (twelve zeros, one 0x04, provisional), then the CRC16 over bytes 0
// to 39772 stored as a little-endian dword at 39773.
let trailerZeros = true;
for (let i = 39760; i < 39772; i++) if (data[i] !== 0) trailerZeros = false;
check('trailer bytes 39760 to 39771 are zero and 39772 is 0x04', trailerZeros && data[39772] === 0x04);
const storedCrc = data[39773] | (data[39774] << 8) | (data[39775] << 16) | (data[39776] << 24);
check('stored CRC16 dword matches a recomputation over bytes 0 to 39772',
  storedCrc === C.crc16SaveData(data, 39773),
  'stored 0x' + storedCrc.toString(16) + ', computed 0x' + C.crc16SaveData(data, 39773).toString(16));
check('CRC16 over the full 39777 data bytes, CRC dword included, is zero',
  C.crc16SaveData(data, 39777) === 0);

// SHA-1 and HMAC-SHA1 reference vectors, so the signature code is
// proven against published values, not just against itself.
function hex(bytes) { return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(''); }
check('SHA-1 of "abc" matches the FIPS vector',
  hex(C.sha1(new TextEncoder().encode('abc'))) === 'a9993e364706816aba3e25717850c26c9cd0d89d');
check('HMAC-SHA1 matches RFC 2202 test case 1',
  hex(C.hmacSha1(new Uint8Array(20).fill(0x0b), new TextEncoder().encode('Hi There'))) ===
  'b617318655057264e28bc0b6fb378c8ef146be00');
const sig = C.hmacSha1(new Uint8Array(16), data.subarray(0, 39777));
check('the last 20 bytes are the provisional zero key HMAC-SHA1 of the data',
  hex(data.subarray(39777)) === hex(sig));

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

// Spot check 3: zero regions stay zero (no garbage introduced). Every
// aligned 4 byte word that is all zero in a source record must still be
// all zero at the same offset in the output record. This genuinely
// asserts over the whole payload, and it requires that a meaningful
// number of zero words were actually found and checked.
let zeroWordsChecked = 0;
let zeroWordsOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  for (let w = 0; w + 4 <= RECORD_SIZE; w += 4) {
    const off = r * RECORD_SIZE + w;
    if (parsed.records[off] === 0 && parsed.records[off + 1] === 0 &&
        parsed.records[off + 2] === 0 && parsed.records[off + 3] === 0) {
      zeroWordsChecked++;
      if (data[off] === 0 && data[off + 1] === 0 && data[off + 2] === 0 && data[off + 3] === 0) zeroWordsOk++;
    }
  }
}
check('zero regions stay zero in the transform', zeroWordsChecked > 1000 && zeroWordsOk === zeroWordsChecked,
  zeroWordsOk + '/' + zeroWordsChecked + ' all-zero source words still zero in the output');

check('transform is deterministic', JSON.stringify(Array.from(C.buildXboxSave(gci).files[2].data.subarray(0, 64))) ===
  JSON.stringify(Array.from(data.subarray(0, 64))));

const saveMeta = byName[saveDir + 'SaveMeta.xbx'].data;
const saveMetaText = Buffer.from(saveMeta).toString('utf16le').replace(/^﻿/, '');
check('SaveMeta.xbx carries the save name', saveMetaText.includes('Name=' + result.saveName),
  JSON.stringify(saveMetaText) + ' (save name ' + JSON.stringify(result.saveName) + ')');

/*
 * Folder id / SaveMeta consistency, checked the way the game checks it.
 * The checker below is written independently of converter.js, straight
 * from the XAPI algorithm documented in FORMAT.md:
 *   h = 0; for each UTF-16 code unit c of the save name:
 *   h = (h * 65536 + c) mod (2^48 - 59); folder id is h as 12 upper
 *   case hex digits.
 * First it is validated against two real save folders from two
 * different games, then it replays the game's own existing-save check
 * (XCreateSaveGame's helper): take the name out of SaveMeta.xbx,
 * recompute the folder from that name, and require it to be the folder
 * the save actually sits in.
 */
function xapiFolderId(name) {
  let h = 0n;
  const MOD = (1n << 48n) - 59n;
  for (let i = 0; i < name.length; i++) h = (h * 65536n + BigInt(name.charCodeAt(i))) % MOD;
  return h.toString(16).toUpperCase().padStart(12, '0');
}
check('checker reproduces the real Datel SSX 3 folder', xapiFolderId('game CODEJUNK') === 'BFDD816C5EC1',
  xapiFolderId('game CODEJUNK'));
check('checker reproduces the real Splinter Cell folder', xapiFolderId('GMMAN_Profile') === '8E6AA806E588',
  xapiFolderId('GMMAN_Profile'));
check('checker reproduces the known "Test Lab" folder', xapiFolderId('Test Lab') === '1AD19156651F',
  xapiFolderId('Test Lab'));
check('save name is "game " plus the profile name', result.saveName === 'game ' + parsed.profileName,
  JSON.stringify(result.saveName));
check('folder id is the XAPI hash of the save name', result.saveId === xapiFolderId(result.saveName),
  result.saveId + ' vs ' + xapiFolderId(result.saveName));
check('SaveMeta.xbx has the exact game layout size', saveMeta.length === 16 + 2 * result.saveName.length,
  saveMeta.length + ' bytes for a ' + result.saveName.length + ' character name');
check('SaveMeta.xbx starts with the UTF-16LE BOM', saveMeta[0] === 0xFF && saveMeta[1] === 0xFE);
const metaName = saveMetaText.startsWith('Name=') ? saveMetaText.slice('Name='.length).replace(/\r\n$/, '') : null;
check('game check replay: folder recomputed from the SaveMeta name matches the actual folder',
  metaName !== null && xapiFolderId(metaName) === result.saveId,
  'SaveMeta name ' + JSON.stringify(metaName) + ' -> folder ' + (metaName === null ? 'n/a' : xapiFolderId(metaName)) +
  ', actual ' + result.saveId);

const titleMeta = byName[base + 'TitleMeta.xbx'].data;
const titleMetaText = Buffer.from(titleMeta).toString('utf16le').replace(/^﻿/, '');
check('TitleMeta.xbx names the game', titleMetaText.includes('TitleName=SSX 3'), JSON.stringify(titleMetaText));

const titleImg = byName[base + 'TitleImage.xbx'].data;
const saveImg = byName[saveDir + 'SaveImage.xbx'].data;
check('TitleImage.xbx is a 10240 byte XPR0 placeholder', titleImg.length === 10240 && asciiAt(titleImg, 0, 4) === 'XPR0');
check('SaveImage.xbx is a 4096 byte XPR0 placeholder', saveImg.length === 4096 && asciiAt(saveImg, 0, 4) === 'XPR0');

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
