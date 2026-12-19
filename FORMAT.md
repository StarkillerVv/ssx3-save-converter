# SSX 3 save formats and the conversion

This document records what the converter is based on: the two layouts, the
offsets that were verified against real sample files, the transform the
converter applies, and the parts that are inference or simply unknown.

Everything below was measured from these sample saves:

- A GameCube save in .gci format (North America release, a completed
  profile with the rider Mac fully upgraded), 65,600 bytes.
- An Xbox save distributed as a Datel Action Replay package (Europe,
  "Start With Max Money"), whose `Data.ssx` is 39,797 bytes.
- Two saves written by SSX3NX itself, supplied by a field tester on
  2026-12-17: a game save (folder 2EC3DF04429A, profile "Steve",
  `Data.ssx` 39,797 bytes) and an Options save (folder 1A3F1B2E4ADD,
  `Data.ssx` 2,656 bytes). The port profile is fresh (default state
  throughout), which bounds what these samples can prove: framing and
  structure yes, progressed values no.
- The same tester's GameCube saves: his game1.ssx (profile "Steve",
  progressed), his settings file, and an Options file that turned
  out to belong to SSX On Tour (game code GXOE), not SSX 3. The
  GameCube counterpart of the port Options save is the settings file
  (69-GXBE-settings.ssx.gci).

The Datel and first GameCube samples are different profiles from
different regions. The tester's GameCube and port saves are the same
profile ("Steve") in different sessions, which is what made the
record transform measurable: session independent structure (string
positions, constant dwords, zero maps, pattern grids) can be compared
even where values differ.

On 2026-12-18 the tester loaded a converted save on hardware: the
game found and listed it, then crashed at the "checking hard disk"
step while parsing the records. The diagnosis of that crash (a full
32 bit field census across all five save sources) is the basis of
the corrected transform below: the Datel save, a progressed career
written by the real Xbox game, served as the progressed Xbox
reference the fresh port save could not be. One caution about the
Datel sample follows from that work: it is a layout and value
reference only. Its CRC16 and trailer verify, but its signature does
not verify under the all zero key (it is a retail era package,
presumably signed with the real Xbox key). The port written saves
are the only signature reference.

## The GameCube save (.gci)

A .gci file is a 0x40 byte header followed by the memory card file's raw
content (0x10000 bytes for this game).

Header fields used for validation:

| Offset | Size | Content in the sample |
| ------ | ---- | --------------------- |
| 0x00   | 4    | Game code `GXBE` (GXB = SSX 3, E = North America) |
| 0x04   | 2    | Maker code `69` (EA) |
| 0x08   | 32   | Internal card file name, `game1.ssx`, zero padded |

File content layout (offsets are file offsets, add 0x40 to get content
offsets from the start of the content area if you prefer):

| File offset | Content |
| ----------- | ------- |
| 0x40 to 0x487F | Memory card banner, icon and comment region. Mostly 0xFF filler with small graphics runs. |
| 0x4880 to 0xE3CF | The save data: ten rider records of exactly 3,976 bytes (0xF88) each, 39,760 bytes total. |
| 0xE3D0 to 0x1003F | Reserved space, almost entirely zero in the sample. One small unexplained field sits at 0xE3E0 (bytes `08 00 00 3B 9F`); the rest of the region is zero. The converter does not carry this region over. See "Known unknowns". |

### One rider record (3,976 bytes)

Verified fields:

| Record offset | Content |
| ------------- | ------- |
| +0x00 | A 32 bit value stored big-endian (`00 00 F8 5A` in record 0 of the sample). Records 1 to 9 have zero here, so this may be a profile level field rather than a per rider one. |
| +0x04 | Profile name, 16 byte ASCII field, zero padded (`PLAYER 1` in the sample). Only record 0 carries a name; the field is empty in the other records. |
| +0x14 | A small value stored as one byte plus zero padding (`64 00 00 00` = 100 in several records; other records hold 12, 7, 5, 8, 11). Reads identically as a little-endian dword. |
| +0x20 | Another byte-plus-padding value (`36 00 00 00` = 54 in several records). |
| +0xBEF | The 7 byte rider attribute block: one byte per attribute, stored as attribute x 5 (legal range 5 to 55; 55 = attribute 11.0, the maximum; 0x05 x7 is the 1.0 default). An earlier reading mistook a maxed block for an ASCII money string, because 0x37 is the digit "7": the sample's `7777777` is seven maxed attribute bytes, and the Datel "max money" save is in fact a maxed attribute save. The byte to attribute name order (Acceleration, Edging, Speed, Spin, Stability, Toughness, Tricks, per the FAQ listing) is probable, not proven. Real money is not stored as text anywhere; see the tail candidates under "Save edit possibilities". |

