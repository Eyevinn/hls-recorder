# HLS tag/attribute pass-through audit

Prerequisite reference for epic #45 (and the gate for sibling issues #60 and #61).

This document records, for the current state of the repo, exactly which HLS tags and
attributes survive the trip from a source manifest into hls-recorder's internal `Segment`
model, which are dropped, and what it would take to pass unrecognized segment-level tags
through. It is a **documentation-only** audit — no behaviour is changed by it.

All line references to the parser are against `@eyevinn/m3u8@0.5.2` as installed under
`node_modules/@eyevinn/m3u8`, which is the version pinned by `package.json`
(`"@eyevinn/m3u8": "^0.5.2"`). The hls-recorder references are against `index.ts` at the
audited commit.

---

## 1. What hls-recorder captures vs. what `@eyevinn/m3u8` parses

### 1a. The `Segment` type (`index.ts:33-64`)

The internal per-segment model has exactly these fields:

| Field | Source HLS construct |
|-------|----------------------|
| `index` | synthetic (position) |
| `duration` | `#EXTINF` duration |
| `uri` | segment URI line |
| `endlist` | synthesized by `_addEndlistTag()` for `#EXT-X-ENDLIST` |
| `discontinuity` | `#EXT-X-DISCONTINUITY` |
| `daterange` | `#EXT-X-DATERANGE` (whole attribute dict) |
| `cue` `{in,out,cont,duration,scteData,assetData}` | `#EXT-X-CUE-OUT` / `-CONT` / `#EXT-X-CUE-IN` / `#EXT-X-ASSET` / `#EXT-OATCLS-SCTE35` |
| `key` `{method,uri,iv,format,formatVersions}` | `#EXT-X-KEY` |
| `map` `{uri,byterange}` | `#EXT-X-MAP` |
| `datetime` | `#EXT-X-PROGRAM-DATE-TIME` |
| `startOffset` `{timeOffset,precise}` | `#EXT-X-START` |

### 1b. What `_playlistItemToSegment` actually reads (`index.ts:926-1050`)

- From `playlistItem.properties`: `duration`, `uri`, `discontinuity`, `date`.
- From `playlistItem.attributes.attributes`: `daterange` (copied key-by-key, lower-cased,
  with any `*DURATION` attribute coerced to float).
- Via `playlistItem.get(...)`: `assetdata`, `cueout`, `cuein`, `cont-offset`, `cont-dur`,
  `sctedata`, `key-method`, `key-uri`, `key-iv`, `key-keyformat`, `key-keyformatversions`,
  `map-uri`, `map-byterange`, `start-timeoffset`, `start-precise`.

### 1c. The full set `@eyevinn/m3u8` parses

**Per-segment handlers** (set properties/attributes on the current `PlaylistItem`) — see
`parser.js`:

| Tag | Parser handler | Stored as | Captured by `Segment`? |
|-----|----------------|-----------|------------------------|
| `#EXTINF` | `parser.js:92` | `duration`, **`title`** | `duration` yes; **`title` NO** |
| `#EXT-X-DISCONTINUITY` | `parser.js:172` | `discontinuity` | yes |
| `#EXT-X-PROGRAM-DATE-TIME` | `parser.js:176` | `date` | yes |
| `#EXT-X-CUE-OUT` | `parser.js:180` | `cueout` | yes |
| `#EXT-X-CUE-OUT-CONT` | `parser.js:191` | `cont-offset`,`cont-dur`,`sctedata` | yes |
| `#EXT-OATCLS-SCTE35` | `parser.js:219` | `sctedata` | yes |
| `#EXT-X-CUE-IN` | `parser.js:223` | `cuein` | yes |
| `#EXT-X-ASSET` | `parser.js:227` | `assetdata` | yes |
| `#EXT-X-BYTERANGE` | `parser.js:231` | **`byteRange`** | **NO** |
| `#EXT-X-DATERANGE` | `parser.js:235` | `daterange` | yes |
| `#EXT-X-KEY` | `parser.js:253` | `key-*` | yes |
| `#EXT-X-MAP` | `parser.js:288` | `map-*` | yes |
| `#EXT-X-START` | `parser.js:304` | `start-*` | yes |

**Multivariant (master) handlers** — build `StreamItem` / `IframeStreamItem` / `MediaItem`:
`#EXT-X-STREAM-INF` (`parser.js:239`), `#EXT-X-I-FRAME-STREAM-INF` (`parser.js:243`),
`#EXT-X-MEDIA` (`parser.js:248`). These are not segments and are not run through
`_playlistItemToSegment`.

