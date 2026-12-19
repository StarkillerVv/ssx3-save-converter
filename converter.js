/*
 * SSX 3 save converter core: GameCube (.gci) -> Xbox (UDATA folder).
 *
 * Works in the browser (window.SSX3Converter) and in Node (module.exports)
 * so the exact same code that runs on the page is what the test harness runs.
 *
 * Hardware tested, confirmed in game on 2026-12-19 (career save
 * loads, attributes, lodge items, money and all peaks intact;
 * options save records carry over). The framing (folder id, meta
 * files, sizes, trailer, CRC16, HMAC-SHA1 signature) is verified
 * against saves written by SSX3NX itself, supplied by a field
 * tester on 2026-12-17.
 *
 * Transform history: the first version of the record transform was
 * load tested on hardware on 2026-12-18 and CRASHED the game at the
 * "checking hard disk" step. The save was found and listed, but the
 * game died parsing the records: 32 bit fields that the GameCube
 * stores big-endian and the Xbox stores little-endian had been copied
 * or swapped only inside each 16 bit half, so the game read values in
 * the millions where genuine saves carry small numbers. The transform
 * below is the corrected version (full 32 bit reversal where the
 * samples prove it; see FORMAT.md for the per region verdicts and the
 * items still open). A second fix on 2026-12-19 corrected the peak
 * progress block (entries 86 and 87 of the bitfield array, the bit
 * reversed field and the BE32 counter after it); the tester confirmed
 * the same day that all peaks are unlocked and playable.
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
  // The 7 byte rider attribute block (one byte per attribute, stored as
  // attribute x 5, so 0x37 = 55 = attribute 11.0, the maximum). An early
  // reading of the samples mistook a maxed block ("7777777") for an
  // ASCII money string; it is not text, and the Datel "max money" save
  // is a maxed attribute save. See FORMAT.md.
  var ATTRIBUTE_OFFSET = 0xBEF;
  var MONEY_OFFSET = ATTRIBUTE_OFFSET; // legacy name, kept for callers
  var ATTRIBUTE_MAX_BYTE = 0x37; // 55 = attribute 11.0, the maximum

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

  /*
   * The Xbox XAPI save folder id for a save name, exactly as
   * XCreateSaveGame computes it (verified against the SSX3NX
   * save_repair.c notes and reproduced bit for bit against two real
   * save folders from two different games; see FORMAT.md):
   *
   *   h = 0
   *   for each UTF-16 code unit c of the save name, in order, with no
   *   terminator and no length prefix:
   *     h = (h * 65536 + c) mod (2^48 - 59)
   *   folder id = h as exactly 12 upper case hex digits, zero padded
   *
   * The accumulator reaches 2^64 before the reduction, past the exact
   * integer range of a JS number, so this uses BigInt.
   */
  var SAVE_ID_MODULUS = (1n << 48n) - 59n;
  function xapiSaveId(saveName) {
    var h = 0n;
    for (var i = 0; i < saveName.length; i++) {
      h = (h * 65536n + BigInt(saveName.charCodeAt(i))) % SAVE_ID_MODULUS;
    }
    var s = h.toString(16).toUpperCase();
    while (s.length < 12) s = '0' + s;
    return s;
  }

  /* ------------------------------------------------------------------ *
   * GCI parsing                                                         *
   * ------------------------------------------------------------------ */

  // Check that the record array starting at file offset `off` looks like
  // SSX 3 rider records: every record carries the 7 byte attribute block
  // at +ATTRIBUTE_OFFSET, whose bytes are either all the same value (a
  // rider with equal attributes, 0x05 x7 at the 1.0 default, 0x37 x7
  // maxed) or all ASCII digits (the coincidence that 0x37 is "7").
  // Returns how many records pass.
  function anchorScore(bytes, off) {
    var ok = 0;
    for (var r = 0; r < RECORD_COUNT; r++) {
      var m = off + r * RECORD_SIZE + ATTRIBUTE_OFFSET;
      if (m + 7 > bytes.length) break;
      var allSame = true, allDigits = true;
      for (var i = 1; i < 7; i++) if (bytes[m + i] !== bytes[m]) allSame = false;
      for (var j = 0; j < 7; j++) if (!isDigit(bytes[m + j])) allDigits = false;
      if (allSame || allDigits) ok++;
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
   * The record transform                                                *
   * ------------------------------------------------------------------ *
   * Measured against a save written by SSX3NX itself (a fresh profile,
   * supplied 2026-12-17) and the tester's GameCube save of the same
   * profile, the Xbox record is the GameCube record shifted 4 bytes
   * earlier, with a region specific byte treatment. The GameCube
   * record's leading dword (record +0..+4) has no Xbox counterpart and
   * is dropped; everything else sits at GameCube offset minus 4. The
   * regions, in GameCube offsets:
   *
   *   +4..+16     profile name, first 12 bytes, copied. (The Xbox name
   *               field is +0..+12; see the constant dword below. A
   *               GameCube name longer than 12 characters loses its
   *               last bytes; no sample has one.)
   *   +12 (Xbox)  the dword 01 00 00 00, present in all 10 records of
   *               the save SSX3NX itself wrote. A genuine Datel Xbox
   *               save carries 00 00 00 00 in all 10 records instead,
   *               so the value is not a universal constant of the
   *               format; the converter writes the value the target
   *               port itself writes. What it means (version, type,
   *               used flag) is not known.
   *   +20..+296   23 event entries of 12 bytes (three dwords each).
   *               The first dword of each entry is copied. The third
   *               dword is a 32 bit value, big-endian on GameCube and
   *               little-endian on Xbox, so it is fully reversed
   *               (swap32), proven against the progressed Datel Xbox
   *               save. The second dword is swap32 for the entries
   *               listed in EVENT_SWAP32_DWORD2 below (proven for most,
   *               family evidence for entries 1, 3 and 6) and copied
   *               for the remaining entries, whose packed layout no
   *               transform settles yet; those stay OPEN. The first
   *               version of this converter copied all three dwords,
   *               which is part of what crashed the game on load.
   *   +296..+652  per byte bit reversal. PROVEN: the bitfield array
   *               of dwords of the form (value byte, 0, 0, 0) whose
   *               value bytes map by bit reversal (0x48 to 0x12, 0xC0
   *               to 0x03), pattern positions identical in all 10
   *               record pairs. The array has 88 entries, not 86: it
   *               runs to +648, and the dword at +648..+652 is a
   *               per byte bit reversed field as well (the unplayed
   *               GameCube bytes 03 FF F0 00 map to C0 FF 0F 00, the
   *               exact bytes the port itself writes, and a played
   *               GameCube record maps byte for byte onto the played
   *               Datel record). The first two versions stopped the
   *               bit reversal at +640 and swap16'd the rest, which
   *               zeroed the value bytes of entries 86 and 87 in
   *               every record; those entries carry progress in the
   *               heavily played record. Fixed 2026-12-19.
   *   +652..+656  a 32 bit counter, swap32. PROVEN by byte form:
   *               00 00 00 xx in all 20 GameCube records, xx 00 00 00
   *               in all 20 Xbox records; the value is 17 in unplayed
   *               records and rises to at most 21 with play. The
   *               first two versions swap16'd it, so the game read
   *               the value times 65,536. Fixed 2026-12-19.
   *   +656..+2768 bytes swapped inside each 16 bit pair. PROVEN:
   *               big-endian 16 bit values become little-endian;
   *               byte match 0.965 to 1.000 against the port records
   *               across three sub ranges with independent anchors.
   *               One exception: the field at +668..+672 is a 32 bit
   *               value (about 500 in every sample, on both platforms)
   *               and is swap32. The first version applied swap16 to
   *               it, and the game read about 33 million instead;
   *               that field alone, wrong in all 10 records, is a
   *               prime suspect for the 2026-12-18 load crash.
   *   +2768..+2772 copied, +2772..+2784 swap32. This hybrid scored
   *               best against the pooled default records of the
   *               Datel, port and PS2 samples; support is moderate,
   *               not definitive.
   *   +2784..+2992 a grid of 26 entries of 8 bytes (an earlier reading
   *               mistook part of it for 12 byte inventory slots). Per
   *               entry: the first 2 bytes are copied, the next 2 are
   *               swapped inside the pair, the last 4 are a 32 bit
   *               value and are swap32. An empty entry is the marker
   *               00 FF followed by six zero bytes on both platforms;
   *               swap16, which the first version applied to the whole
   *               span, flips that marker to FF 00.
   *   +2992..+3016 six counter dwords, swap32.
   *   +3016..+3062 copied. PROVEN by the near default record pair:
   *               byte identical at minus 4, where swap16 scores 0.400
   *               on the same bytes. This span includes the 7 byte
   *               attribute block at +3055 (Xbox +3051). (The copy
   *               span starts at +3016, not +3020 as the first
   *               version had it; +3016..+3020 belongs to the copy,
   *               not to the counters.)
   *   +3062..+3122 ten entries of 6 bytes: the first 2 bytes (a tag)
   *               copied, the last 4 bytes (two big-endian 16 bit
   *               values) swapped pairwise. PROVEN token by token
   *               against the port records; a blanket swap16 of the
   *               region mismatches exactly the tag bytes.
   *   +3122..+3572 bytes swapped inside each 16 bit pair. This span
   *               is zero on both platforms in every sample (identity
   *               under any treatment).
   *   +3572..+3660 the tail counter block: 22 dwords, swap32. It
   *               carries the money pair (GameCube +3620 and +3644,
   *               Xbox +3616 and +3640). The Datel Xbox save confirms
   *               20 of the 22 dwords in family. The first version
   *               applied swap16 here, so money read in the billions.
   *   +3660..+3788 16 pairs of 8 bytes: the first dword of each pair
   *               is copied, the second is swap32 (proven for 14 of
   *               the 16; the pairs at +3776 and +3784 are candidate
   *               level).
   *   +3788..+3976 bytes swapped inside each 16 bit pair. OPEN: dense
   *               packed data with no proven scalar fields in any
   *               sample; swap16 is kept as a flagged placeholder.
   *               Two anchors inside it are proven copied, not
   *               swapped, by the played Datel record: the head dword
   *               at +3860..+3864, of the form (value, 0, 0, 0) on
   *               both platforms, and the byte pair at +3896..+3898
   *               (60 C3 in the same order at the same offset on both
   *               platforms). Those two spots are copied since
   *               2026-12-19; the rest of the blob stays swap16.
   *
   * The last 4 bytes of the Xbox record (+3972..+3976) have no
   * GameCube source (the GameCube record's bytes end at Xbox +3972)
   * and are zero, matching both samples.
   *
   * An unused GameCube slot marks its name field with FF FF FF FF;
   * the game written Xbox records carry zeros in the name field of
   * unused slots instead, so that marker is translated to zeros.
   */

  var BIT_REVERSE = (function () {
    var table = new Uint8Array(256);
    for (var i = 0; i < 256; i++) {
      var v = i, r = 0;
      for (var b = 0; b < 8; b++) { r = (r << 1) | (v & 1); v >>= 1; }
      table[i] = r;
    }
    return table;
  })();

  function swap16Range(rec, out, start, end) {
    for (var i = start; i + 1 < end; i += 2) {
      out[i - 4] = rec[i + 1];
      out[i - 3] = rec[i];
    }
  }

  // Full 32 bit reversal: a big-endian dword becomes little-endian.
  // Ranges are GameCube offsets; output lands at offset minus 4.
  function swap32Range(rec, out, start, end) {
    for (var i = start; i + 3 < end; i += 4) {
      out[i - 4] = rec[i + 3];
      out[i - 3] = rec[i + 2];
      out[i - 2] = rec[i + 1];
      out[i - 1] = rec[i];
    }
  }

  // The event entries (+20..+296, 23 entries of 12 bytes) whose
  // second dword is swap32. Proven against the Datel Xbox save for
  // entries 8, 9, 10, 11, 12, 13, 17, 18, 19, 20 and 21; entries 1, 3
  // and 6 rest on family evidence. The second dword of every other
  // entry is packed data no transform settles yet and is copied.
  var EVENT_SWAP32_DWORD2 = {
    1: true, 3: true, 6: true, 8: true, 9: true, 10: true, 11: true,
    12: true, 13: true, 17: true, 18: true, 19: true, 20: true, 21: true
  };

  function transformRecord(rec) {
    var out = new Uint8Array(RECORD_SIZE);
    var i, e, base;

    // Head: name, GameCube +4..+16 to Xbox +0..+12, copied.
    var unusedMarker = rec[4] === 0xFF && rec[5] === 0xFF && rec[6] === 0xFF && rec[7] === 0xFF;
    if (!unusedMarker) {
      for (i = 0; i < 12; i++) out[i] = rec[4 + i];
    }
    // Xbox +12..+16: the inserted constant dword 01 00 00 00.
    out[12] = 0x01;

    // +20..+296: 23 event entries of 12 bytes. First dword copied,
    // second dword swap32 for the listed entries and copied for the
    // rest, third dword swap32.
    for (e = 0; e < 23; e++) {
      base = 20 + 12 * e;
      out.set(rec.subarray(base, base + 4), base - 4);
      if (EVENT_SWAP32_DWORD2[e]) swap32Range(rec, out, base + 4, base + 8);
      else out.set(rec.subarray(base + 4, base + 8), base);
      swap32Range(rec, out, base + 8, base + 12);
    }

    // +296..+652: per byte bit reversal (proven). The bitfield
    // array has 88 entries and runs to +648; the dword at
    // +648..+652 is bit reversed per byte as well.
    for (i = 296; i < 652; i++) out[i - 4] = BIT_REVERSE[rec[i]];

    // +656..+2768: swap16 (proven), with two exceptions: the 32 bit
    // counter at +652..+656 is swap32, and the 32 bit field at
    // +668..+672 is swap32.
    swap16Range(rec, out, 656, 2768);
    swap32Range(rec, out, 652, 656);
    swap32Range(rec, out, 668, 672);

    // +2768..+2772 copied, +2772..+2784 swap32 (the contested
    // hybrid; moderate support, see the block comment).
    out.set(rec.subarray(2768, 2772), 2764);
    swap32Range(rec, out, 2772, 2784);

    // +2784..+2992: the grid of 26 entries of 8 bytes. Per entry:
    // 2 bytes copied, 2 bytes swap16, 4 bytes swap32.
    for (e = 0; e < 26; e++) {
      base = 2784 + 8 * e;
      out[base - 4] = rec[base];
      out[base - 3] = rec[base + 1];
      out[base - 2] = rec[base + 3];
      out[base - 1] = rec[base + 2];
      swap32Range(rec, out, base + 4, base + 8);
    }

    // +2992..+3016: six counter dwords, swap32.
    swap32Range(rec, out, 2992, 3016);

    // +3016..+3062 copied (proven; includes the attribute block).
    out.set(rec.subarray(3016, 3062), 3012);

    // +3062..+3122: ten 6 byte entries, tag copied, values swap16.
    for (e = 3062; e < 3122; e += 6) {
      out[e - 4] = rec[e];
      out[e - 3] = rec[e + 1];
      out[e - 2] = rec[e + 3];
      out[e - 1] = rec[e + 2];
      out[e] = rec[e + 5];
      out[e + 1] = rec[e + 4];
    }

    // +3122..+3572: swap16 (zero in every sample).
    swap16Range(rec, out, 3122, 3572);

    // +3572..+3660: the tail counter block, 22 dwords, swap32.
    swap32Range(rec, out, 3572, 3660);

    // +3660..+3788: 16 pairs of 8 bytes, first dword copied,
    // second dword swap32.
    for (e = 0; e < 16; e++) {
      base = 3660 + 8 * e;
      out.set(rec.subarray(base, base + 4), base - 4);
      swap32Range(rec, out, base + 4, base + 8);
    }

    // +3788..+3976: swap16 (open, flagged placeholder), except the
    // two Datel proven copy anchors: the head dword at +3860..+3864
    // and the byte pair at +3896..+3898.
    swap16Range(rec, out, 3788, 3976);
    out.set(rec.subarray(3860, 3864), 3856);
    out.set(rec.subarray(3896, 3898), 3892);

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
   * Optional edit: max rider attributes                                 *
   * ------------------------------------------------------------------ *
   * The attribute block sits inside the +3016..+3062 span the
   * transform copies byte for byte at minus 4 (GameCube +0xBEF to
   * Xbox +0xBEB), so setting the bytes on the GameCube records before
   * the transform is equivalent to setting them on the Xbox records
   * after it. This applies them on the GameCube side, where the slot
   * detection below reads the GameCube layout.
   *
   * Slot rule: a record is treated when it carries a real attribute
   * block. Two kinds of record are left untouched: unused slots,
   * which mark their name field with FF FF FF FF (the same marker
   * the transform translates to zeros), and records whose attribute
   * block is all zero, which carry no attributes to max. Every
   * treated record gets 0x37 (attribute 11.0, the maximum) in all
   * 7 attribute bytes.
   */

  function recordCarriesAttributes(rec) {
    if (rec[NAME_OFFSET] === 0xFF && rec[NAME_OFFSET + 1] === 0xFF &&
        rec[NAME_OFFSET + 2] === 0xFF && rec[NAME_OFFSET + 3] === 0xFF) {
      return false; // unused slot marker
    }
    for (var i = 0; i < 7; i++) {
      if (rec[ATTRIBUTE_OFFSET + i] !== 0) return true;
    }
    return false; // no attribute block present
  }

  // Returns { records, maxed }: a copy of the records with the
  // attribute blocks maxed, and how many records were treated.
  // The input array is never modified.
  function applyMaxAttributes(records) {
    var out = new Uint8Array(records);
    var maxed = 0;
    for (var r = 0; r < RECORD_COUNT; r++) {
      var rec = out.subarray(r * RECORD_SIZE, (r + 1) * RECORD_SIZE);
      if (!recordCarriesAttributes(rec)) continue;
      for (var i = 0; i < 7; i++) rec[ATTRIBUTE_OFFSET + i] = ATTRIBUTE_MAX_BYTE;
      maxed++;
    }
    return { records: out, maxed: maxed };
  }

  /* ------------------------------------------------------------------ *
   * Save editor support: per rider attribute values                    *
   * ------------------------------------------------------------------ *
   * The editor page reads the 7 attribute bytes of every record and
   * writes chosen values back into the same bytes. The attribute
   * block is the one record field whose layout, legal range and byte
   * treatment are fully proven (see FORMAT.md, "Save edit
   * possibilities"), so it is the only field the editor touches.
   * Money and the progress bitfield stay read only in the samples:
   * their exact fields are not proven, and this code never writes a
   * field it cannot prove.
   *
   * The byte to attribute name order below follows the FAQ listing
   * (Acceleration, Edging, Speed, Spin, Stability, Toughness,
   * Tricks). FORMAT.md records that order as probable, not proven.
   */

  var ATTRIBUTE_NAMES = [
    'Acceleration', 'Edging', 'Speed', 'Spin',
    'Stability', 'Toughness', 'Tricks'
  ];
  var ATTRIBUTE_MIN_BYTE = 5;  // attribute 1.0, the lowest the game stores
  var ATTRIBUTE_STEP = 1;      // one stored unit is 0.2 of an attribute point

  // Parse a career .gci and report each record's attribute state.
  // Returns { profileName, warnings, riders } where riders[r] is
  // { index, editable, attributes } with attributes the 7 stored
  // bytes (attribute x 5). A record is editable under the same slot
  // rule as the max attributes option: unused slots (FF FF FF FF
  // name marker) and records with an all zero attribute block are
  // not editable.
  function getRiders(input) {
    var parsed = parseGci(input);
    var riders = [];
    for (var r = 0; r < RECORD_COUNT; r++) {
      var rec = parsed.records.subarray(r * RECORD_SIZE, (r + 1) * RECORD_SIZE);
      var attrs = [];
      for (var i = 0; i < 7; i++) attrs.push(rec[ATTRIBUTE_OFFSET + i]);
      riders.push({
        index: r,
        editable: recordCarriesAttributes(rec),
        attributes: attrs
      });
    }
    return { profileName: parsed.profileName, warnings: parsed.warnings, riders: riders };
  }

  // Apply chosen attribute values to a copy of the records.
  // `edits` is an array indexed by record number; each entry is
  // either null (leave the record alone) or an array of 7 stored
  // values (attribute x 5), clamped to the legal 5..55 range.
  // Records that do not carry attributes are skipped even if an
  // entry is supplied for them. Returns { records, edited }.
  // The input array is never modified.
  function applyAttributeValues(records, edits) {
    var out = new Uint8Array(records);
    var edited = 0;
    for (var r = 0; r < RECORD_COUNT; r++) {
      var vals = edits ? edits[r] : null;
      if (!vals) continue;
      var rec = out.subarray(r * RECORD_SIZE, (r + 1) * RECORD_SIZE);
      if (!recordCarriesAttributes(rec)) continue;
      for (var i = 0; i < 7; i++) {
        var v = Math.round(Number(vals[i]));
        if (!isFinite(v)) v = rec[ATTRIBUTE_OFFSET + i];
        if (v < ATTRIBUTE_MIN_BYTE) v = ATTRIBUTE_MIN_BYTE;
        if (v > ATTRIBUTE_MAX_BYTE) v = ATTRIBUTE_MAX_BYTE;
        rec[ATTRIBUTE_OFFSET + i] = v;
      }
      edited++;
    }
    return { records: out, edited: edited };
  }

  /* ------------------------------------------------------------------ *
   * Save editor support: Xbox saves (UDATA zip and bare Data.ssx)      *
   * ------------------------------------------------------------------ *
   * Players get their save from the port, not from a GameCube, so the
   * editor also accepts the Xbox save itself: the UDATA zip exactly
   * as the converter produces it, or a bare Data.ssx. The Xbox rider
   * records are the GameCube records shifted 4 bytes earlier (see the
   * transform), and the attribute block sits inside the span the
   * transform copies byte for byte, so the Xbox attribute block is at
   * record +0xBEB where the GameCube one is at +0xBEF. Measured
   * against the paired Steve samples (his GameCube save and the
   * converted Xbox zip of it), the 7 attribute bytes read from the
   * Xbox save equal the GameCube reads in all ten records, including
   * the partially upgraded record 8 (35, 35, 30, 35, 35, 34, 35).
   *
   * Editing is in place on the Xbox records: only the edited
   * attribute bytes change, then the CRC16 dword and the signature
   * are recomputed with the same proven construction buildDataSsx
   * uses. Nothing is routed through a GameCube round trip. An
   * unedited export is byte for byte the input Data.ssx.
   *
   * Slot rule difference, stated plainly: the GameCube unused slot
   * marker (FF FF FF FF at the head of the name field) has no Xbox
   * counterpart. The transform writes zeros there, and game written
   * Xbox saves carry zeros in that field for every record but record
   * 0, so on the Xbox side a never started slot is indistinguishable
   * from a started default one. The Xbox slot rule is therefore the
   * half of the GameCube rule that exists on this platform: a record
   * is editable when its attribute block is not all zero. In the
   * Steve save that makes his never started record 4 (all default
   * 1.0 attributes) editable on the Xbox side, where the GameCube
   * side leaves it alone. The block it would write to is a real
   * attribute block carrying the game's own default values, and the
   * values written are clamped to the same legal 5..55 range.
   */

  var XBOX_ATTRIBUTE_OFFSET = ATTRIBUTE_OFFSET - 4; // 0xBEB
  var DATA_SS_FILE_SIZE = 39777 + 20; // data + signature = 39,797

  function xboxRecordCarriesAttributes(data, recOff) {
    for (var i = 0; i < 7; i++) {
      if (data[recOff + XBOX_ATTRIBUTE_OFFSET + i] !== 0) return true;
    }
    return false;
  }

  /*
   * Validate a career Data.ssx (39,797 bytes) and report its profile
   * name and warnings. The integrity checks are the proven ones: the
   * CRC16 residue over the 39,777 data bytes is zero, and at least 8
   * of the 10 records carry an attribute block inside the legal
   * 5..55 range (the anchor that keeps an Options save or a random
   * file of the right size from being accepted). The signature is
   * checked against the zero key construction the port uses; a save
   * signed with the retail Xbox key (a Datel package, say) fails
   * that check, which is reported as a warning, not an error: the
   * records are the same layout, and an export is re-signed the way
   * the port expects. Throws on a file that is not a career Data.ssx.
   */
  function parseDataSsx(input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length === 2656) {
      throw new Error('This Data.ssx is 2,656 bytes, the size of the SSX 3 Options save. The editor edits the career save (39,797 bytes), not the options save.');
    }
    if (bytes.length !== DATA_SS_FILE_SIZE) {
      throw new Error('A career Data.ssx is ' + DATA_SS_FILE_SIZE + ' bytes; this file is ' + bytes.length + ' bytes.');
    }
    if (crc16SaveData(bytes, DATA_SS_SIZE) !== 0) {
      throw new Error('The Data.ssx checksum does not verify (CRC16 residue is not zero). The file looks damaged or is not an SSX 3 career save.');
    }
    var anchored = 0;
    for (var r = 0; r < RECORD_COUNT; r++) {
      var ok = true;
      for (var i = 0; i < 7; i++) {
        var v = bytes[r * RECORD_SIZE + XBOX_ATTRIBUTE_OFFSET + i];
        if (v < ATTRIBUTE_MIN_BYTE || v > ATTRIBUTE_MAX_BYTE) { ok = false; break; }
      }
      if (ok) anchored++;
    }
    if (anchored < 8) {
      throw new Error('Could not locate the SSX 3 rider records in this Data.ssx (attribute anchors not found). The file may be corrupt or not an SSX 3 career save.');
    }
    var warnings = [];
    var sig = hmacSha1(new Uint8Array(16), bytes.subarray(0, DATA_SS_SIZE));
    var sigOk = true;
    for (var s = 0; s < SIGNATURE_SIZE; s++) {
      if (bytes[DATA_SS_SIZE + s] !== sig[s]) { sigOk = false; break; }
    }
    if (!sigOk) {
      warnings.push('The save signature does not verify under the construction the port uses (this is normal for a save signed with the retail Xbox key, for example a Datel package). Editing still works; the export is re-signed the way the port expects.');
    }
    var profileName = asciiAt(bytes, 0, 12) || 'PLAYER 1';
    return { profileName: profileName, warnings: warnings, dataSsx: bytes };
  }

  // Like getRiders, but for an Xbox Data.ssx. Returns
  // { profileName, warnings, riders } with the same rider shape.
  function getXboxRiders(input) {
    var parsed = parseDataSsx(input);
    var riders = [];
    for (var r = 0; r < RECORD_COUNT; r++) {
      var recOff = r * RECORD_SIZE;
      var attrs = [];
      for (var i = 0; i < 7; i++) attrs.push(parsed.dataSsx[recOff + XBOX_ATTRIBUTE_OFFSET + i]);
      riders.push({
        index: r,
        editable: xboxRecordCarriesAttributes(parsed.dataSsx, recOff),
        attributes: attrs
      });
    }
    return { profileName: parsed.profileName, warnings: parsed.warnings, riders: riders };
  }

  // Recompute the CRC16 dword and the signature of a Data.ssx in a
  // copy, leaving every other byte (records and trailer alike)
  // exactly as the input carries it. Returns the copy.
  function resealDataSsx(input) {
    var out = new Uint8Array(input instanceof Uint8Array ? input : new Uint8Array(input));
    var crc = crc16SaveData(out, 39773);
    out[39773] = crc & 0xFF;
    out[39774] = (crc >> 8) & 0xFF;
    out[39775] = 0;
    out[39776] = 0;
    var sig = hmacSha1(new Uint8Array(16), out.subarray(0, DATA_SS_SIZE));
    out.set(sig, DATA_SS_SIZE);
    return out;
  }

  // Apply chosen attribute values to a copy of a Data.ssx, in place
  // on the Xbox records, then reseal. `edits` follows the same
  // contract as applyAttributeValues. Returns { dataSsx, edited }.
  // The input array is never modified.
  function applyXboxAttributeValues(input, edits) {
    var parsed = parseDataSsx(input);
    var out = new Uint8Array(parsed.dataSsx);
    var edited = 0;
    for (var r = 0; r < RECORD_COUNT; r++) {
      var vals = edits ? edits[r] : null;
      if (!vals) continue;
      var recOff = r * RECORD_SIZE;
      if (!xboxRecordCarriesAttributes(out, recOff)) continue;
      for (var i = 0; i < 7; i++) {
        var v = Math.round(Number(vals[i]));
        if (!isFinite(v)) v = out[recOff + XBOX_ATTRIBUTE_OFFSET + i];
        if (v < ATTRIBUTE_MIN_BYTE) v = ATTRIBUTE_MIN_BYTE;
        if (v > ATTRIBUTE_MAX_BYTE) v = ATTRIBUTE_MAX_BYTE;
        out[recOff + XBOX_ATTRIBUTE_OFFSET + i] = v;
      }
      edited++;
    }
    return { dataSsx: resealDataSsx(out), edited: edited };
  }

  /* ------------------------------------------------------------------ *
   * Data.ssx framing: trailer, CRC16, signature                         *
   * ------------------------------------------------------------------ *
   * A game written Data.ssx is 39,797 bytes: 39,777 bytes of data plus
   * a 20 byte signature. The data is the ten records (39,760 bytes), a
   * 13 byte trailer, and a CRC16 stored in a little-endian dword in
   * the last 4 data bytes. All of this is measured from the Datel
   * sample and confirmed by the SSX3NX source (options_autoload.c
   * gives the game data size as 0x9B61 = 39,777 with a 20 byte
   * signature after the data); see FORMAT.md.
   *
   * The trailer is twelve 0x00 bytes then one 0x04 byte, confirmed in
   * a save written by SSX3NX itself (and in the Datel sample before
   * it). Whether the 0x04 varies with the profile is still unknown;
   * two game written samples now agree on the framing.
   *
   * The CRC16 (reflected polynomial 0xA001, initial value 0xFBEA, no
   * final xor) covers data bytes 0 to 39,772 and is verified against
   * both game written samples (game save stored 0xF6D2, Options save
   * stored 0xBDCA, each reproduced exactly).
   *
   * The signature is a single pass HMAC-SHA1 under an all zero key
   * over the 39,777 data bytes. PROVEN: it reproduces the trailing
   * 20 bytes of both saves SSX3NX itself wrote (the game save and
   * the Options save), byte for byte. The double HMAC form was
   * tested against both and does not match. Any all zero key up to
   * 64 bytes is the same HMAC key after block padding; this code
   * uses 16 zero bytes.
   */

  var DATA_SS_SIZE = 39777; // 0x9B61 bytes of data
  var SIGNATURE_SIZE = 20;

  function crc16SaveData(bytes, endExclusive) {
    var crc = 0xFBEA;
    for (var i = 0; i < endExclusive; i++) {
      crc ^= bytes[i];
      for (var b = 0; b < 8; b++) {
        crc = (crc & 1) ? ((crc >> 1) ^ 0xA001) : (crc >> 1);
      }
    }
    return crc & 0xFFFF;
  }

  // SHA-1 (FIPS 180-1), plain implementation over a Uint8Array.
  function sha1(bytes) {
    var ml = bytes.length;
    var total = (((ml + 8) >> 6) + 1) << 6;
    var buf = new Uint8Array(total);
    buf.set(bytes);
    buf[ml] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(total - 4, ml * 8, false);
    dv.setUint32(total - 8, Math.floor(ml / 0x20000000), false);
    var h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    var w = new Int32Array(80);
    function rol(x, n) { return (x << n) | (x >>> (32 - n)); }
    for (var off = 0; off < total; off += 64) {
      for (var t = 0; t < 16; t++) w[t] = dv.getInt32(off + t * 4, false);
      for (t = 16; t < 80; t++) w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
      var a = h0, b = h1, c = h2, d = h3, e = h4;
      for (t = 0; t < 80; t++) {
        var f, k;
        if (t < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
        else if (t < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
        else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
        else { f = b ^ c ^ d; k = 0xCA62C1D6; }
        var tmp = (rol(a, 5) + f + e + k + w[t]) | 0;
        e = d; d = c; c = rol(b, 30); b = a; a = tmp;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    var out = new Uint8Array(20);
    var odv = new DataView(out.buffer);
    odv.setInt32(0, h0, false); odv.setInt32(4, h1, false); odv.setInt32(8, h2, false);
    odv.setInt32(12, h3, false); odv.setInt32(16, h4, false);
    return out;
  }

  function hmacSha1(key, data) {
    var k = key;
    if (k.length > 64) k = sha1(k);
    var block = new Uint8Array(64);
    block.set(k);
    var inner = new Uint8Array(64 + data.length);
    var outer = new Uint8Array(64 + 20);
    for (var i = 0; i < 64; i++) {
      inner[i] = block[i] ^ 0x36;
      outer[i] = block[i] ^ 0x5C;
    }
    inner.set(data, 64);
    outer.set(sha1(inner), 64);
    return sha1(outer);
  }

  // Records + trailer + CRC dword + signature = the full Data.ssx.
  function buildDataSsx(recordsData) {
    var out = new Uint8Array(DATA_SS_SIZE + SIGNATURE_SIZE);
    out.set(recordsData, 0);
    // Trailer: twelve zero bytes (already zero) and one 0x04 byte at
    // data offset 39,772, as written by SSX3NX itself.
    out[39772] = 0x04;
    var crc = crc16SaveData(out, 39773);
    out[39773] = crc & 0xFF;
    out[39774] = (crc >> 8) & 0xFF;
    out[39775] = 0;
    out[39776] = 0;
    var sig = hmacSha1(new Uint8Array(16), out.subarray(0, DATA_SS_SIZE));
    out.set(sig, DATA_SS_SIZE);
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

  /*
   * The save name SSX 3 itself uses for a game save is "game " plus
   * the profile name. That form is proven by the one genuine Xbox
   * SSX 3 save available (the Datel package): its SaveMeta name is
   * "game CODEJUNK", its folder is the XAPI hash of that full string,
   * and its Data.ssx starts with the profile token. The folder id is
   * the XAPI hash of the save name, and SaveMeta.xbx must carry that
   * same name: when the game opens an existing save, XCreateSaveGame
   * recomputes the folder from the name it asks for and compares the
   * Name= field inside that folder's SaveMeta.xbx against it; a
   * mismatch is error 0x491, "save data is unusable". The save
   * contents play no part in the id, so two saves for the same
   * profile name share one folder, as they do on the console.
   */
  function saveNameFor(profileName) {
    return 'game ' + profileName;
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
   *
   * No datelinfo.xbx is emitted: that file only exists in saves
   * distributed by Datel (Action Replay packages), not in saves the
   * game itself writes. See FORMAT.md.
   *
   * The optional second argument is an options object:
   *   { maxAttributes: true } maxes the 7 rider attributes of every
   *   record that carries a real attribute block before the transform
   *   (see applyMaxAttributes). With no options, or with the option
   *   off, the output is exactly the plain conversion.
   *   { attributeValues: [...] } writes chosen attribute values per
   *   record before the transform (see applyAttributeValues); this
   *   is what the save editor page uses. Values equal to the ones
   *   already in the save reproduce the plain conversion byte for
   *   byte.
   *
   * Returns { files: [{path, data}], profileName, saveId, warnings,
   * attributesMaxed, attributesEdited } where attributesMaxed is
   * how many records the max attributes option treated (0 when the
   * option is off) and attributesEdited how many records the
   * attributeValues option wrote (0 when it is absent).
   */
  function buildXboxSave(input, options) {
    var parsed = parseGci(input);
    var records = parsed.records;
    var attributesMaxed = 0;
    var attributesEdited = 0;
    if (options && options.maxAttributes) {
      var applied = applyMaxAttributes(records);
      records = applied.records;
      attributesMaxed = applied.maxed;
    }
    if (options && options.attributeValues) {
      var appliedEdits = applyAttributeValues(records, options.attributeValues);
      records = appliedEdits.records;
      attributesEdited = appliedEdits.edited;
    }
    var dataSsx = buildDataSsx(transformRecords(records));
    var saveName = saveNameFor(parsed.profileName);
    var saveId = xapiSaveId(saveName);
    var base = 'UDATA/' + TITLE_ID + '/';
    var saveDir = base + saveId + '/';

    var files = [
      { path: base + 'TitleMeta.xbx', data: utf16leWithBom('TitleName=SSX 3\r\n') },
      { path: base + 'TitleImage.xbx', data: makeXpr0(10240) },
      { path: saveDir + 'Data.ssx', data: dataSsx },
      { path: saveDir + 'SaveMeta.xbx', data: utf16leWithBom('Name=' + saveName + '\r\n') },
      { path: saveDir + 'SaveImage.xbx', data: makeXpr0(4096) }
    ];
    return {
      files: files,
      profileName: parsed.profileName,
      saveName: saveName,
      saveId: saveId,
      warnings: parsed.warnings,
      attributesMaxed: attributesMaxed,
      attributesEdited: attributesEdited
    };
  }

  /* ------------------------------------------------------------------ *
   * The options save (settings.ssx)                                    *
   * ------------------------------------------------------------------ *
   * SSX 3 keeps a second save next to the career save: the options
   * save, internal GameCube name settings.ssx, which holds the
   * course record leaderboard. Its container differs from the career
   * save: the GameCube payload is a single 2,640 byte block at file
   * offset 0x4880 (a 4 byte leading dword, a 16 byte header, the
   * 2,600 byte leaderboard of 130 entries of 20 bytes, a 16 byte
   * tail, and a 4 byte internal checksum: the same CRC16 as the
   * career save, over payload bytes +4..+2636, stored big-endian at
   * payload +2638). The Xbox file is 2,656 bytes: 16 byte header,
   * the leaderboard, 16 byte tail, the CRC16 dword and the HMAC-SHA1
   * signature under the all zero key, with NO 13 byte trailer (the
   * trailer is a career save only feature).
   *
   * The leaderboard transform is proven: 7 entries match exactly
   * between the tester's GameCube settings file and the save
   * SSX3NX itself wrote, including large scores. Per entry the
   * 12 name bytes are copied and the two dwords (score, and a small
   * index) are swap32, at payload offset minus 4 like the career
   * save.
   *
   * The 16 byte header and the 16 byte tail do NOT map between the
   * platforms under copy, swap16, swap32 or per byte bit reversal,
   * and no checksum relation was found. The converter writes the
   * header and tail of the save SSX3NX itself wrote, verbatim.
   * What lives in those 32 bytes is not known; if the GameCube
   * settings file carries real settings values there, they are not
   * carried over. The leaderboard, which is what the options save
   * was asked for, converts fully.
   */

  var SETTINGS_PAYLOAD_SIZE = 2640;
  var OPTIONS_DATA_SIZE = 2636; // data bytes before the signature
  // Header and tail of the options save SSX3NX itself wrote (a fresh
  // default options save supplied 2026-12-19), written verbatim; see
  // the block comment above for why.
  var OPTIONS_HEADER = [
    0xAA, 0x1A, 0x0F, 0x12, 0x04, 0x00, 0x00, 0x00,
    0x21, 0x03, 0x00, 0x00, 0x05, 0x00, 0x00, 0x00
  ];
  var OPTIONS_TAIL = [
    0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
    0x01, 0xB6, 0x04, 0x00, 0x01, 0xCC, 0x0D, 0x00
  ];

  function parseSettingsGci(input) {
    var bytes = (input instanceof Uint8Array) ? input : new Uint8Array(input);
    if (bytes.length < 0x4880 + SETTINGS_PAYLOAD_SIZE) {
      throw new Error('File is too small to be an SSX 3 settings .gci file.');
    }
    if (bytes[0] !== 0x47 || bytes[1] !== 0x58 || bytes[2] !== 0x42 || bytes[3] !== 0x45) {
      throw new Error('Missing GXBE game code. This does not look like an SSX 3 GameCube save file.');
    }
    var internalName = '';
    for (var i = 8; i < 40 && bytes[i] !== 0; i++) internalName += String.fromCharCode(bytes[i]);
    if (internalName !== 'settings.ssx') {
      throw new Error('Unexpected internal file name "' + internalName + '" (expected settings.ssx). This is not the SSX 3 options save.');
    }
    var payload = bytes.subarray(0x4880, 0x4880 + SETTINGS_PAYLOAD_SIZE);
    // The settings file carries its own CRC16: over payload bytes
    // +4..+2636, stored big-endian at payload +2638.
    var stored = (payload[2638] << 8) | payload[2639];
    var computed = crc16SaveData(payload.subarray(4, 2636), 2632);
    if (stored !== computed) {
      throw new Error('Settings file checksum mismatch (stored 0x' + stored.toString(16) +
        ', computed 0x' + computed.toString(16) + '). The file looks damaged.');
    }
    return { payload: payload, warnings: [] };
  }

  function buildOptionsDataSsx(payload) {
    var out = new Uint8Array(OPTIONS_DATA_SIZE + SIGNATURE_SIZE);
    out.set(OPTIONS_HEADER, 0);
    // Leaderboard: 130 entries of 20 bytes at payload +20, landing
    // at output +16. Name copied, both dwords swap32.
    for (var e = 0; e < 130; e++) {
      var g = 20 + 20 * e, o = 16 + 20 * e, j;
      for (j = 0; j < 12; j++) out[o + j] = payload[g + j];
      out[o + 12] = payload[g + 15]; out[o + 13] = payload[g + 14];
      out[o + 14] = payload[g + 13]; out[o + 15] = payload[g + 12];
      out[o + 16] = payload[g + 19]; out[o + 17] = payload[g + 18];
      out[o + 18] = payload[g + 17]; out[o + 19] = payload[g + 16];
    }
    out.set(OPTIONS_TAIL, 2616);
    var crc = crc16SaveData(out, 2632);
    out[2632] = crc & 0xFF;
    out[2633] = (crc >> 8) & 0xFF;
    // out[2634] and out[2635] stay zero, as in the port written save.
    var sig = hmacSha1(new Uint8Array(16), out.subarray(0, OPTIONS_DATA_SIZE));
    out.set(sig, OPTIONS_DATA_SIZE);
    return out;
  }

  function buildOptionsXboxSave(input) {
    var parsed = parseSettingsGci(input);
    var dataSsx = buildOptionsDataSsx(parsed.payload);
    var saveName = 'Options';
    var saveId = xapiSaveId(saveName);
    var base = 'UDATA/' + TITLE_ID + '/';
    var saveDir = base + saveId + '/';
    var files = [
      { path: base + 'TitleMeta.xbx', data: utf16leWithBom('TitleName=SSX 3\r\n') },
      { path: base + 'TitleImage.xbx', data: makeXpr0(10240) },
      { path: saveDir + 'Data.ssx', data: dataSsx },
      { path: saveDir + 'SaveMeta.xbx', data: utf16leWithBom('Name=' + saveName + '\r\n') },
      { path: saveDir + 'SaveImage.xbx', data: makeXpr0(4096) }
    ];
    return {
      files: files,
      saveName: saveName,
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

  /* ------------------------------------------------------------------ *
   * Minimal ZIP reader (stored entries)                                *
   * ------------------------------------------------------------------ *
   * Reads the zips the converter itself produces (stored entries, no
   * compression), which is also the shape of the save zip a player
   * brings from the port when it was packed without compression.
   * Directory entries are skipped. An entry stored with a compression
   * method is reported by readZipEntries with its method and its raw
   * (still compressed) bytes; zipEntryBytes refuses it with a clear
   * message, and the editor page inflates such entries in the
   * browser when it can.
   */

  function readZipEntries(input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a zip file (no end of central directory found).');
    var count = dv.getUint16(eocd + 10, true);
    var p = dv.getUint32(eocd + 16, true);
    var entries = [];
    for (var n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) {
        throw new Error('Damaged zip file (central directory entry ' + n + ' is malformed).');
      }
      var method = dv.getUint16(p + 10, true);
      var size = dv.getUint32(p + 24, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var commentLen = dv.getUint16(p + 32, true);
      var localOff = dv.getUint32(p + 42, true);
      var name = asciiAt(bytes, p + 46, nameLen);
      var lNameLen = dv.getUint16(localOff + 26, true);
      var lExtraLen = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + lNameLen + lExtraLen;
      if (name.charAt(name.length - 1) !== '/') {
        entries.push({
          name: name,
          method: method,
          data: bytes.subarray(dataStart, dataStart + size)
        });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  // The plain bytes of one zip entry. Stored entries only.
  function zipEntryBytes(entry) {
    if (entry.method === 0) return entry.data;
    throw new Error('The zip entry "' + entry.name + '" is compressed (method ' + entry.method + '), and this reader only handles stored entries. Re-zip the save without compression, or drop the Data.ssx file itself instead.');
  }

  /*
   * Locate and validate the career Data.ssx inside a list of files
   * ({path, data}, the shape buildXboxSave returns and readZipEntries
   * produces). Returns { files, dataSsxPath, dataSsx, profileName,
   * saveId, warnings }. saveId is the UDATA save folder name when the
   * path carries one, else null.
   */
  function parseXboxSaveFiles(files) {
    var found = null;
    for (var i = 0; i < files.length; i++) {
      var path = files[i].path || files[i].name;
      if (path === 'Data.ssx' || /\/Data\.ssx$/.test(path)) { found = { path: path, data: files[i].data }; break; }
    }
    if (!found) {
      throw new Error('No Data.ssx found in this zip. An SSX 3 Xbox save zip contains UDATA/4541003c/<save id>/Data.ssx.');
    }
    var parsed = parseDataSsx(found.data);
    var m = /UDATA\/4541003c\/([0-9A-Fa-f]{12})\/Data\.ssx$/.test(found.path)
      ? /UDATA\/4541003c\/([0-9A-Fa-f]{12})\/Data\.ssx$/.exec(found.path) : null;
    return {
      files: files,
      dataSsxPath: found.path,
      dataSsx: found.data,
      profileName: parsed.profileName,
      saveId: m ? m[1].toUpperCase() : null,
      warnings: parsed.warnings
    };
  }

  // Parse an Xbox save zip (stored entries) in one call.
  function parseXboxZip(input) {
    var entries = readZipEntries(input);
    var files = [];
    for (var i = 0; i < entries.length; i++) {
      files.push({ path: entries[i].name, data: zipEntryBytes(entries[i]) });
    }
    return parseXboxSaveFiles(files);
  }

  // A copy of a files list with one entry's data replaced; the other
  // entries keep their data untouched. Used to package an edited
  // Data.ssx back into the zip it came from.
  function replaceFileData(files, path, data) {
    var out = [];
    for (var i = 0; i < files.length; i++) {
      var p = files[i].path || files[i].name;
      if (p === path) out.push({ path: p, data: data });
      else out.push(files[i]);
    }
    return out;
  }

  /* ------------------------------------------------------------------ */

  return {
    parseGci: parseGci,
    parseSettingsGci: parseSettingsGci,
    buildOptionsXboxSave: buildOptionsXboxSave,
    buildOptionsDataSsx: buildOptionsDataSsx,
    transformRecord: transformRecord,
    transformRecords: transformRecords,
    applyMaxAttributes: applyMaxAttributes,
    getRiders: getRiders,
    applyAttributeValues: applyAttributeValues,
    parseDataSsx: parseDataSsx,
    getXboxRiders: getXboxRiders,
    applyXboxAttributeValues: applyXboxAttributeValues,
    resealDataSsx: resealDataSsx,
    readZipEntries: readZipEntries,
    zipEntryBytes: zipEntryBytes,
    parseXboxZip: parseXboxZip,
    parseXboxSaveFiles: parseXboxSaveFiles,
    replaceFileData: replaceFileData,
    buildXboxSave: buildXboxSave,
    buildDataSsx: buildDataSsx,
    crc16SaveData: crc16SaveData,
    sha1: sha1,
    hmacSha1: hmacSha1,
    xapiSaveId: xapiSaveId,
    saveNameFor: saveNameFor,
    makeZip: makeZip,
    crc32: crc32,
    constants: {
      GCI_HEADER_SIZE: GCI_HEADER_SIZE,
      PAYLOAD_OFFSET: PAYLOAD_OFFSET,
      RECORD_SIZE: RECORD_SIZE,
      RECORD_COUNT: RECORD_COUNT,
      NAME_OFFSET: NAME_OFFSET,
      NAME_LENGTH: NAME_LENGTH,
      ATTRIBUTE_OFFSET: ATTRIBUTE_OFFSET,
      XBOX_ATTRIBUTE_OFFSET: XBOX_ATTRIBUTE_OFFSET,
      DATA_SS_FILE_SIZE: DATA_SS_FILE_SIZE,
      ATTRIBUTE_MAX_BYTE: ATTRIBUTE_MAX_BYTE,
      ATTRIBUTE_MIN_BYTE: ATTRIBUTE_MIN_BYTE,
      ATTRIBUTE_NAMES: ATTRIBUTE_NAMES,
      MONEY_OFFSET: MONEY_OFFSET,
      TITLE_ID: TITLE_ID
    }
  };
});
