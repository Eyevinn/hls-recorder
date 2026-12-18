# hls-recorder

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![Slack](http://slack.streamingtech.se/badge.svg)](http://slack.streamingtech.se)

Node library for recording HLS Live

## Prerequisites
- nodejs >= 12.0.0

## Installation

```
npm install --save @eyevinn/hls-recorder
```

## Usage (with Eyevinn Channel Engine)

```javascript
const { HLSRecorder } = require("@eyevinn/hls-recorder");
const ChannelEngine = require("eyevinn-channel-engine");

/*
  For instructions on how to properly set up a channel engine, see:
  https://www.npmjs.com/package/eyevinn-channel-engine
*/

// First set up your channel engine instance
const assetMgr = new YourAssetManager();
const channelMgr = new YourChannelManager();

const engineOptions = {
  heartbeat: '/',
  channelManager: channelMgr
}

const engine = new ChannelEngine(assetMgr, engineOptions);

// Then use the instance as first input argument in HLSRecorder instance
const opts = {
  recordDuration: 4000, // seconds (-1 for infinite)
  windowSize: 240000, // seconds | -1 for infinite* (will fallback to Default if source is not EVENT or VOD type) | Default = 300000
  vod: true // insert EXT-X-ENDLIST on end (creating a VOD)
};
const recorder = new HLSRecorder(engine, opts);

recorder.on("mseq-increment", mseq => {
  // Do stuff with media seq
});

recorder.start(); // Start recording VOD2live stream

/** 
 * The recording can also be played back, in the form of an event Hls stream.
 *  If you want to view the recorded stream locally, then use the follwoing lines: 
 **/

// (!) Be sure to have 'restify' imported first 
recorder.setRestifyServer(restify); // Create a Restify server instance in recorder
recorder.listen(8001); // Have server listening on port 8001

// View Recorder Stream Playback at: "http://localhost:8001/live/master.m3u8"
```

## Usage (with HLS Live Stream URL)

```javascript
const { HLSRecorder } = require("@eyevinn/hls-recorder");

const source = "https://true.live.stream/hls/master.m3u8"

const opts = {
  recordDuration: 4000, // seconds | -1 for infinite | Default = -1
  windowSize: 240000, // seconds | -1 for infinite* (will fallback to Default if source is not EVENT or VOD type) | Default = 300000
  vod: true // insert EXT-X-ENDLIST on end (creating a VOD)
const recorder = new HLSRecorder(source, opts);

recorder.on("mseq-increment", mseq => {
  // Do stuff with media seq
});

recorder.start(); // Start recording live stream

/** 
 * The recording can also be played back, in the form of an event Hls stream.
 *  If you want to view the recorded stream locally, then use the follwoing lines: 
 **/

// (!) Be sure to have 'restify' imported first 
recorder.setRestifyServer(restify); // Create a Restify server instance in recorder
recorder.listen(8001); // Have server listening on port 8001

// View Recorder Stream Playback at: "http://localhost:8001/live/master.m3u8"
```
## Recorder options

The second argument to `HLSRecorder` is an options object:

| Option | Type | Description |
|--------|------|-------------|
| `recordDuration` | `number` | How long in seconds before ending the event stream (`-1` for infinite). |
| `windowSize` | `number` | Sliding window size in seconds (`-1` for infinite). |
| `vod` | `boolean` | End the recording by appending an `EXT-X-ENDLIST` tag (creating a VOD). |
| `vodRealTime` | `boolean` | If the source is a VOD, add to the recorder manifest in real time. |
| `forceMediaSequenceSync` | `boolean` | If `true` (default), every variant across all media types must share the same media-sequence before collecting; if `false`, each media type is synced independently. |
| `variantFilter` | `IVariantFilter` | Optionally restrict which **video** profiles (by bandwidth and/or resolution) and **audio/subtitle** tracks (by group-id and/or language) are fetched and advertised. When unset, all variants are kept. |

### `variantFilter` (video profile + audio/subtitle track filtering)

Limits which tracks the recorder pulls from the source master manifest.
Filtered-out tracks are neither fetched nor advertised in the regenerated
master manifest. A **video** profile is kept only if it satisfies **every**
constraint you provide (bandwidth AND resolution). An **audio** or **subtitle**
track is kept only if it satisfies its constraints (group-id AND language);
each list is an allow-list. Video, audio and subtitle are filtered
independently of each other. When `variantFilter` is omitted — or a given
section is omitted — behaviour is unchanged and all tracks of that type are
kept. If the video filter would drop every video variant, a warning is emitted
on the `hls-recorder` debug channel and the existing error behaviour is left
intact.

If an audio or subtitle filter removes an entire group that a video
`#EXT-X-STREAM-INF` references via its `AUDIO=` / `SUBTITLES=` attribute, that
dangling attribute is stripped from the stream-inf so the regenerated master
never points at a group with no advertised tracks (the video profile itself is
still advertised).

```typescript
interface IVariantFilter {
  bandwidth?: {
    min?: number;        // minimum bandwidth in bps (inclusive)
    max?: number;        // maximum bandwidth in bps (inclusive)
    allowList?: number[]; // explicit allow-list of BANDWIDTH values
  };
  resolution?: {
    minHeight?: number;  // minimum resolution height in px (inclusive)
    maxHeight?: number;  // maximum resolution height in px (inclusive)
    allowList?: string[]; // explicit allow-list of "WxH" strings, e.g. "1280x720"
  };
  audio?: {
    groupId?: string[];  // allow-list of AUDIO GROUP-ID values
    language?: string[]; // allow-list of AUDIO LANGUAGE values
  };
  subtitle?: {
    groupId?: string[];  // allow-list of SUBTITLES GROUP-ID values
    language?: string[]; // allow-list of SUBTITLES LANGUAGE values
  };
}
```

Example — keep only profiles between 800 kbps and 3 Mbps with a height of at most 720p:

```javascript
const opts = {
  recordDuration: 4000,
  vod: true,
  variantFilter: {
    bandwidth: { min: 800000, max: 3000000 },
    resolution: { maxHeight: 720 }
  }
};
const recorder = new HLSRecorder(source, opts);
```

Example — keep only an explicit set of resolutions:

```javascript
const opts = {
  variantFilter: {
    resolution: { allowList: ["1280x720", "1920x1080"] }
  }
};
```

Example — keep only English and Swedish audio from the `audio-aac` group, and only English subtitles:

```javascript
const opts = {
  variantFilter: {
    audio: { groupId: ["audio-aac"], language: ["en", "sv"] },
    subtitle: { language: ["en"] }
  }
};
```

## Stopping
To stop the recorder use:
```javascript
recorder.stop()
```
This will close the server, if listening, and will add an ENDLIST tag to the bottom of each playlist manifest


# About Eyevinn Technology

Eyevinn Technology is an independent consultant firm specialized in video and streaming. Independent in a way that we are not commercially tied to any platform or technology vendor.

At Eyevinn, every software developer consultant has a dedicated budget reserved for open source development and contribution to the open source community. This give us room for innovation, team building and personal competence development. And also gives us as a company a way to contribute back to the open source community.

Want to know more about Eyevinn and how it is to work here. Contact us at work@eyevinn.se!