**Playlist-level recognized properties** — `M3U.set` normalizes these via `propertyMap`
(`m3u.js:176-185`): `#EXT-X-ALLOW-CACHE`, `#EXT-X-I-FRAMES-ONLY`, `#EXT-X-MEDIA-SEQUENCE`,
`#EXT-X-DISCONTINUITY-SEQUENCE`, `#EXT-X-PLAYLIST-TYPE`, `#EXT-X-TARGETDURATION`,
`#EXT-X-VERSION`, `#EXT-X-INDEPENDENT-SEGMENTS`. Of these hls-recorder only reads
`mediaSequence`, `targetDuration`, and `discontinuitySequence` (`index.ts:662-666` and the
parallel audio/subtitle blocks).

**Special-cased raw lines:** `#EXTM3U` (required first line) and `#EXT-X-ENDLIST` plus blank
lines are swallowed and never stored as properties at all (`parser.js:50-59`).

**Attribute-level vocabulary:** `AttributeList.dataTypes` (`m3u/AttributeList.js:6-45`)
enumerates the attribute keys the parser knows how to coerce (e.g. `bandwidth`, `codecs`,
`resolution`, `audio`, `group-id`, `channels`, `closed-captions`, `key-*`, `map-*`,
`start-*`, …). Any attribute key not in that table is stored with the `unknown` coercer
(`AttributeList.js:62`, `parse.unknown` at `:180`) and merely logged to `console.error`.

### 1d. The gaps (parsed but dropped, or not parsed at all)

- **`title`** from `#EXTINF` — parsed onto the item, never read into `Segment`.
- **`#EXT-X-BYTERANGE`** — parsed onto `properties.byteRange`, never read into `Segment`;
  byte-range-addressed segments therefore lose their ranges in recorder output.
- **`#EXT-X-PLACEMENT-OPPORTUNITY`** — `PlaylistItem.toString` can emit it from a
  `daiPlacementOpportunity` property (`PlaylistItem.js:71`), but **there is no parser handler
  that ever sets it**, so in practice it falls to the playlist-level unknown bucket (see §2)
  and never reaches a segment.
- **Any other `#EXT-X-*` tag with no handler** (e.g. `#EXT-X-GAP`, `#EXT-X-BITRATE`,
  `#EXT-X-PART`, `#EXT-X-PRELOAD-HINT`, `#EXT-X-SKIP`, `#EXT-X-RENDITION-REPORT`,
  `#EXT-X-SESSION-DATA`, `#EXT-X-SESSION-KEY`, `#EXT-X-SERVER-CONTROL`, `#EXT-X-PART-INF`,
  vendor `#EXT-X-...` tags) — see §2/§3.
- **Unknown attributes on the cherry-picked tags** (`#EXT-X-KEY`, `#EXT-X-MAP`,
  `#EXT-X-START`, `#EXT-X-CUE-OUT`) — discarded at parse time (see §3c).

---

## 2. Where unrecognized tags land in the parser

Every manifest line that starts with `#` is dispatched by `parseLine`:

```js
// node_modules/@eyevinn/m3u8/parser.js:75-84
m3uParser.prototype.parseLine = function parseLine(line) {
  var parts = line.slice(1).split(/:(.*)/);
  var tag   = parts[0];
  var data  = parts[1];
  if (typeof this[tag] == 'function') {
    this[tag](data, tag);
  } else {
    this.m3u.set(tag, data);          // <-- parser.js:82
  }
};
```

**Confirmed:** a tag with no handler method on the parser prototype falls to
`this.m3u.set(tag, data)` at **`parser.js:82`**. That writes to the **playlist-level** `M3U`
object. It is **not** attached to `this.currentItem` — there is no code path anywhere in the
parser that routes an unhandled tag onto the open `PlaylistItem`. Consequently the
tag's association with a specific segment is lost the moment it is parsed.

**Overwrite-on-repeat** is confirmed in `M3U.prototype.set`:

```js
// node_modules/@eyevinn/m3u8/m3u.js:26-32
M3U.prototype.set = function setProperty(key, value) {
  var tagKey = propertyMap.findByTag(key);
  if (tagKey) key = tagKey.key;
  this.properties[key] = coerce[dataTypes[key] || 'unknown'](value);   // m3u.js:29
  return this;
};
```

`this.properties` is a plain object keyed by tag name (`m3u.js:8`). A second occurrence of
the same unknown tag simply overwrites the first at `m3u.js:29` — **only the last value for a
given tag survives, and ordering across other tags/segments is not preserved**. So even the
playlist-level capture is lossy: a manifest with two different `#EXT-X-SCTE35:...` lines on
two different segments collapses to one value with no way to tell which segment it belonged to.

(For completeness: unknown **attribute** keys on items built from `parseAttributes` are stored
on the item's `AttributeList` via the `unknown` coercer — `AttributeList.js:60-65, 180-183` —
and are *not* overwrite-collapsed, because they live under the attribute key on that specific
item. The overwrite-on-repeat problem is specific to whole-tag playlist-level `M3U.set`.)

---

## 3. Classification of each gap

