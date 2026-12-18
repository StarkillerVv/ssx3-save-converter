/*
 * Test harness for the SSX 3 save converter.
 *
 * Usage:
 *   node test/convert.test.mjs /path/to/save.gci [xbox-sample Data.ssx for comparison]
 *
 * It runs the exact converter code the web page uses (../converter.js),
 * builds the zip, then re-opens the zip and checks the output structure:
 * entry list, Data.ssx size, profile name position, the inserted
 * constant dword, the attribute block, the bit reversal and byte swap
 * anchors, and the generated meta / image files.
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

const { RECORD_SIZE, RECORD_COUNT, ATTRIBUTE_OFFSET } = C.constants;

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

// Trailer and CRC16, per the structure measured from saves written
// by SSX3NX itself and documented in FORMAT.md: 13 trailer bytes at
// 39760 to 39772 (twelve zeros, one 0x04), then the CRC16 over bytes
// 0 to 39772 stored as a little-endian dword at 39773.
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
check('the last 20 bytes are the zero key HMAC-SHA1 of the data (the construction SSX3NX itself uses, proven on its own saves)',
  hex(data.subarray(39777)) === hex(sig));

// The Xbox record is the GameCube record shifted 4 bytes earlier:
// the profile name sits at Xbox +0 (12 usable bytes before the
// constant dword at +12), not at the GameCube offset +4.
check('profile name survives as ASCII at Xbox record 0 +0',
  asciiAt(data, 0, 12) === parsed.profileName.slice(0, 12),
  JSON.stringify(asciiAt(data, 0, 12)));

// Every record the game wrote carries the constant dword 01 00 00 00
// at +12. It has no GameCube source bytes; the transform inserts it.
let constOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  const o = r * RECORD_SIZE + 12;
  if (data[o] === 0x01 && data[o + 1] === 0 && data[o + 2] === 0 && data[o + 3] === 0) constOk++;
}
check('constant dword 01 00 00 00 present at +12 in all 10 records', constOk === RECORD_COUNT, constOk + '/10');

// The 7 byte attribute block (GameCube +0xBEF) is copied byte for
// byte to Xbox +0xBEB. It is not text: 0x37 bytes are maxed
// attributes, not the digit "7".
let attrOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  const s = r * RECORD_SIZE + ATTRIBUTE_OFFSET;
  const o = r * RECORD_SIZE + ATTRIBUTE_OFFSET - 4;
  let same = true;
  for (let i = 0; i < 7; i++) if (data[o + i] !== parsed.records[s + i]) same = false;
  if (same) attrOk++;
}
check('attribute block copied byte for byte to Xbox +0xBEB in all 10 records',
  attrOk === RECORD_COUNT, attrOk + '/10');

// Spot check 1: the bitfield table region (GameCube +296..+640) maps
// each byte by bit reversal at minus 4. Anchor: the first table byte
// of every record, GameCube +0x128 to Xbox +0x124.
function bitReverse(b) {
  let r = 0;
  for (let i = 0; i < 8; i++) { r = (r << 1) | (b & 1); b >>= 1; }
  return r;
}
let bitOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  if (data[r * RECORD_SIZE + 0x124] === bitReverse(parsed.records[r * RECORD_SIZE + 0x128])) bitOk++;
}
check('bitfield table bytes are bit reversed at minus 4 (anchor +0x128 to +0x124)',
  bitOk === RECORD_COUNT, bitOk + '/10');

// Spot check 2: the bulk value region swaps bytes inside each 16 bit
// pair at minus 4. Anchor: the big-endian sequence start at GameCube
// +672 must appear little-endian at Xbox +668.
let swapOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  const s = r * RECORD_SIZE + 672;
  const o = r * RECORD_SIZE + 668;
  if (data[o] === parsed.records[s + 1] && data[o + 1] === parsed.records[s]) swapOk++;
}
check('bulk 16 bit values are byte swapped at minus 4 (anchor +672 to +668)',
  swapOk === RECORD_COUNT, swapOk + '/10');

// Spot check 3: zero regions stay zero (no garbage introduced). Every
// aligned 4 byte word that is all zero in a source record must still
// be all zero in the output record at offset minus 4 (the Xbox shift).
// The word at GameCube +16 is the one exception: it maps onto the
// inserted constant dword at Xbox +12, which is 01 00 00 00 by design.
// This genuinely asserts over the whole payload, and it requires that
// a meaningful number of zero words were actually found and checked.
let zeroWordsChecked = 0;
let zeroWordsOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  for (let w = 4; w + 4 <= RECORD_SIZE; w += 4) {
    if (w === 16) continue;
    const off = r * RECORD_SIZE + w;
    if (parsed.records[off] === 0 && parsed.records[off + 1] === 0 &&
        parsed.records[off + 2] === 0 && parsed.records[off + 3] === 0) {
      zeroWordsChecked++;
      const o = off - 4;
      if (data[o] === 0 && data[o + 1] === 0 && data[o + 2] === 0 && data[o + 3] === 0) zeroWordsOk++;
    }
  }
}
check('zero regions stay zero in the transform (at minus 4)', zeroWordsChecked > 1000 && zeroWordsOk === zeroWordsChecked,
  zeroWordsOk + '/' + zeroWordsChecked + ' all-zero source words still zero in the output');

// The long zero run: GameCube records are zero from +3122 to +3575,
// and the game written Xbox records are zero from +3118 on. Wherever
// the source run is zero, the output run at minus 4 must be zero too.
let runChecked = 0;
let runOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  let srcZero = true;
  for (let i = 3122; i < 3575; i++) if (parsed.records[r * RECORD_SIZE + i] !== 0) srcZero = false;
  if (!srcZero) continue;
  runChecked++;
  let outZero = true;
  // The span maps from GameCube +3122..+3574. The tail counter block
  // starts at GameCube +3572 (the crash diagnosis of 2026-12-18
  // settled that; the first version of the transform placed the tail
  // at +3575). Its first dword is swap32 to Xbox +3568..+3572, so
  // Xbox +3568 holds GameCube +3575, the counter dword's low byte,
  // which is not part of the zero run and is excluded here. Xbox
  // +3569..+3571 hold GameCube +3574..+3572, which the source scan
  // above does cover, so they are checked.
  for (let i = 3118; i < 3568; i++) if (data[r * RECORD_SIZE + i] !== 0) outZero = false;
  if (data[r * RECORD_SIZE + 3569] !== 0) outZero = false;
  if (data[r * RECORD_SIZE + 3570] !== 0) outZero = false;
  if (data[r * RECORD_SIZE + 3571] !== 0) outZero = false;
  if (outZero) runOk++;
}
check('the zero run maps to Xbox +3118 in every record whose source run is zero',
  runChecked > 0 && runOk === runChecked, runOk + '/' + runChecked + ' records');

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

/*
 * The max rider attributes option. Off must be the plain conversion;
 * on may differ only in the 7 attribute bytes of treated records
 * (plus the CRC dword and signature, which reseal the edit). The
 * slot rule mirrors converter.js: a record is treated when it
 * carries a real attribute block, meaning its name field does not
 * start with the FF FF FF FF unused marker and its attribute block
 * is not all zero.
 */
