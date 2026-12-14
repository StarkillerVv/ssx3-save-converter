/*
 * SSX 3 save converter core: GameCube (.gci) -> Xbox (UDATA folder).
 *
 * Works in the browser (window.SSX3Converter) and in Node (module.exports)
 * so the exact same code that runs on the page is what the test harness runs.
 *
 * EXPERIMENTAL. The transform below is a structure-guided heuristic built
 * from two sample saves (one GameCube, one Xbox). It has NOT been verified
 * against a save actually produced by the Xbox game. See FORMAT.md for what
 * is proven, what is inferred, and what is unknown.
 *
 * No em dashes in this file by project rule; plain hyphens only.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SSX3Converter = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Constants, all verified against the sample files (see FORMAT.md).  *
   * ------------------------------------------------------------------ */

  // A .gci file is a 0x40 byte header followed by the memory card file's
  // content (0x10000 bytes for SSX 3).
  var GCI_HEADER_SIZE = 0x40;

  // Inside the file content, the first ~0x4840 bytes are the memory card
  // banner / icon / comment region. The save data itself (the content of
  // the card file "game1.ssx") starts at file offset 0x4880 in the sample.
  // parseGci() verifies this offset with anchor checks and falls back to a
  // scan if the anchors are not there.
  var PAYLOAD_OFFSET = 0x4880;

  // The save data is an array of fixed size rider records.
  var RECORD_SIZE = 3976; // 0xF88
  var RECORD_COUNT = 10;

  // Field offsets inside one rider record (GameCube layout).
  var NAME_OFFSET = 4;    // 16 byte ASCII field, zero padded
  var NAME_LENGTH = 16;
  var MONEY_OFFSET = 0xBEF; // money stored as an ASCII digit string

  // Xbox title id for SSX 3 (from the sample's UDATA folder name).
  var TITLE_ID = '4541003c';

  /* ------------------------------------------------------------------ *
   * Small helpers                                                       *
   * ------------------------------------------------------------------ */

  function asciiAt(bytes, off, len) {
    var s = '';
    for (var i = 0; i < len; i++) {
      var c = bytes[off + i];
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  function isDigit(c) { return c >= 0x30 && c <= 0x39; }
  function isPrintable(c) { return c >= 0x20 && c <= 0x7E; }

  // FNV-1a 32 bit, used only to derive a stable save folder id.
  function fnv1a(bytes) {
    var h = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = (h * 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function hex32(n) {
    var s = (n >>> 0).toString(16).toUpperCase();
    while (s.length < 8) s = '0' + s;
    return s;
  }

  /* ------------------------------------------------------------------ *
   * GCI parsing                                                         *
   * ------------------------------------------------------------------ */

  // Check that the record array starting at file offset `off` looks like
  // SSX 3 rider records: every record should carry an ASCII digit string
  // (the money) at +MONEY_OFFSET. Returns how many records pass.
  function anchorScore(bytes, off) {
    var ok = 0;
    for (var r = 0; r < RECORD_COUNT; r++) {
      var m = off + r * RECORD_SIZE + MONEY_OFFSET;
      if (m + 1 >= bytes.length) break;
      // At least the first two money bytes should be ASCII digits.
      if (isDigit(bytes[m]) && isDigit(bytes[m + 1])) ok++;
    }
    return ok;
  }

  function findPayloadOffset(bytes) {
    if (anchorScore(bytes, PAYLOAD_OFFSET) >= 8) return PAYLOAD_OFFSET;
    // Fallback: scan plausible offsets (the graphics region size is fixed
    // by the game's card file layout, but do not hard fail if a dumping
    // tool shifted things). Offsets are tried on 0x20 boundaries.
    var best = -1, bestScore = 0;
    for (var off = GCI_HEADER_SIZE; off + RECORD_SIZE * RECORD_COUNT <= bytes.length; off += 0x20) {
      var s = anchorScore(bytes, off);
      if (s > bestScore) { bestScore = s; best = off; }
    }
    if (bestScore >= 8) return best;
    return -1;
  }

  /*
   * Parse and validate a .gci file.
   * Returns { profileName, payloadOffset, records } where records is a
   * Uint8Array of RECORD_COUNT * RECORD_SIZE bytes (the raw GameCube save
   * data, still big-endian flavoured).
   * Throws an Error with a human readable message on validation failure.
   */
  function parseGci(input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length < GCI_HEADER_SIZE + RECORD_SIZE * RECORD_COUNT) {
      throw new Error('File is too small to be an SSX 3 GameCube save (' + bytes.length + ' bytes).');
    }
    // Game code at 0x00: "GXB" + region letter, maker code "69" (EA) at 0x04.
    var gameCode = asciiAt(bytes, 0, 4);
    var maker = asciiAt(bytes, 4, 2);
    if (gameCode.slice(0, 3) !== 'GXB' || maker !== '69') {
      throw new Error('Not an SSX 3 GameCube save: game code is "' + gameCode + '", maker "' + maker + '" (expected GXB?, 69).');
    }
    var warnings = [];
    if (gameCode[3] !== 'E') {
      warnings.push('Game code ' + gameCode + ' is not the North America release (GXBE). ' +
        'The conversion was developed against the North America GameCube save and the PAL Xbox game; other regions are untested.');
    }
    // Internal card file name at 0x08, 32 bytes.
    var internalName = asciiAt(bytes, 8, 32);
    if (!/^game[12]\.ssx$/.test(internalName)) {
      throw new Error('Unexpected internal file name "' + internalName + '" (expected game1.ssx). This does not look like an SSX 3 save file.');
    }
    if (internalName !== 'game1.ssx') {
      warnings.push('Internal name is ' + internalName + ', not game1.ssx. Only game1.ssx has been tested.');
    }

    var off = findPayloadOffset(bytes);
    if (off < 0) {
      throw new Error('Could not locate the SSX 3 rider records in this file (money anchors not found). The file may be corrupt or not an SSX 3 save.');
    }
    if (off !== PAYLOAD_OFFSET) {
      warnings.push('Save data found at offset 0x' + off.toString(16) + ' instead of the usual 0x' + PAYLOAD_OFFSET.toString(16) + '.');
    }

    var records = bytes.slice(off, off + RECORD_SIZE * RECORD_COUNT);
    var profileName = asciiAt(records, NAME_OFFSET, NAME_LENGTH) || 'PLAYER 1';
    return { profileName: profileName, payloadOffset: off, records: records, warnings: warnings };
  }

  /* ------------------------------------------------------------------ *
   * The endianness transform                                            *
   * ------------------------------------------------------------------ *
   * One GameCube rider record mixes several kinds of fields:
   *   - big-endian 32 bit values (e.g. record word 0: 00 00 F8 5A)
   *   - big-endian 16 bit pairs (fields stored as XX XX 00 00)
   *   - single bytes followed by zero padding (e.g. 64 00 00 00 = 100,
   *     which already reads correctly as a little-endian dword)
   *   - ASCII strings (profile name, the money digit string)
   *   - packed bitfields whose internal layout cannot be proven from
   *     the available samples
   *
   * transformRecord() protects the byte ranges that hold text:
   *   - the fixed 16 byte profile name field at +4,
   *   - the money digit string at +0xBEF,
   *   - any other run of >= 4 printable characters that starts right
   *     after a zero byte (a plausible C string; this start condition
   *     keeps a stray printable byte at the end of a binary word, like
   *     the 0x5A in the record's first dword, from being mistaken for
   *     the start of the name string that follows it).
   * It then walks the record in aligned 4 byte words and classifies
   * each word that does not touch protected text:
   *   1. A word that touches a detected ASCII string is copied as is.
   *   2. 00 00 00 00 and FF FF FF FF are the same in both byte orders.
   *   3. 00 00 xx xx is a big-endian value: reverse all 4 bytes.
   *   4. xx 00 00 00 is a byte field plus padding: copy as is (it reads
   *      as the same value little-endian).
   *   5. xx xx 00 00 is treated as two big-endian 16 bit values: swap
   *      the bytes inside each half.
   *   6. Anything else is treated as one big-endian 32 bit word (a
   *      packed bitfield or float bits): reverse all 4 bytes.
   * Rules 5 and 6 are heuristics. They are the most plausible reading of
   * the sample data, not proven facts. See FORMAT.md.
   */
  function transformRecord(rec) {
    var out = new Uint8Array(rec.length);

    // Mark the byte ranges that hold text; text must survive byte for
    // byte. See the comment block above for the three rules.
    var inString = new Uint8Array(rec.length);
    var p;
    // Rule 1: the profile name field.
    for (p = NAME_OFFSET; p < NAME_OFFSET + NAME_LENGTH && p < rec.length; p++) inString[p] = 1;
    // Rule 2: the money digit string.
    for (p = MONEY_OFFSET; p < rec.length && isDigit(rec[p]); p++) inString[p] = 1;
    // Rule 3: other plausible C strings.
    var i = 0;
    while (i < rec.length) {
      if (isPrintable(rec[i])) {
        var j = i;
        while (j < rec.length && isPrintable(rec[j])) j++;
        var startsClean = (i === 0) || rec[i - 1] === 0;
        if (j - i >= 4 && startsClean) {
          for (var k = i; k < j; k++) inString[k] = 1;
        }
        i = j;
      } else {
        i++;
      }
    }


    for (var w = 0; w + 4 <= rec.length; w += 4) {
      var a = rec[w], b = rec[w + 1], c = rec[w + 2], d = rec[w + 3];
      var touchesString = inString[w] || inString[w + 1] || inString[w + 2] || inString[w + 3];
      if (touchesString) {
        out[w] = a; out[w + 1] = b; out[w + 2] = c; out[w + 3] = d;
      } else if ((a === 0 && b === 0 && c === 0 && d === 0) ||
                 (a === 0xFF && b === 0xFF && c === 0xFF && d === 0xFF)) {
        out[w] = a; out[w + 1] = b; out[w + 2] = c; out[w + 3] = d;
      } else if (a === 0 && b === 0) {
        // Big-endian 32 bit (or a big-endian 16 bit in the low half).
        out[w] = d; out[w + 1] = c; out[w + 2] = b; out[w + 3] = a;
      } else if (b === 0 && c === 0 && d === 0) {
        // Byte field plus zero padding: identical in little-endian.
        out[w] = a; out[w + 1] = b; out[w + 2] = c; out[w + 3] = d;
      } else if (c === 0 && d === 0) {
        // Two big-endian 16 bit values.
        out[w] = b; out[w + 1] = a; out[w + 2] = d; out[w + 3] = c;
      } else {
        // Packed 32 bit word: reverse.
        out[w] = d; out[w + 1] = c; out[w + 2] = b; out[w + 3] = a;
      }
    }
    // RECORD_SIZE is divisible by 4 (3976 = 4 * 994), so there is no tail.
    return out;
  }

  function transformRecords(records) {
    var out = new Uint8Array(records.length);
    for (var r = 0; r < RECORD_COUNT; r++) {
      var rec = records.subarray(r * RECORD_SIZE, (r + 1) * RECORD_SIZE);
      out.set(transformRecord(rec), r * RECORD_SIZE);
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Xbox packaging                                                      *
   * ------------------------------------------------------------------ */

  // .xbx meta files are UTF-16LE text with a byte order mark.
  function utf16leWithBom(text) {
    var out = new Uint8Array(2 + text.length * 2);
    out[0] = 0xFF; out[1] = 0xFE;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      out[2 + i * 2] = code & 0xFF;
      out[2 + i * 2 + 1] = (code >> 8) & 0xFF;
    }
    return out;
  }

  function asciiBytes(text) {
    var out = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7F;
    return out;
  }

  /*
   * Generate a placeholder XPR0 image file of the given total size.
   * The header layout mirrors the one in real SSX 3 saves (magic "XPR0",
   * total size at offset 4, 0x800 at offset 8, 01 00 04 00 at offset 12);
   * the texture data itself is left blank (black). These are generated
   * placeholders, NOT copies of the game's icon art. If a loader dislikes
   * them, they can be deleted; the save data does not depend on them.
   */
  function makeXpr0(totalSize) {
    var out = new Uint8Array(totalSize);
    out[0] = 0x58; out[1] = 0x50; out[2] = 0x52; out[3] = 0x30; // "XPR0"
    out[4] = totalSize & 0xFF;
    out[5] = (totalSize >> 8) & 0xFF;
    out[6] = (totalSize >> 16) & 0xFF;
    out[7] = (totalSize >> 24) & 0xFF;
    out[8] = 0x00; out[9] = 0x08; out[10] = 0x00; out[11] = 0x00; // 0x800
    out[12] = 0x01; out[13] = 0x00; out[14] = 0x04; out[15] = 0x00;
    return out;
  }

  // The Xbox names a save folder with a 12 character hex id derived from
  // the save. The exact derivation the console uses is not reproduced
  // here; this builds a stable id from the profile name and the save
  // contents so repeated conversions of the same save agree.
  function deriveSaveId(profileName, records) {
    var h1 = fnv1a(asciiBytes(profileName));
    var h2 = fnv1a(records);
    return (hex32(h1) + hex32(h2)).slice(0, 12);
  }

  /*
   * Convert a .gci file's bytes into the list of files that make up an
   * Xbox UDATA save, mirroring the layout of a real SSX 3 Xbox save:
   *
   *   UDATA/4541003c/TitleMeta.xbx
   *   UDATA/4541003c/TitleImage.xbx
   *   UDATA/4541003c/<save id>/Data.ssx
   *   UDATA/4541003c/<save id>/SaveMeta.xbx
   *   UDATA/4541003c/<save id>/SaveImage.xbx
   *   UDATA/4541003c/<save id>/datelinfo.xbx
   *
   * Returns { files: [{path, data}], profileName, saveId, warnings }.
   */
  function buildXboxSave(input) {
    var parsed = parseGci(input);
    var dataSsx = transformRecords(parsed.records);
    var saveId = deriveSaveId(parsed.profileName, parsed.records);
    var base = 'UDATA/' + TITLE_ID + '/';
    var saveDir = base + saveId + '/';

    var datelinfo =
      'Savename=' + parsed.profileName.replace(/ /g, '%20') + '\r\n' +
      'Description=Converted%20from%20a%20GameCube%20save%20by%20ssx3-save-converter\r\n' +
      'Date=\r\n' +
      'Creator=ssx3-save-converter\r\n' +
      'CreatorEmail=\r\n';

    var files = [
      { path: base + 'TitleMeta.xbx', data: utf16leWithBom('TitleName=SSX 3\r\n') },
      { path: base + 'TitleImage.xbx', data: makeXpr0(10240) },
      { path: saveDir + 'Data.ssx', data: dataSsx },
      { path: saveDir + 'SaveMeta.xbx', data: utf16leWithBom('Name=' + parsed.profileName + '\r\n') },
      { path: saveDir + 'SaveImage.xbx', data: makeXpr0(4096) },
      { path: saveDir + 'datelinfo.xbx', data: asciiBytes(datelinfo) }
    ];
    return {
      files: files,
      profileName: parsed.profileName,
      saveId: saveId,
      warnings: parsed.warnings
    };
  }

  /* ------------------------------------------------------------------ *
   * Minimal ZIP writer (stored entries, no compression)                 *
   * ------------------------------------------------------------------ */

  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Int32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        CRC_TABLE[n] = c;
      }
    }
    var crc = -1;
    for (var i = 0; i < bytes.length; i++) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
    }
    return (crc ^ -1) >>> 0;
  }

  function makeZip(files) {
    // Fixed DOS date (2026-01-01) so output is deterministic.
    var dosTime = 0, dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
    var chunks = [];
    var central = [];
    var offset = 0;

    function u16(v) { return [v & 0xFF, (v >> 8) & 0xFF]; }
    function u32(v) { return [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF]; }
    function push(arr) { var b = new Uint8Array(arr); chunks.push(b); offset += b.length; }

    files.forEach(function (f) {
      var name = asciiBytes(f.path);
      var crc = crc32(f.data);
      var size = f.data.length;
      var localOffset = offset;
      push([].concat(
        u32(0x04034b50), u16(20), u16(0), u16(0), u16(dosTime), u16(dosDate),
        u32(crc), u32(size), u32(size), u16(name.length), u16(0)
      ));
      push(name);
      chunks.push(f.data); offset += f.data.length;
      central.push({ name: name, crc: crc, size: size, offset: localOffset });
    });

    var centralStart = offset;
    central.forEach(function (e) {
      push([].concat(
        u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(dosTime), u16(dosDate),
        u32(e.crc), u32(e.size), u32(e.size), u16(e.name.length),
        u16(0), u16(0), u16(0), u16(0), u32(0), u32(e.offset)
      ));
      push(e.name);
    });
    var centralSize = offset - centralStart;
    push([].concat(
      u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length),
      u32(centralSize), u32(centralStart), u16(0)
    ));

    var total = 0;
    chunks.forEach(function (c) { total += c.length; });
    var out = new Uint8Array(total);
    var pos = 0;
    chunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }

  /* ------------------------------------------------------------------ */

  return {
    parseGci: parseGci,
    transformRecord: transformRecord,
    transformRecords: transformRecords,
    buildXboxSave: buildXboxSave,
    makeZip: makeZip,
    crc32: crc32,
    constants: {
      GCI_HEADER_SIZE: GCI_HEADER_SIZE,
      PAYLOAD_OFFSET: PAYLOAD_OFFSET,
      RECORD_SIZE: RECORD_SIZE,
      RECORD_COUNT: RECORD_COUNT,
      NAME_OFFSET: NAME_OFFSET,
      NAME_LENGTH: NAME_LENGTH,
      MONEY_OFFSET: MONEY_OFFSET,
      TITLE_ID: TITLE_ID
    }
  };
});
