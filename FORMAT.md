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
the `CODEJUNK` bytes, so the stamp went on before the checksum). The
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
     records the game wrote. The corresponding GameCube slot (at
     +16, where the shift places it) holds 00 00 00 00 in all 10
     records of the sample, so no GameCube byte treatment can
     produce the game written value; the converter writes the
     game written constant 1. Its meaning is unknown.
   - +20..+296: copied. Open region (the port sample is all zero
     here); see "Known unknowns".
   - +296..+640: each byte bit reversed. Proven: 86 dwords of the
     form (value byte, 0, 0, 0), value bytes mapping by bit
     reversal (0x48 to 0x12, 0xC0 to 0x03), pattern positions
     identical in all 10 record pairs.
   - +640..+2768: bytes swapped inside each 16 bit pair. Proven
     across three sub ranges with independent anchors (byte match
     0.965 to 1.000 against the port records).
   - +2768..+3020: bytes swapped inside each 16 bit pair. Open
     region (the port sample carries only a swap invariant FF
     marker grid here); swap16 applied for consistency.
   - +3020..+3062: copied. Proven by the near default record pair
     (35 bytes byte identical at minus 4; swap16 scores 0.400 on
     the same bytes). Includes the attribute block at +3055.
   - +3062..+3122: ten entries of 6 bytes; the 2 tag bytes copied,
     the 4 value bytes swapped as two 16 bit values. Proven token
     by token.
   - +3122..+3976: bytes swapped inside each 16 bit pair. The
     first part is zero on both platforms; the tail past +3575 is
     an open region (see "Known unknowns").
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
  the port and diffing settles it.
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
  (Xbox +0xE20 and +0xE38 by the shift), big-endian dwords in the
  record tail: values like 16,620 and 755,619 across the tester's
  riders, zero in the unused slot and in the fresh port save. The
  leading assignment is current money at +0xE24 and lifetime
  earnings or career score at +0xE3C. Two port saves bracketing
  one known earn or spend settle both the assignment and the tail
  treatment below.
- **Probable: the 88 entry bitfield array.** Xbox +0x124, 4 byte
  stride, first byte of each entry, bit reversed relative to the
  GameCube form at +0x128. Proven progress bearing (played riders
  set extra bits); what each entry indexes is unknown. Completing
  one named event in the port and diffing against the fresh
  baseline settles individual entries.
- **Probable: six inventory slots.** GameCube +0xB80 (Xbox
  +0xB7C), 12 bytes each; an empty slot is `00 FF` then ten zero
  bytes, byte identical across platforms at the shift. Filled slot
  internals are undecoded.
- The Options save's leaderboard (130 entries, 20 byte stride) is
  also mapped: names and scores sit at minus 4 with an endian swap
  between the GameCube settings file and the port Options save.

## Known unknowns

- **Three record regions.** The port written sample is a fresh
  profile, so three GameCube regions have no progressed Xbox
  counterpart to measure against: +20..+296 (23 event result
  entries of 12 bytes; the converter copies them, keeping the byte
  fields in place), +2768..+3020 (dense per rider data; the
  converter swaps 16 bit pairs), and the tail past +3575 (career
  counters and the money candidates; the converter maps it at
  minus 4 with 16 bit pair swaps). In all three, the placement at
  minus 4 follows the record wide proven shift; the byte treatment
  is inference from the record's proven regions, and individual
  values may come out wrong. None of the three can break the
  framing checks. Deciding evidence for all three: one game save
  written by SSX3NX from a progressed profile.
- **The +12 dword's meaning.** Its game written value (01 00 00 00)
  and position are proven from 10 of 10 game written records; the
  GameCube sample holds 0 in the corresponding slot. Whether it is
  a format version, a record type tag or a used flag cannot be
  decided from save bytes, because it never varies in the only
  Xbox sample. Independent corroboration that the field is part of
  the shared layout, not an Xbox invention: the PS2 save is
  byte-identical to the Xbox save (see below), so a PS2 save
  carries the same dword at the same offset.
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
  hardware, and the converter's output passes all of them. Whether
  the game's own record parser additionally validates field values
  inside the records cannot be read from any public source; it is
  the one check only a hardware load test settles.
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
  byte; they likely hold a checksum and small counts. The
  converter does not convert settings or Options files. Deciding
  evidence: a GameCube settings file and a port Options file saved
  in the same session, or the options save source.
- **XPR0 image payloads.** Game written saves carry real texture
  data in SaveImage.xbx and TitleImage.xbx; the converter's
  generated files match the port's in size and in the first 16
  header bytes, with blank texture data. No load check on them is
  known from the source.

The first real test of all of this is loading a converted save in
SSX3NX or the recomp and seeing what the game says.