The rest of the record is a mix of big-endian looking values, byte
fields with zero padding, and dense packed regions (for example the
bytes around +0x24 and +0x30 differ between every record and look like
bit packed data). The full field map of a record is not known. The
record period itself is certain: the attribute block anchors repeat at
exactly 3,976 byte intervals, ten times, and the records share long
identical stretches at that period.

## The Xbox save

A real Xbox SSX 3 save is a folder tree:

```
UDATA/4541003c/                  (4541003c is the SSX 3 title id)
    TitleMeta.xbx                UTF-16LE text: "TitleName=SSX 3"
    TitleImage.xbx               XPR0 image, 10,240 bytes
    <save id>/                   12 hex characters in the sample
        Data.ssx                 the save data, 39,797 bytes in the sample
        SaveMeta.xbx             UTF-16LE text: "Name=<save name>"
        SaveImage.xbx            XPR0 image, 4,096 bytes
        datelinfo.xbx            only in Datel distributed saves
```

The sample Xbox save is a Datel "Power Save" downloaded from
CodeJunkies. An earlier version of this document described its
`Data.ssx` as Datel's own variable length packaging. That was wrong,
and the sample itself refutes it: the rider records in it are fixed
size, start at offset 0, and repeat at exactly 3,976 byte intervals
(a 100+ byte zero run sits at record offset 3,118 in all ten records,
and the one attribute block sits exactly on the 3,976 grid).
Datel's touches are only these: the first 8 bytes are overwritten
with the ASCII marker `CODEJUNK`, and the file was then re-checksummed
and re-signed (its internal CRC16 verifies over the file including
the `CODEJUNK` bytes, so the stamp went on before the checksum). Its
signature, however, does not verify under the all zero key that
reproduces both port written saves: it is a retail era package,
presumably signed with the real Xbox key. Treat the Datel sample as
a layout and value reference only, never as a signature reference. The
save is named "game CODEJUNK" in its own meta file. So the sample IS
the game's own layout, and it pins the `Data.ssx` structure:

| Data offset | Size | Content |
| ----------- | ---- | ------- |
| 0 to 39,759 | 39,760 | Ten rider records, 3,976 bytes each |
| 39,760 to 39,772 | 13 | Trailer: twelve 0x00 bytes, then one byte 0x04 |
| 39,773 to 39,776 | 4 | CRC16 in a little-endian dword |
| 39,777 to 39,796 | 20 | Save signature (HMAC-SHA1), after the data |

The data size is confirmed by the SSX3NX source: `options_autoload.c`
states a game save is 0x9B61 (39,777) bytes of data with a 20 byte
signature after it, 39,797 bytes total. The CRC16 scheme (reflected
polynomial 0xA001, initial value 0xFBEA, no final xor, over data bytes
0 to 39,772) is the one the same source documents for save data, and
it verifies against the sample: it reproduces the stored value
0xB7DA, and running it over all 39,777 data bytes, CRC dword
included, yields 0.

What can be said:

- The size class matches. A complete Xbox save data file is 39,797
  bytes; the ten GameCube records are the first 39,760 of them.
- The content is the same kind of data: per rider records with the
  same features (the attribute block appears in the Xbox data too,
  followed by the same kind of small paired values that follow it in
  the GameCube records). At every anchor that can be checked, Xbox
  record fields sit 4 bytes earlier than the GameCube fields; the
  full region map is under "The transform the converter applies".
- The Xbox is little-endian where the GameCube is big-endian.

## The transform the converter applies

