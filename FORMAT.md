# SSX 3 save formats and the conversion

This document records what the converter is based on: the two layouts, the
offsets that were verified against real sample files, the transform the
converter applies, and the parts that are inference or simply unknown.

Everything below was measured from two sample saves:

- A GameCube save in .gci format (North America release, a completed
  profile with the rider Mac fully upgraded), 65,600 bytes.
- An Xbox save distributed as a Datel Action Replay package (Europe,
  "Start With Max Money"), whose `Data.ssx` is 39,797 bytes.

The two samples are different profiles with different progress and from
different regions, so they cannot be diffed field by field. The converter
design rests on the structure of each format separately, plus the fact
that both describe the same game's save data at the same size scale.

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
| +0xBEF | Money as an ASCII digit string (`7777777` in every record of the sample). Not 4 byte aligned (0xBEF mod 4 = 3). |

The rest of the record is a mix of big-endian looking values, byte
fields with zero padding, and dense packed regions (for example the
bytes around +0x24 and +0x30 differ between every record and look like
bit packed data). The full field map of a record is not known. The
record period itself is certain: the money string anchors repeat at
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
and the one ASCII money string sits exactly on the 3,976 grid).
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
  same features (an ASCII money string appears in the Xbox data too,
  followed by the same kind of small paired values that follow it in
  the GameCube records). Note the alignment caveat under "Known
  unknowns": at the anchors that can be checked, Xbox record fields
  sit 4 bytes earlier than the GameCube fields.
- The Xbox is little-endian where the GameCube is big-endian.

## The transform the converter applies

1. Validate the .gci header (game code GXB?, maker 69, internal name
   game1.ssx or game2.ssx).
2. Locate the record array (expected at file offset 0x4880; verified by
   checking the money anchors, with a scan as fallback).
3. Take the ten records (39,760 bytes) as the payload.
4. Transform each record word by word (aligned 4 byte words):
   - Words touching text (the name field, the money digits, other
     plausible C strings) are copied unchanged.
   - `00 00 00 00` and `FF FF FF FF` are copied unchanged.
   - `00 00 xx xx` (a big-endian value) is reversed to little-endian.
   - `xx 00 00 00` (a byte field plus padding) is copied unchanged; it
     already reads as the same value little-endian.
   - `xx xx 00 00` is treated as two big-endian 16 bit values and each
     half is swapped.
   - Anything else (packed 32 bit words) is reversed as a whole.
5. Frame the records as a game written `Data.ssx`: append the 13
   trailer bytes (the sample's values, provisional), compute the
   CRC16 over the data and store it in the last data dword, then
   append the 20 byte signature (currently the provisional zero key
   HMAC-SHA1 candidate; see "Known unknowns").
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

The word classification in step 4 is a heuristic. The first two rules
(text, and the two endian patterns that dominate the sample) are well
supported by the data. The 16 bit pair rule and the packed word rule are
the most plausible reading, not proven facts.

## Known unknowns

- **Xbox save signature.** Data.ssx structure (measured, verified):
  39,777 bytes of game data plus a 20 byte HMAC-SHA1 signature,
  39,797 total. The data is ten 3,976 byte rider records from offset
  0, a 13 byte trailer, and a CRC16 (reflected polynomial 0xA001,
  seed 0xFBEA, over all preceding data bytes) stored in the data's
  last dword. The CRC scheme and the 0x9B61 data size are confirmed
  by the SSX3NX source (options_autoload.c) and the CRC verifies
  against the Datel sample (0xB7DA). Open: the signature key and
  construction SSX3NX accepts. The converter emits a single pass
  HMAC-SHA1 under a 16 byte all zero key, because the recomp toolkit
  zeroes the kernel signature keys and other xboxrecomp ports accept
  zero key HMAC signatures; SSX 3's exact construction (single vs
  double HMAC, and whether the XBE certificate key enters it) is
  unproven until a save written by SSX3NX itself is available as a
  test vector. The double HMAC zero key form is the next candidate.
- **The trailer bytes.** The 13 trailer bytes are twelve zeros and a
  0x04 in the only Xbox sample. Whether the 0x04 is a constant tag or
  varies with the profile, and whether the twelve zero bytes ever
  carry data, is unknown from one sample. The converter emits the
  sample's values provisionally.
- **Record alignment.** Xbox record fields sit 4 bytes earlier than
  GameCube fields at the anchors that can be checked in both samples:
  the money string (record offset +0xBEB on Xbox vs +0xBEF on
  GameCube) and the long zero run (record offset 3,118 vs 3,122), in
  all ten records on both sides. The exact point where the layouts
  diverge, somewhere in roughly the first 16 bytes of the record, is
  not pinned by the samples, and the converter's offset preserving
  transform does not yet account for the shift. Fixing it needs a
  save written by the game itself to locate the splice point.
- **Region.** The GameCube sample is the North America release (GXBE).
  SSX3NX is built on the PAL (European) Xbox release. If the two
  regions differ in save layout, the conversion may load with wrong
  values or not at all. Nothing in the samples can settle this.
- **The reserved tail.** The GameCube file has about 7,280 bytes after
  the ten records, almost all zero in the sample, with one unexplained
  nonzero field at file offset 0xE3E0. If a save stores real data there
  (for example a second profile or global progress), the converter
  currently drops it.
- **Datel packaging.** Resolved: the Datel sample is the game's own
  layout with an 8 byte `CODEJUNK` stamp at the start, re-checksummed
  and re-signed afterwards (see "The Xbox save"). The framing the
  game writes around its records is the trailer, CRC and signature
  described above, and the converter now emits all three.
- **Packed fields.** Bit packed regions inside a record may not survive
  a whole word reversal if their packing is not endian symmetric.

The first real test of all of this is loading a converted save in
SSX3NX or the recomp and seeing what the game says.