**(a) Playlist-level unknown tag** — no handler, lands in `M3U.properties` via
`m3u.set(tag,data)` (`parser.js:82`), overwrite-on-repeat (`m3u.js:29`), retrievable only via
`m3u.get(tag)`. hls-recorder never reads arbitrary playlist properties, so these are dropped
from recorder output regardless. Examples: `#EXT-X-SESSION-DATA`, `#EXT-X-SESSION-KEY`,
`#EXT-X-SERVER-CONTROL`, `#EXT-X-PART-INF`, `#EXT-X-SKIP`, `#EXT-X-RENDITION-REPORT`, and any
vendor `#EXT-X-*` genuinely intended at playlist scope.

**(b) Segment-level unknown tag** — a tag that *semantically* belongs to the segment it
precedes/follows but has no handler. The parser cannot represent this at all: it routes the
tag to the playlist-level bucket (same path as 3a), so the per-segment association is lost and
repeats collapse. This class also includes the two tags that *are* parsed onto the item but
dropped downstream by `Segment`/`_playlistItemToSegment` — `#EXTINF`'s `title` and
`#EXT-X-BYTERANGE`. Examples of unhandled segment-scope tags: `#EXT-X-GAP`, `#EXT-X-BITRATE`,
`#EXT-X-PART`, `#EXT-X-PRELOAD-HINT`, and `#EXT-X-PLACEMENT-OPPORTUNITY`.

**(c) Unknown attribute on a known tag** — split by which handler consumed the tag:
- `#EXT-X-STREAM-INF` / `#EXT-X-MEDIA` / `#EXT-X-I-FRAME-STREAM-INF`: the full `AttributeList`
  is retained, so unknown attributes *survive on the item* (stored via the `unknown` coercer).
  But these are master-playlist items and are never passed to `_playlistItemToSegment`, so
  they do not reach a `Segment`.
- `#EXT-X-KEY` / `#EXT-X-MAP` / `#EXT-X-START` / `#EXT-X-CUE-OUT`: the handlers cherry-pick a
  fixed set of named attributes into scalar fields (`parser.js:253-318`) and **discard any
  other attribute at parse time** — it is never stored anywhere.
- `#EXT-X-DATERANGE`: the whole attribute dict is kept (`parser.js:235`, surfaced into
  `Segment.daterange`), so unknown daterange attributes *do* pass through.

---

## 4. Feasibility of segment-level pass-through (gates #60 / #61)

**Finding: segment-level pass-through of unknown tags is NOT achievable with the existing
`@eyevinn/m3u8@0.5.2` datastruct.** Three independent limitations block it:

1. **No routing to the open item.** `parseLine` (`parser.js:79-83`) sends every unhandled tag
   to `this.m3u.set(...)` at the playlist level; there is no branch that attaches it to
   `this.currentItem`. The `PlaylistItem` API (`m3u/PlaylistItem.js`, `m3u/Item.js`) exposes
   no "extra/raw tags" slot either — `Item.properties` is a fixed set and `set()` only accepts
   known property keys or named attributes.
2. **Overwrite-on-repeat.** Even the playlist-level capture is single-valued per tag
   (`m3u.js:29`), so multiple per-segment occurrences of the same tag cannot be distinguished.
3. **No ordering / segment index.** Because unknown tags never touch the item list, there is
   no recoverable mapping from a captured value back to the segment it annotated.

Therefore pass-through requires one of:

- **(Recommended) A raw-line pre-pass inside hls-recorder.** The recorder already has the full
  raw manifest text in hand before parsing — `this.mediaManifests[bw]` (and the audio/subtitle
  equivalents) is piped into the parser at `index.ts:655-657`. A pre-pass can scan those raw
  lines, track unknown `#EXT-X-*` tags between `#EXTINF`/URI segment boundaries, and attach
  them to the matching `Segment` by index. This keeps hls-recorder self-contained: **no new
  dependency, no upstream `@eyevinn/m3u8` release, no version-bump coordination.** Model the
  carried tags as an *ordered array* on `Segment` (e.g. `extraTags?: string[]`) so repeats and
  ordering survive — a single scalar would reintroduce the overwrite problem. Manifest
  re-emission then interleaves `extraTags` at the right segment in
  `util/manifest_generator.ts`.
- **An upstream change to `@eyevinn/m3u8`** to (a) route unhandled tags to `currentItem` when
  an item is open and (b) store them in a per-item ordered list, plus the matching
  `toString`/`serialize` support. This is cleaner long-term but needs an upstream PR, a
  release, and a dependency bump here before #60/#61 can consume it — more coordination and
  slower.

**Recommendation for #60 / #61:** implement the **raw-line pre-pass in hls-recorder** with an
ordered `extraTags` array on `Segment`. Use the same pre-pass to capture playlist-level
unknown tags (class 3a) rather than `m3u.get(tag)`, since the latter still suffers
overwrite-on-repeat. Treat the upstream `@eyevinn/m3u8` change as an optional follow-up, not a
blocker.