Transform version: the current build is the corrected transform of
2026-12-18. The previous build (shipped 2026-12-17) crashed the game
on load, found by the tester's hardware test of 2026-12-18: the game
listed the save, then died at the "checking hard disk" step. The
fault was a whole class of 32 bit fields, 89 dwords across the
record, that the GameCube stores big-endian and the Xbox stores
little-endian. They need a full 32 bit reversal (called swap32
below); the previous build copied them or swapped bytes only inside
each 16 bit half, which rotates the value into the high half of the
dword, so the game read values in the tens of millions to billions
where genuine saves carry small numbers like 8, 500 or 16,620. Every
framing check passed because the corruption was inside the records.
The corrected regions are marked below; the items still open are
listed under "Known unknowns".

1. Validate the .gci header (game code GXB?, maker 69, internal name
   game1.ssx or game2.ssx).
2. Locate the record array (expected at file offset 0x4880; verified by
   checking the attribute block anchors, with a scan as fallback).
3. Take the ten records (39,760 bytes) as the payload.
4. Rebuild each record in the Xbox layout. The Xbox record is the
   GameCube record shifted 4 bytes earlier (the GameCube leading
   dword at +0..+4 is dropped and appears nowhere on Xbox), with a
   region specific byte treatment, in GameCube offsets:
   - +4..+16: the profile name, first 12 bytes, copied. (The Xbox
     name field is +0..+12; a longer GameCube name loses its last
     bytes. An unused slot's FF FF FF FF marker becomes zeros, as
     the game written records carry zeros there.)
   - Xbox +12..+16: the dword 01 00 00 00. It is present in all 10
     records of the save SSX3NX itself wrote. The corresponding
     GameCube slot (at +16, where the shift places it) holds
     00 00 00 00 in all 10 records of the sample, so no GameCube
     byte treatment can produce the port written value; the
     converter writes the value the target port writes. Note the
     correction the crash diagnosis added: the Datel Xbox save
     carries 00 00 00 00 in all 10 of its records, so this dword
     takes both values across genuine Xbox saves. It is not a
     fixed magic, and the Datel save must never be cited as
     corroboration for the 01 value. Its meaning is unknown.
   - +20..+296: 23 event entries of 12 bytes (three dwords each).
     The first dword of each entry is copied. The third dword is
     swap32 in every entry (proven against the Datel entries: the
     zero byte profile of entry bytes 4..7 is exactly reversed
     between the GameCube and Datel pools, and entry 17 is the
     clincher, its only nonzero byte sitting at byte 7 in all 20
     GameCube entries and at byte 4 in all 10 Datel entries). The
     second dword is swap32 for entries 8, 9, 10, 11, 12, 13, 17,
     18, 19, 20 and 21 (proven) and for entries 1, 3 and 6
     (candidate level, family evidence), and is copied for entries
     0, 2, 4, 5, 7, 14, 15 and 16, whose packed layout no
     transform maps yet; those eight stay open. The previous build
     copied all three dwords, so converted values read up to about
     520 million where Datel carries a flat 8.
   - +296..+652: each byte bit reversed. Proven: the bitfield
     array of dwords of the form (value byte, 0, 0, 0), value
     bytes mapping by bit reversal (0x48 to 0x12, 0xC0 to 0x03),
     pattern positions identical in all 10 record pairs. The
     array has 88 entries and runs to +648, not 86 entries to
     +640 as the previous build had it, and the dword at
     +648..+652 is bit reversed per byte as well (an unplayed
     record's 03 FF F0 00 maps to C0 FF 0F 00, the exact bytes
     the port writes; a played record maps byte for byte onto
     the played Datel record). The previous build swap16'd
     +640 onward, which zeroed the value bytes of entries 86
     and 87 in every record; in the tester's heavily played
     record those entries carry progress values (0x50 and 0x78,
     mapping to 0x0A and 0x1E).
   - +652..+656: a 32 bit counter, swap32. Proven by byte form
     (00 00 00 xx in all 20 GameCube records, xx 00 00 00 in
     all 20 Xbox records); 17 in unplayed records, rising to
     at most 21 with play. The previous build swap16'd it, so
     the game read the value times 65,536.
   - +656..+2768: bytes swapped inside each 16 bit pair. Proven
     across three sub ranges with independent anchors (byte match
     0.965 to 1.000 against the port records). One exception: the
     field at +668..+672 is a 32 bit value and is swap32. Its
     GameCube values are 503, 441, 495, 443, 466, 418, 421, 437,
     457 and 451 across the ten records, identical little-endian
     in both Xbox references; it is session independent and looks
     structural, a table size or count like parameter near 500.
     The previous build's swap16 left it reading about 33 million
     in every record, the single worst crash suspect.
   - +2768..+2772: copied. +2772..+2784: swap32. This hybrid won a
     scoring pass over the pooled default records (Datel, port and
     PS2 samples) against copy, swap16 and whole span swap32, and
     reproduces a Datel default pattern exactly; support is
     moderate, not definitive.
   - +2784..+2992: a grid of 26 entries of 8 bytes. (An earlier
     reading of this span as six 12 byte inventory slots was
     wrong; the old slot offset was entry 20 plus entry 21's
     header.) Per entry: bytes 0..1 copied, bytes 2..3 swapped
     inside the pair, bytes 4..7 swap32. An empty entry is
     00 FF followed by six zero bytes on both platforms (82 of 82
     empty entries in the sources); the previous build's blanket
     swap16 flipped every empty marker to FF 00. Filled entries
     are settled structurally against the one progressed Datel
     record (23 filled entries), and the 26 value dwords sit in
     family with Datel at every position.
   - +2992..+3016: six counter dwords, swap32 (values 0..3 in the
     sources; the previous build read them as 65,536 to 196,608).
   - +3016..+3062: copied. Proven by the near default record pair
     (byte identical at minus 4; swap16 scores 0.400 on the same
     bytes). Includes the attribute block at +3055. The copy span
     starts at +3016, not +3020 as the previous build had it.
   - +3062..+3122: ten entries of 6 bytes; the 2 tag bytes copied,
     the 4 value bytes swapped as two 16 bit values. Proven token
     by token.
   - +3122..+3572: bytes swapped inside each 16 bit pair. Zero in
     every source on both platforms (the span actually ends at
     +3572, where the tail counter block starts, not +3575 as
     previously written).
   - +3572..+3660: the tail counter block, 22 dwords, swap32.
     Datel sits in family at 20 of the 22. It carries the money
     pair (GameCube +3620 and +3644; the tester's record 0 reads
     16,620 and 755,619 after the fix, and up to about 3.6 billion
     before it).
   - +3660..+3788: 16 pairs of 8 bytes; the first dword of each
     pair is copied, the second is swap32 (definitive for 14 of
     the 16 pairs; the pairs at +3776 and +3784 are candidate
     level).
   - +3788..+3976: bytes swapped inside each 16 bit pair. Open:
     dense packed data with no proven scalar fields in any sample;
     swap16 kept as a flagged placeholder. Two anchors inside it
     are proven copied, not swapped, by the played Datel record:
     the head dword at +3860..+3864, of the form (value, 0, 0, 0)
     on both platforms, and the byte pair at +3896..+3898
     (60 C3, same order at the same offset on both platforms).
     Those two spots are copied since 2026-12-19; the rest of the
     blob stays swap16, and its full treatment stays unsettled
     without a progressed port written save.
   - Xbox +3972..+3976: zero. The GameCube record's bytes end at
     Xbox +3972; both samples are zero there.
   The previous word classification heuristic (text protection plus
   per word pattern rules, with whole 32 bit reversal as the
   default) was refuted by the port written sample on every
   structural check and has been removed.
