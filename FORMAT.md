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
CodeJunkies, and its `Data.ssx` is Datel's own packaging, not the raw
file the game writes: it starts with the ASCII marker `CODEJUNK`, the
save is named "game CODEJUNK" in its own meta file, and the payload is a
series of variable length sections (per rider anchors repeat at roughly,
but not exactly, 3,976 byte intervals, varying by up to about 18 bytes).
Because of that, the sample cannot be used to derive the raw Xbox record
layout field by field. This is stated plainly because it limits what the
converter can promise.

What can be said:

- The size class matches. A complete Xbox save data file is about
  39.7 KB; the ten GameCube records are 39,760 bytes.
- The content is the same kind of data: per rider records with the same
  features (an ASCII money string appears in the Xbox data too, at
  0x1B73 in the sample, followed by the same kind of small paired values
  that follow it in the GameCube records).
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
5. Package the result as `Data.ssx` in the UDATA tree above. The meta
   files are generated from the format (UTF-16LE text). The save folder
   id is a stable 12 hex character value derived from the profile name
   and the save contents. The two XPR0 images are generated placeholders
   with blank texture data and a header laid out like the real ones;
   they are not the game's icon art.

The word classification in step 4 is a heuristic. The first two rules
(text, and the two endian patterns that dominate the sample) are well
supported by the data. The 16 bit pair rule and the packed word rule are
the most plausible reading, not proven facts.

## Known unknowns

- **Xbox save signature.** A real Xbox signs game saves, and a save
  whose signature does not check out is treated as damaged. The
  signature covers data this converter produces, so a converted save
  would not carry a valid console signature. Whether SSX3NX or the PC
  recompilation verifies the signature at all is untested. If the save
  is rejected as damaged, this is the most likely reason.
- **Region.** The GameCube sample is the North America release (GXBE).
  SSX3NX is built on the PAL (European) Xbox release. If the two
  regions differ in save layout, the conversion may load with wrong
  values or not at all. Nothing in the samples can settle this.
- **The reserved tail.** The GameCube file has about 7,280 bytes after
  the ten records, almost all zero in the sample, with one unexplained
  nonzero field at file offset 0xE3E0. If a save stores real data there
  (for example a second profile or global progress), the converter
  currently drops it.
- **Datel packaging.** Because the only Xbox sample is Datel wrapped,
  the exact framing the Xbox game itself writes around its records is
  not directly observed. The converter emits the bare transformed
  records as `Data.ssx`, on the reasoning that the GameCube card file
  holds the game's own bare data the same way. If the Xbox game expects
  additional framing, the save will not load.
- **Packed fields.** Bit packed regions inside a record may not survive
  a whole word reversal if their packing is not endian symmetric.

The first real test of all of this is loading a converted save in
SSX3NX or the recomp and seeing what the game says.