const plainAgain = C.buildXboxSave(gci, { maxAttributes: false });
const plainData2 = plainAgain.files.find(f => f.path === saveDir + 'Data.ssx').data;
check('option off: output is byte-identical to the plain conversion',
  plainData2.length === data.length && plainData2.every((b, i) => b === data[i]));

const maxed = C.buildXboxSave(gci, { maxAttributes: true });
const maxData = maxed.files.find(f => f.path === saveDir + 'Data.ssx').data;
check('max attributes: folder id and save name are unchanged',
  maxed.saveId === result.saveId && maxed.saveName === result.saveName);
check('max attributes: Data.ssx size is unchanged', maxData.length === data.length);

function recordTreated(r) {
  const s = r * RECORD_SIZE;
  if (parsed.records[s + 4] === 0xFF && parsed.records[s + 5] === 0xFF &&
      parsed.records[s + 6] === 0xFF && parsed.records[s + 7] === 0xFF) return false;
  for (let i = 0; i < 7; i++) if (parsed.records[s + ATTRIBUTE_OFFSET + i] !== 0) return true;
  return false;
}
let treatedCount = 0, treatedOk = 0, skippedOk = 0;
for (let r = 0; r < RECORD_COUNT; r++) {
  const o = r * RECORD_SIZE + ATTRIBUTE_OFFSET - 4; // Xbox attribute offset
  if (recordTreated(r)) {
    treatedCount++;
    let all = true;
    for (let i = 0; i < 7; i++) if (maxData[o + i] !== 0x37) all = false;
    if (all) treatedOk++;
  } else {
    let same = true;
    for (let i = 0; i < 7; i++) if (maxData[o + i] !== data[o + i]) same = false;
    if (same) skippedOk++;
  }
}
check('max attributes: every treated record shows 0x37 x7 at Xbox +0xBEB',
  treatedCount > 0 && treatedOk === treatedCount, treatedOk + '/' + treatedCount + ' treated');
check('max attributes: skipped records keep their original attribute bytes',
  skippedOk === RECORD_COUNT - treatedCount, skippedOk + '/' + (RECORD_COUNT - treatedCount) + ' skipped');
check('max attributes: reported treated count matches the slot rule',
  maxed.attributesMaxed === treatedCount, maxed.attributesMaxed + ' reported, ' + treatedCount + ' expected');

let strayDiffs = 0;
for (let i = 0; i < RECORD_SIZE * RECORD_COUNT; i++) {
  if (maxData[i] === data[i]) continue;
  const r = Math.floor(i / RECORD_SIZE);
  const within = i - r * RECORD_SIZE;
  const inBlock = within >= ATTRIBUTE_OFFSET - 4 && within < ATTRIBUTE_OFFSET - 4 + 7;
  if (!inBlock || !recordTreated(r)) strayDiffs++;
}
check('max attributes: no payload byte outside the treated attribute blocks differs',
  strayDiffs === 0, strayDiffs + ' stray differing bytes');
check('max attributes: trailer byte 39772 is still 0x04', maxData[39772] === 0x04);
check('max attributes: CRC16 residue over the maxed data is zero',
  C.crc16SaveData(maxData, 39777) === 0);
check('max attributes: signature verifies on the maxed output',
  hex(maxData.subarray(39777)) === hex(C.hmacSha1(new Uint8Array(16), maxData.subarray(0, 39777))));

let otherFilesSame = true;
for (const f of maxed.files) {
  if (f.path === saveDir + 'Data.ssx') continue;
  const off = result.files.find(g => g.path === f.path);
  if (!off || off.data.length !== f.data.length || !off.data.every((b, i) => b === f.data[i])) otherFilesSame = false;
}
check('max attributes: every other file in the save is unchanged', otherFilesSame);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