5. Frame the records as a game written `Data.ssx`: append the 13
   trailer bytes (confirmed in a game written save), compute the
   CRC16 over the data and store it in the last data dword, then
   append the 20 byte signature (single pass HMAC-SHA1 under an
   all zero key; proven against both game written samples).
6. Package the result in the UDATA tree above. The meta files are
   generated from the format (UTF-16LE text). The save folder id is
   the Xbox XAPI id of the save name, computed exactly as
   `XCreateSaveGame` computes it: starting from h = 0, for each
   UTF-16 code unit c of the save name, h = (h * 65536 + c) mod
   (2^48 - 59), printed as 12 upper case hex digits. SSX 3's save
   name for a game save is "game " plus the profile name (proven by
   the sample: name "game CODEJUNK", folder BFDD816C5EC1, which this
   formula reproduces, as it reproduces real folders from other
   games). `SaveMeta.xbx` carries that same name after `Name=`,
   because opening an existing save recomputes the folder from the
   name and compares the stored name against it; a mismatch is error
   0x491, "save data is unusable". The save contents play no part in
   the id. The two XPR0 images are generated placeholders with blank
   texture data and a header laid out like the real ones; they are
   not the game's icon art.

## Resolved since the first version

- **The 2026-12-18 load crash.** The first shipped transform
  crashed the game at the "checking hard disk" step on the tester's
  hardware. Cause: a class of 89 dwords that are big-endian on
  GameCube and little-endian on Xbox and need full 32 bit reversal,
  which the transform had copied or half swapped instead. A census
  across all five save sources corrected every one of the 89 (890
  of 890 per record checks), and the region verdicts in step 4 above
  now record the corrected treatments, including the 26 entry grid
  that replaced the mistaken inventory slot reading and the tail
  counter block. The corrected build was load tested on 2026-12-19
  and loads (see the next entry).
- **Xbox save signature.** Resolved 2026-12-17. The signature is a
  single pass HMAC-SHA1 under an all zero key over all data bytes.
  It reproduces the trailing 20 bytes of both saves SSX3NX itself
  wrote (the game save, folder 2EC3DF04429A, and the Options save,
  folder 1A3F1B2E4ADD), byte for byte. The double HMAC form was
  tested against both and does not match. The CRC16 scheme
  (reflected polynomial 0xA001, seed 0xFBEA, over data bytes 0 to
  39,772, stored little-endian in the last data dword) reproduces
  both game written saves' stored values (0xF6D2 game, 0xBDCA
  Options) and the Datel sample's (0xB7DA).
- **The trailer bytes.** The 13 trailer bytes (twelve zeros, one
  0x04 at data offset 39,772) are confirmed in a game written save,
  not only in the Datel sample. Whether the 0x04 varies with the
  profile stays open; the two game written samples agree on the
  framing.
- **Record alignment.** Resolved to the region map in step 4 above,
  measured against the game written save of the same profile. The
  splice is at the record head: the GameCube leading dword is
  dropped, the name occupies Xbox +0..+12, and the constant dword
  01 00 00 00 sits at Xbox +12. The old offset preserving transform
  was refuted on every structural check (name 4 bytes late, the
  constant dword missing, zero run 4 bytes late, the bitfield
  table at the wrong offset with unreversed bits in 880 of 880
  entries) and has been replaced.
- **Datel packaging.** Resolved: the Datel sample is the game's own
  layout with an 8 byte `CODEJUNK` stamp at the start, re-checksummed
  and re-signed afterwards (see "The Xbox save"). The framing the
  game writes around its records is the trailer, CRC and signature
  described above, and the converter now emits all three.
- **The "money string".** Resolved: the field at GameCube +0xBEF is
  the 7 byte rider attribute block (see the record table). The
  Datel package is a maxed attribute save; its "Start With Max
  Money" name does not describe a text money field.
- **The 2026-12-19 load test and the locked peaks.** The corrected
  build (commit c350ef8) was load tested by the tester on
  2026-12-19: the converted Steve save loads in SSX3NX, with
  character attributes, lodge items and money intact, and peak 1
  medals and completed challenges showing. One defect: peaks 2
  and 3 were locked, as if never played. A byte level re-audit
  against all five sources found the cause class: the transform
  still mishandled the block at GameCube +640..+656, immediately
  after the proven progress bearing bitfield array. The array
  has 88 entries, not 86, so entries 86 and 87 were swap16'd
  (their value bytes read as zero); the dword at +648..+652 is
  bit reversed per byte, not swap16; and the counter at
  +652..+656 is swap32, not swap16 (it read as the value times
  65,536). All three are proven against the port written and
  Datel saves (see step 4), and the fixed output differs from
  the load tested build only in that block and in the two
  proven copy anchors in the tail blob. Whether that block is
  what the game gates the peaks on cannot be proven from save
  bytes alone; the deciding test is a hardware load of the
  fixed build, which the tester has offered to run.
- **The save editor accepts Xbox saves.** Resolved 2026-12-19.
  The editor originally took only the GameCube .gci, which
  rejected the very file players have: the Xbox save from the
  port. It now accepts the UDATA zip exactly as the converter
  produces it and a bare Data.ssx as well, parses the rider
  records at the Xbox offsets proven above, edits attributes in
  place, and reseals with the solved CRC16 and zero key signature
  construction (no GameCube round trip, so no other byte can
  move). The same editor widget also sits at the bottom of the
  converter page (index.html); both pages mount the one shared
  script (editor.js) over converter.js, so there is a single
  implementation. Verification is the Xbox harness described
  under "Save edit possibilities".
- **The Options save.** The converter converts the options save
  (GameCube settings.ssx) since 2026-12-19. Its container: a
  single 2,640 byte payload at file offset 0x4880 (4 byte leading
  dword, 16 byte header, the 2,600 byte leaderboard of 130
  entries of 20 bytes, 16 byte tail, and an internal CRC16 over
  payload bytes +4..+2636 stored big-endian at payload +2638,
  which the converter verifies on input). The Xbox file is
  2,656 bytes with the same CRC and signature framing as the
  career save but no 13 byte trailer. The leaderboard transform
  (name copied, score and index dwords swap32, at minus 4) is
  proven by 7 exact entry matches between the tester's GameCube
  settings file and the port written Options save, including
  large scores. The header and tail do not map under any tested
  treatment; the converter writes the port written save's header
  and tail verbatim, so any GameCube side values in those 32
  bytes are not carried over. The options conversion has not
  been load tested in game yet.

## Save edit possibilities

Because the CRC16 and the signature are both solved and
recomputable, edits to a converted (or port written) save are
integrity safe: recompute both after editing. What is known, from
the samples (Xbox offsets are GameCube minus 4):

- **Proven editable: rider attributes.** Xbox +0xBEB, 7 bytes, one
  per attribute, value = attribute x 5, legal range 5 to 55. The
  byte to attribute name order follows the FAQ listing
  (Acceleration, Edging, Speed, Spin, Stability, Toughness,
  Tricks) and is probable only; buying one named 0.2 increment in
  the port and diffing settles it. The save editor page
  (editor.html, added 2026-12-19) edits these bytes per rider and
  exports through the converter; its harness
  (test/editor.test.mjs) proves an unedited export is byte for
  byte the plain conversion, and an edited one moves only the
  edited attribute blocks plus the CRC dword and the signature.
  Since 2026-12-19 the editor also accepts the Xbox save itself
  (the UDATA zip exactly as the converter produces it, or a bare
  Data.ssx), because that is the form players have from the port,
  and edits the same bytes in place on the Xbox records before
  resealing. The Xbox record mapping the editor relies on is the
  transform's minus 4 shift applied to the copied span that
  carries the attribute block, and it is proven against the paired
  Steve samples: the 7 attribute bytes read from his converted
  Xbox save at +0xBEB equal the bytes read from his GameCube save
  at +0xBEF in all ten records, including the partially upgraded
  record 8 (35, 35, 30, 35, 35, 34, 35). The Xbox harness
  (test/xbox-editor.test.mjs) proves an unedited Xbox export is
  byte for byte the input Data.ssx (and the whole zip, entry for
  entry), and an edited one moves only the edited attribute
  blocks plus the CRC dword and the signature, with SaveMeta.xbx
  and SaveImage.xbx carried over unchanged. One slot rule
  difference between the platforms, stated plainly: the GameCube
  editor leaves a never started slot alone on the evidence of its
  FF FF FF FF name marker, but that marker has no Xbox
  counterpart (the transform writes zeros there, and game written
  Xbox saves carry zeros in that field for every record but
  record 0), so the Xbox side cannot tell a never started slot
  from a started default one and treats any record carrying a
  nonzero attribute block as editable. In the Steve save that
  makes record 4 (never started, all attributes at the 1.0
  default) editable on the Xbox side only. The block written to
  is a real attribute block carrying the game's own default
  values, and writes are clamped to the same legal range.
- **The converter's max attributes option.** The converter page
  offers this edit as a checkbox, off by default: it writes 0x37
  (55, attribute 11.0) into all 7 attribute bytes of every record
  that carries a real attribute block. The block sits in the span
  the transform copies byte for byte at minus 4, so the option
  sets the bytes on the GameCube records (at +0xBEF) before the
  transform, which lands them at Xbox +0xBEB. Slot rule: records
  whose name field starts with the FF FF FF FF unused marker, and
  records whose attribute block is all zero, are left untouched.
  The edit flows through the normal framing, so the CRC16 and the
  signature are recomputed over the edited data exactly as for a
  plain conversion. With the option off, the output is byte for
  byte the plain conversion; the test harness proves both halves
  of that statement.
- **Proven editable: profile name.** Xbox record 0 +0, up to 12
  bytes before the constant dword. A rename must also update
  SaveMeta.xbx and the folder id, which derive from the name.
- **Probable: money and earnings.** GameCube +0xE24 and +0xE3C
  (Xbox +0xE20 and +0xE38 by the shift), dwords inside the tail
  counter block (GameCube +3572..+3660), whose swap32 treatment is
  now proven against the Datel save: values like 16,620 and 755,619
  across the tester's riders, zero in the unused slot and in the
  fresh port save. The leading assignment is current money at
  +0xE24 and lifetime earnings or career score at +0xE3C. Two port
  saves bracketing one known earn or spend settle the assignment.
  A dedicated diff on 2026-12-19, run to decide whether the save
  editor could offer money editing, sharpened the pair but did
  not settle it. What the diff proves: +3620 and +3644 are the
  only two money scale dwords in the tail block (every other
  dword there is a small counter); both are zero in the unused
  slot and throughout the fresh port save, and money scale in
  every played record of the three progressed saves; and the
  +3644 value appears verbatim as one entry of the same record's
  26 entry grid in every played record checked (16 of 16 across
  the two GameCube samples, and the Datel played record shows
  the same duplication at its grid entry +2988), which the +3620
  value never does, so +3644 is a cumulative total mirrored into
  the stats grid. What it does not prove: no sample and no tester
  report records an independently known money balance for any
  record, so no offset can be checked against a known value; the
  first GameCube sample's records 2, 3 and 7 carry +3620 around
  17,000 to 20,000 with +3644 at zero, which the lifetime
  earnings reading does not explain; and which of the pair the
  game spends from is exactly what a bracketing sample would
  settle. Verdict: the save editor does not write either field.
- **Probable: the 88 entry bitfield array.** Xbox +0x124, 4 byte
  stride, first byte of each entry, bit reversed relative to the
  GameCube form at +0x128. Proven progress bearing (played riders
  set extra bits); what each entry indexes is unknown. Completing
  one named event in the port and diffing against the fresh
  baseline settles individual entries. The save editor leaves
  this array untouched: with no per entry meaning proven, any
  write to it (a peak unlock toggle, for example) would be a
  guess.
- **The 26 entry grid.** GameCube +2784..+2992 (Xbox +2780), 26
  entries of 8 bytes: an empty entry is `00 FF` then six zero
  bytes, identical on both platforms. (This span was previously
  misread as six 12 byte inventory slots at GameCube +0xB80; that
  reading is refuted, the old offset lands inside entries 20 and
  21.) What the entries hold is undecoded; their byte treatment
  is settled in the transform above.
- The Options save's leaderboard (130 entries, 20 byte stride) is
  also mapped: names and scores sit at minus 4 with an endian swap
  between the GameCube settings file and the port Options save.

## Known unknowns

- **The remaining open fields.** The crash diagnosis settled most
  of the three formerly open regions against the progressed Datel
  save. What stays open: the packed second dword of event entries
  0, 2, 4, 5, 7, 14, 15 and 16 (kept copied, least destructive);
  the second dword of entries 1, 3 and 6 (swap32 applied on family
  evidence, candidate level); the tail pair second dwords at
  GameCube +3776 and +3784 (swap32 applied, candidate level); the
  contested span at +2772..+2784 (hybrid applied, moderate
  support); and the late tail +3788..+3976 (dense packed data,
  swap16 kept as a flagged placeholder except the two proven
  copy anchors at +3860 and +3896). One
  sample settles all of them: a progressed save written by SSX3NX
  from the tester's own Steve profile, or a played PS2 save of a
  known GameCube profile.
- **The +12 dword's meaning.** The port written save carries
  01 00 00 00 in 10 of 10 records and the Datel Xbox save carries
  00 00 00 00 in 10 of 10, so the field takes both values across
  genuine saves and is not a fixed magic; the converter writes the
  value the target port writes. Whether it is a format version, a
  record type tag or a used flag cannot be decided from save
  bytes. The PS2 save is byte-identical to the Xbox save (see
  below), so the field is part of the shared layout, not an Xbox
  invention.
- **PS2 identity (corroboration, not an unknown).** The
  AmarilloNL/ssx3-recomp source imports PS2 saves (BASLUS-20772)
  into the Xbox build by copying the 39,777 data bytes verbatim
  and appending the same zero key HMAC-SHA1 signature, and its
  issue tracker confirms a played PS2 career loads with progress
  intact. So PS2 and Xbox save layouts are byte-identical, the
  signature construction is confirmed by a second implementation,
  and the GameCube difference is a single platform's divergence:
  one head dword, a constant minus 4 shift, and endianness. A
  played PS2 save would also serve as a progressed sample for the
  three open regions, since its offsets are Xbox offsets.
- **Record level validation in the guest code.** The port never
  parses the save payload itself; the recompiled game code does.
  Every acceptance check that exists in the port and kernel source
  (placement, enumeration, the SaveMeta name to folder check,
  exact sizes, CRC, signature) is enumerated and reproduced off
  hardware, and the converter's output passes all of them. The
  2026-12-18 hardware test proved the remaining point the hard
  way: the game's record parser does read field values inside the
  records, and out of family values crash it at the "checking hard
  disk" step. The corrected transform fixes the proven class; the
  candidate level fields listed above are the residual risk, and
  only a hardware load of the corrected build settles them.
- **Region.** The GameCube samples are the North America release
  (GXBE). SSX3NX is built on the PAL (European) Xbox release. If
  the two regions differ in save layout, the conversion may load
  with wrong values or not at all. Both port written samples are
  PAL lineage and are internally consistent with the Datel PAL
  anchors, which is the only bounding evidence available.
- **The reserved tail of the GameCube file.** The GameCube file has
  about 7,280 bytes after the ten records, almost all zero, with
  one unexplained nonzero field at file offset 0xE3E0 (bytes
  `08 00 00 bc 96` in the tester's file). The Xbox file has no room
  for it (records, trailer, CRC and signature fill all 39,777 data
  bytes), so it is proven not carried over; its function is
  unknown.
- **The Options save header and tail.** The GameCube settings file
  maps to the port Options save with the same minus 4 shift
  (leaderboard names and scores proven at the shift), but the 16
  byte header and the post leaderboard tail do not map byte for
  byte under copy, swap16, swap32 or per byte bit reversal, and
  no checksum relation was found; they likely hold small counts
  and state. The converter converts the options save with the
  port written header and tail verbatim (see "Resolved since the
  first version"), so the leaderboard converts fully and those
  32 bytes do not. Deciding evidence: a GameCube settings file
  and a port Options file saved in the same session, or the
  options save source.
- **XPR0 image payloads.** Game written saves carry real texture
  data in SaveImage.xbx and TitleImage.xbx; the converter's
  generated files match the port's in size and in the first 16
  header bytes, with blank texture data. No load check on them is
  known from the source.

The first real test happened on 2026-12-18 and the game crashed;
the corrected build loaded on 2026-12-19 with one defect (peaks 2
and 3 locked). The build with the +640..+656 block fixed was load
tested the same day and confirmed in game: the save loads, all
peaks are unlocked and playable, and the options save carries
its records over. The save editor (editor.html) was added on
2026-12-19 on top of the proven attribute field, and later the
same day it learned to open the Xbox save itself (the UDATA zip
or a bare Data.ssx) and to sit at the bottom of the converter
page as well; see "Save edit possibilities" for what it writes
and what it refuses to write.
