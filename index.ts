import { EventEmitter } from "events";
import str2stream from "string-to-stream";
import allSettled from "promise.allsettled";
import url from "url";
import { AbortController } from "abort-controller";
import { fetch, CookieJar } from "./util/node-fetch-cookies/src/";
import Debug from "debug";
const debug = Debug("hls-recorder");
const m3u8 = require("@eyevinn/m3u8");
import {
  GenerateMediaM3U8,
  GenerateAudioM3U8,
  GenerateSubtitleM3U8,
  GenerateMasterM3U8,
} from "./util/manifest_generator";
import {
  IVariantFilter,
  videoStreamItemMatchesFilter,
  mediaItemMatchesFilter,
} from "./util/variant_filter";

import {
  _handleMasterManifest,
  _handleMediaManifest,
  _handleAudioManifest,
  _handleSubtitleManifest,
  IRecData,
} from "./util/handlers.js";

export interface IRecorderOptions {
  recordDuration?: number; // how long in seconds before ending event-stream
  windowSize?: number; // sliding window size
  vod?: boolean; // end event by adding a endlist tag
  vodRealTime?: boolean; // If source is VOD add to recorder manifest in realTime.
  forceMediaSequenceSync?: boolean; // if true (default), every variant across all media types must share the same media-sequence before collecting; if false, each media type (video/audio/subtitle) is synced independently.
  variantFilter?: IVariantFilter; // optionally restrict which VIDEO profiles (by bandwidth and/or resolution) and AUDIO/SUBTITLE tracks (by group-id and/or language) are fetched and advertised. When unset, all variants are kept.
  channelId?: string; // identifies this recorder on the shared restify server. Requests to /channels/:channelId/:file are dispatched to the matching instance. Defaults to "1" when unset (backward compatible with the single-recorder setup).
}

export {
  IVariantFilter,
  IBandwidthFilter,
  IResolutionFilter,
  IMediaTrackFilter,
} from "./util/variant_filter";

export type Segment = {
  index: number | null;
  duration: number | null;
  uri: string | null;
  endlist?: boolean;
  discontinuity?: boolean;
  daterange?: any;
  cue?: {
    in: boolean;
    out: boolean;
    cont: boolean | null;
    duration: number;
    scteData: string | null;
    assetData: string | null;
  } | null;
  key?: {
    method: string;
    uri: string;
    iv: string;
    format: string;
    formatVersions: string;
  } | null;
  map?: {
    uri: string;
    byterange: string;
  } | null;
  datetime?: string | null;
  startOffset?: {
    timeOffset: number;
    precise: boolean;
  } | null;
  // Verbatim, ordered source lines for segment-level HLS tags that @eyevinn/m3u8 did not
  // recognize (and that no other Segment field already represents). They are captured by a
  // raw-line pre-pass keyed to this segment and re-emitted immediately before the segment's
  // #EXTINF/URI so unknown per-segment tags survive a record cycle in their original order.
  extraTags?: string[];
};

interface IVideoSegments {
  [bandwidth: number | string]: {
    mediaSeq: number;
    segList: Segment[];
  };
}

interface FetchResult extends IAdditionalPlaylistInfo {
  m3u: string;
  mediaSequence: number;
  // Unrecognized segment-level tags found by the raw-line pre-pass, keyed by segment index.
  extraSegmentTags?: ISegmentExtraTags;
}

interface IAudioSegments {
  [group: string]: {
    [language: string]: {
      mediaSeq: number;
      segList: Segment[];
    };
  };
}

export interface ISegments {
  video: IVideoSegments;
  audio: IAudioSegments;
  subtitle: IAudioSegments;
}

interface IPlaylists {
  video: IMediaManifestList;
  audio: IAudioManifestList;
  subtitle: IAudioManifestList;
}

interface IAudioManifestList {
  [group: string]: { [lang: string]: string };
}

interface IMediaManifestList {
  [bandwidth: number | string]: string;
}

// Ordered, verbatim unrecognized segment-level tag lines keyed by their segment's index
// within a single fetched media playlist (0-based, matching m3u.items.PlaylistItem order).
interface ISegmentExtraTags {
  [segmentIndex: number]: string[];
}

interface IMediaSegmentExtraTags {
  [bandwidth: number | string]: ISegmentExtraTags;
}

interface IAudioSegmentExtraTags {
  [group: string]: { [lang: string]: ISegmentExtraTags };
}

interface m3u {
  items: any;
  properties: any;
  get(key: string): any;
  set(key: string, value: any): any;
}
interface IAdditionalPlaylistInfo {
  independentSegments?: boolean;
  version?: number;
  // Playlist-level tags that @eyevinn/m3u8 did not recognize (kept verbatim under their raw
  // tag name, e.g. "EXT-X-FUTURE-TAG") so they can be re-emitted and survive a record cycle.
  unrecognizedTags?: { [tag: string]: any };
}

// Playlist-level property keys that @eyevinn/m3u8 recognizes (see its propertyMap). Recognized
// tags are remapped to these friendly keys in m3u.properties; anything else is stored verbatim
// under its raw tag name and is therefore an "unrecognized" playlist-level tag. Listing the
// recognized keys here lets us pass unknown tags through WITHOUT touching any handled tag.
const RECOGNIZED_PLAYLIST_PROPERTY_KEYS: Set<string> = new Set([
  "allowCache",
  "iframesOnly",
  "mediaSequence",
  "discontinuitySequence",
  "playlistType",
  "targetDuration",
  "version",
  "independentSegments",
]);

// Raw HLS tag names (as they appear in the manifest, without the leading '#' and without any
// ':value') that @eyevinn/m3u8 either recognizes as a playlist-level property or handles as a
// segment-level tag mapped onto a Segment field. The segment-level raw-line pre-pass skips
// every tag in this set so it captures ONLY genuinely unrecognized segment tags — tags not
// already represented elsewhere in the Segment model — which keeps output byte-for-byte
// unchanged for manifests that carry no unknown tags.
const RECOGNIZED_HLS_TAGS: Set<string> = new Set([
  // Playlist-level tags recognized by the parser's propertyMap.
  "EXT-X-ALLOW-CACHE",
  "EXT-X-I-FRAMES-ONLY",
  "EXT-X-MEDIA-SEQUENCE",
  "EXT-X-DISCONTINUITY-SEQUENCE",
  "EXT-X-PLAYLIST-TYPE",
  "EXT-X-TARGETDURATION",
  "EXT-X-VERSION",
  "EXT-X-INDEPENDENT-SEGMENTS",
  // Segment-level tags the parser has handlers for (each already mapped onto a Segment field,
  // except EXT-X-BYTERANGE which the parser consumes; see docs/hls-tag-audit.md).
  "EXT-X-DISCONTINUITY",
  "EXT-X-PROGRAM-DATE-TIME",
  "EXT-X-CUE-OUT",
  "EXT-X-CUE-OUT-CONT",
  "EXT-OATCLS-SCTE35",
  "EXT-X-CUE-IN",
  "EXT-X-ASSET",
  "EXT-X-BYTERANGE",
  "EXT-X-DATERANGE",
  "EXT-X-KEY",
  "EXT-X-MAP",
  "EXT-X-START",
]);
const enum PlayheadState {
  IDLE = 0,
  RUNNING = 1,
  STOPPED = 2,
  CRASHED = 3,
}

export enum PlaylistType {
  NONE = 0,
  VOD = 1,
  LIVE = 2,
  EVENT = 3,
}
export interface IMseqIncrementEventPayload {
  allPlaylistSegments: ISegments;
  type: PlaylistType;
  cookieJar: CookieJar;
  sessionId?: string;
}

const FAIL_TIMEOUT: number = 3000;
const DEFAULT_MAX_WINDOW_SIZE: number = 5 * 60;

interface ISharedRestifyServer {
  server: any;
  listeningPorts: Set<number>;
  // Registry of every HLSRecorder sharing this server, keyed by channelId. The route
  // handlers (registered once, see `routesRegistered`) use it to dispatch each request to
  // the recorder that owns the requested channel instead of closing over a single instance.
  recorders: Map<string, HLSRecorder>;
  // Whether the shared route handlers have already been attached. Guards against re-adding
  // them when additional recorder instances register on the same server.
  routesRegistered: boolean;
}

// Module-level singleton: every HLSRecorder instance in the same process shares ONE
// restify server. It is created lazily (with its query-parser plugin) by the first
// setRestifyServer() caller; later callers reuse it. `listeningPorts` records which
// ports the shared server has already been bound to so listen(port) binds at most once
// per port. `recorders` maps each registered instance's channelId to the instance so the
// shared route handlers can resolve the correct recorder per request. Reference-counted
// teardown (#66): stop() unregisters its instance and only closes the server when it was the
// last one registered, then resets this holder to null so the next setRestifyServer() rebuilds.
let sharedRestifyServer: ISharedRestifyServer | null = null;

// Resolve the recorder that owns a channel-scoped request (`/channels/:channelId/:file`).
// Primarily keyed on the channelId from the path. As a backward-compatible fallback, when a
// single recorder is registered it is returned regardless of the channelId in the path - the
// channel param was effectively ignored for a lone recorder before the registry existed, so
// the single-recorder response is preserved exactly. Returns null when the channel is unknown
// and more than one recorder is registered (an ambiguous request the caller must reject).
function _resolveRecorderByChannel(channelId: string): HLSRecorder | null {
  if (!sharedRestifyServer) {
    return null;
  }
  const recorders = sharedRestifyServer.recorders;
  const direct = recorders.get(channelId);
  if (direct) {
    return direct;
  }
  if (recorders.size === 1) {
    return recorders.values().next().value;
  }
  return null;
}

// Resolve the recorder for the channel-agnostic `/live/:file` route. With exactly one recorder
// registered it returns that sole instance (preserving the original single-recorder behaviour).
// With more than one recorder the request is ambiguous - there is no channelId to disambiguate -
// so null is returned and the caller responds with a clear error pointing at the channel-scoped
// route. Returns null when no recorder is registered.
function _resolveSoleRecorder(): HLSRecorder | null {
  if (!sharedRestifyServer || sharedRestifyServer.recorders.size !== 1) {
    return null;
  }
  return sharedRestifyServer.recorders.values().next().value;
}
/*
         ___
       [|   |=|{)__
        |___| \/   )
HLS      /|\      /|
Recorder/ | \     | \
*/
export class HLSRecorder extends EventEmitter {
  timeCompensation: boolean;
  targetWindowSize: number;
  currentWindowSize: number;
  targetRecordDuration: number;
  currentRecordDuration: number;
  addEndTag: boolean;
  forceMediaSequenceSync: boolean;
  variantFilter?: IVariantFilter;
  channelId: string;
  segments: ISegments;
  subtitleManifests: IAudioManifestList;
  audioManifests: IAudioManifestList;
  mediaManifests: IMediaManifestList;
  // Unrecognized segment-level tags for the most recently fetched source playlists, keyed the
  // same way as the manifest lists above and by segment index within each playlist.
  mediaSegmentExtraTags: IMediaSegmentExtraTags;
  audioSegmentExtraTags: IAudioSegmentExtraTags;
  subtitleSegmentExtraTags: IAudioSegmentExtraTags;
  masterManifest: any;
  playheadState: PlayheadState;
  prevSourceMediaSeq: number;
  prevSourceSegCount: number;
  recorderM3U8TargetDuration: number;
  recorderM3U8MseqCount: number;
  recorderM3U8DseqCount: number;
  liveMasterUri: string | null;
  livePlaylistUris: IPlaylists | null;
  sourcePlaylistType: PlaylistType;
  sourceMasterManifest: string;
  sourceMediaManifestURIs: any;
  sourceAudioManifestURIs: any;
  server: any;

  engine: any; // TODO: use channel engine type defs
  cookieJar: CookieJar;
  serverStartTime: number | undefined;
  discontinuitySequence: any;
  serverStarted: boolean;
  shouldEmitt: boolean | null;
  currSourceSegCount: number;
  additionalSourcePlaylistInfo: IAdditionalPlaylistInfo;
  sessionId?: string;

  constructor(source: any, opts: IRecorderOptions, sessionId?: string) {
    super();
    this.serverStarted = false;
    this.sessionId = sessionId;
    this.cookieJar = new CookieJar();
    this.targetWindowSize = opts.windowSize ? opts.windowSize : -1;
    this.targetRecordDuration = opts.recordDuration ? opts.recordDuration : -1;
    this.addEndTag = opts.vod ? opts.vod : false;
    this.forceMediaSequenceSync =
      opts.forceMediaSequenceSync !== undefined ? opts.forceMediaSequenceSync : true;
    this.variantFilter = opts.variantFilter;
    this.channelId = opts.channelId ? opts.channelId : "1";
    if (typeof source === "string") {
      if (source.match(/.m3u8/)) {
        this.liveMasterUri = source;
        this.livePlaylistUris = {
          video: {},
          audio: {},
          subtitle: {},
        };
      } else {
        throw new Error("Invalid source URI!");
      }
    } else {
      // Assume user sends a channel-engine instance as input arg
      this.engine = source;
      this.liveMasterUri = null;
      this.livePlaylistUris = null;
    }

    this.timeCompensation = false;
    this.currentWindowSize = 0;
    this.currentRecordDuration = 0;
    this.shouldEmitt = null;
    this.prevSourceMediaSeq = 0;
    this.prevSourceSegCount = 0;
    this.currSourceSegCount = 0;
    this.recorderM3U8TargetDuration = 0;
    this.recorderM3U8MseqCount = 0;
    this.recorderM3U8DseqCount = 0;
    this.playheadState = PlayheadState.IDLE;
    this.additionalSourcePlaylistInfo = {};

    this.sourceMasterManifest = "";
    this.sourceMediaManifestURIs = {};
    this.sourceAudioManifestURIs = {};
    this.sourcePlaylistType = PlaylistType.NONE;

    this.masterManifest = "";
    this.mediaManifests = {};
    this.audioManifests = {};
    this.subtitleManifests = {};
    this.mediaSegmentExtraTags = {};
    this.audioSegmentExtraTags = {};
    this.subtitleSegmentExtraTags = {};
    this.segments = {
      video: {},
      audio: {},
      subtitle: {},
    };
    let recorderConfigs = {
      Source: this.engine ? "Channel Engine" : source,
      Options: opts,
    };
    debug(`Recorder Configs->: ${JSON.stringify(recorderConfigs, null, 2)}`);
  }

  // ----------------------
  // -= Public functions =-
  // ----------------------

  setRestifyServer(restify: any) {
    // Setup Server [!]
    // Lazily create a single shared restify server for the whole process. The first
    // caller creates the server (and its query-parser plugin) and registers the routes;
    // subsequent callers reuse the existing singleton instead of spinning up their own.
    if (!sharedRestifyServer) {
      const server = restify.createServer();
      server.use(restify.plugins.queryParser());
      sharedRestifyServer = {
        server,
        listeningPorts: new Set<number>(),
        recorders: new Map<string, HLSRecorder>(),
        routesRegistered: false,
      };
    }
    this.server = sharedRestifyServer.server;
    this.serverStartTime = Date.now();
    // Register this instance so the shared route handlers can dispatch requests to it.
    this.register();
    // Attach the route handlers exactly once, no matter how many recorders register. The
    // handlers resolve the target recorder from the registry per request (keyed on channelId)
    // rather than closing over a single instance's state (#65).
    if (!sharedRestifyServer.routesRegistered) {
      this._setupRoutes();
      sharedRestifyServer.routesRegistered = true;
    }
  }

  // Add this instance to the shared server's registry under its channelId. Called from
  // setRestifyServer(); exposed so callers can re-register after a manual unregister if needed.
  register() {
    if (sharedRestifyServer) {
      sharedRestifyServer.recorders.set(this.channelId, this);
    }
  }

  // Remove this instance from the shared server's registry so its channel stops resolving.
  // stop() calls this as the first step of its reference-counted teardown (#66). The guard
  // avoids evicting a different instance that has since taken over the same channelId.
  unregister() {
    if (sharedRestifyServer && sharedRestifyServer.recorders.get(this.channelId) === this) {
      sharedRestifyServer.recorders.delete(this.channelId);
    }
  }

  private _setupRoutes() {
    // The target recorder is resolved from the registry per request and passed in, so the
    // handler always reads the state of the recorder that owns the requested channel rather
    // than a single captured `this`.
    const handleMasterRoute = async (recorder: HLSRecorder, req: any, res: any, next: any) => {
      debug(req.params);
      let m;
      if (req.params.file.match(/master.m3u8/)) {
        await _handleMasterManifest(req, res, next, recorder.masterManifest);
      } else if ((m = req.params.file.match(/master(\d+).m3u8/))) {
        req.params[0] = m[1];
        let data: IRecData = {
          mseq: recorder.recorderM3U8MseqCount,
          dseq: recorder.recorderM3U8DseqCount,
          targetDuration: recorder.recorderM3U8TargetDuration,
          allSegments: recorder.segments,
          playlistType: recorder.sourcePlaylistType,
        };
        await _handleMediaManifest(req, res, next, data);
      } else if ((m = req.params.file.match(/master-(\S+)track_(\S+)_(\S+).m3u8/))) {
        req.params[0] = m[2];
        req.params[1] = m[3];
        let data: IRecData = {
          mseq: recorder.recorderM3U8MseqCount,
          dseq: recorder.recorderM3U8DseqCount,
          targetDuration: recorder.recorderM3U8TargetDuration,
          allSegments: recorder.segments,
          playlistType: recorder.sourcePlaylistType,
        };
        if (m[1] === "audio") {
          await _handleAudioManifest(req, res, next, data);
        } else if (m[1] === "sub") {
          await _handleSubtitleManifest(req, res, next, data);
        }
      }
    };

    // Respond when a shared-server request cannot be resolved to a single recorder.
    const sendUnresolved = (res: any, status: number, message: string, next: any) => {
      res.sendRaw(status, Buffer.from(message, "utf8"), {
        "Content-Type": "text/plain;charset=UTF-8",
        "Access-Control-Allow-Origin": "*",
      });
      next();
    };

    this.server.get("/", (req: any, res: any, next: any) => {
      debug("req.url=" + req.url);
      res.send(200);
      next();
    });
    this.server.get("/live/:file", async (req: any, res: any, next: any) => {
      // Channel-agnostic route: resolves to the sole registered recorder. With more than one
      // recorder sharing the server the request is ambiguous, so respond 400 and point the
      // caller at the channel-scoped route.
      const recorder = _resolveSoleRecorder();
      if (!recorder) {
        await sendUnresolved(
          res,
          400,
          "Ambiguous request: multiple recorders share this server. Use /channels/:channelId/:file",
          next
        );
        return;
      }
      await handleMasterRoute(recorder, req, res, next);
    });
    this.server.get("/channels/:channelId/:file", async (req: any, res: any, next: any) => {
      req.query["channel"] = req.params.channelId;
      // Channel-scoped route: dispatch to the recorder registered under this channelId (with a
      // single-recorder fallback, see _resolveRecorderByChannel).
      const recorder = _resolveRecorderByChannel(req.params.channelId);
      if (!recorder) {
        await sendUnresolved(res, 404, `No recorder registered for channel ${req.params.channelId}`, next);
        return;
      }
      await handleMasterRoute(recorder, req, res, next);
    });
  }

  listen(port: number) {
    // Bind the shared server at most once per port. If some instance has already started
    // listening on this port, later calls are no-ops that still mark this instance served.
    if (sharedRestifyServer && !sharedRestifyServer.listeningPorts.has(port)) {
      sharedRestifyServer.listeningPorts.add(port);
      this.server.listen(port, () => {
        debug(`${this.server.name} listening at ${this.server.url}`);
      });
    }
    this.serverStarted = true;
  }

  start() {
    return new Promise<string>(async (resolve, reject) => {
      try {
        if (this.engine) {
          this.engine.start();
          await this._timer(3000);
        }
        // Try to require manifest at set interval
        await this.startPlayhead();
        resolve("Success");
      } catch (err) {
        this.emit("error", err);
        reject("Something went Wrong!: " + new Error(JSON.stringify(err)));
      }
    });
  }

  stop() {
    return new Promise<string>(async (resolve, reject) => {
      try {
        debug("Stopping HLS Recorder");
        if (this.sourcePlaylistType !== PlaylistType.VOD) {
          this.stopPlayhead();
          debug(`Stopping Playhead, creating a VOD, and shutting down the server...`);
          if (Object.keys(this.segments["video"]).length > 0) {
            this._addEndlistTag();
            this.emit("mseq-increment", {
              allPlaylistSegments: this.segments,
              type: this.sourcePlaylistType,
              cookieJar: this.cookieJar,
              sessionId: this.sessionId,
            });
          }
        }
        if (this.serverStarted) {
          // Reference-counted teardown of the shared singleton server (#66). Drop this instance
          // from the registry first; its channel then stops resolving, but the server keeps
          // serving any other recorders still registered on it.
          this.unregister();
          const onSharedServer =
            !!sharedRestifyServer && this.server === sharedRestifyServer.server;
          if (onSharedServer && sharedRestifyServer!.recorders.size > 0) {
            // Other recorders are still using the shared server - leave it running for them.
            debug(
              `Server left running for ${
                sharedRestifyServer!.recorders.size
              } other recorder(s) [${new Date().toISOString()}]`
            );
          } else {
            // Last recorder on the shared server (or a non-shared/legacy server that was never
            // registered) - close it exactly as before.
            this.server.close();
            // Reset the module-level singleton so a subsequent setRestifyServer() cleanly builds
            // a fresh server with its own listeningPorts/routesRegistered lifecycle.
            if (onSharedServer) {
              sharedRestifyServer = null;
            }
            debug(`Server Closed! [${new Date().toISOString()}]`);
          }
          this.serverStarted = false;
        }
        resolve("Success");
      } catch (err) {
        this.emit("error", err);
        reject("Something went wrong when stopping the recorder!: " + JSON.stringify(err));
      }
    });
  }

  async startPlayhead(): Promise<void> {
    // Init playhead state
    this.playheadState = PlayheadState.RUNNING as PlayheadState;
    try {
      // Pre-load
      await this._loadAllManifest();

      // If already a VOD, stop playhead and emitt segments
      if (this.sourcePlaylistType === PlaylistType.VOD) {
        debug("Source is a VOD. Playhead going to stop.");
        this.emit("mseq-increment", {
          allPlaylistSegments: this.segments,
          type: this.sourcePlaylistType,
          cookieJar: this.cookieJar,
          sessionId: this.sessionId,
        });
        this.stopPlayhead();
      }
    } catch (err) {
      console.error(err);
      this.emit("error", err);
      this.playheadState = PlayheadState.STOPPED;
    }
    debug(`Playhead started`);
    while (this.playheadState !== (PlayheadState.CRASHED as PlayheadState)) {
      try {
        if (this.playheadState === (PlayheadState.STOPPED as PlayheadState)) {
          debug(`Playhead Stopped!`);
          return;
        }
        // Let the playhead move at an interval set according to newest segment duration
        let segmentDurationMs: any = 6000;
        let videoBws = Object.keys(this.segments["video"]);
        let segmentCount = this.segments["video"][videoBws[0]].segList.length;
        if (videoBws.length > 0 && segmentCount > 0) {
          let lastIdx = segmentCount - 1;
          let segItem = this.segments["video"][videoBws[0]].segList[lastIdx];
          if (segItem.duration) {
            segmentDurationMs = segItem.duration * 1000;
          }
        }

        // Fetch Source Manifests
        const tsIncrementBegin = Date.now();
        await this._loadAllManifest();
        const tsIncrementEnd = Date.now();
        // Is the Event over? Case 1
        if (this.sourcePlaylistType === PlaylistType.VOD) {
          debug(
            "Source has become a VOD. And vodRealTime Config is false.",
            "Procceeding to stop Playhead and create a VOD..."
          );
          if (this.playheadState === (PlayheadState.RUNNING as PlayheadState)) {
            this.emit("mseq-increment", {
              allPlaylistSegments: this.segments,
              type: this.sourcePlaylistType,
              cookieJar: this.cookieJar,
              sessionId: this.sessionId,
            });
          }
          this.stopPlayhead();
          continue;
        }
        // Is the Event over? Case 2
        if (
          this.targetRecordDuration !== -1 &&
          this.currentRecordDuration >= this.targetRecordDuration
        ) {
          debug(
            `Target Recording Duration of ${
              this.targetRecordDuration
            } is Reached. Stopping Playhead ${this.addEndTag ? "and creating a VOD..." : ""}`
          );
          if (this.addEndTag) {
            this.sourcePlaylistType = PlaylistType.VOD;
            this._addEndlistTag();
            if (this.playheadState === (PlayheadState.RUNNING as PlayheadState)) {
              this.emit("mseq-increment", {
                allPlaylistSegments: this.segments,
                type: this.sourcePlaylistType,
                cookieJar: this.cookieJar,
                sessionId: this.sessionId,
              });
            }
          }
          this.stopPlayhead();
          continue;
        }

        // Set the timer
        let tickInterval = 0;
        tickInterval = segmentDurationMs - (tsIncrementEnd - tsIncrementBegin);
        tickInterval = tickInterval < 2 ? 2 : tickInterval;
        if (this.playheadState === (PlayheadState.RUNNING as PlayheadState)) {
          debug(`Playhead going to ping again after ${tickInterval}ms`);
          await this._timer(tickInterval);
        }
      } catch (err) {
        debug(`Playhead consumer crashed`);
        console.error(err);
        this.emit("error", err);
        this.playheadState = PlayheadState.CRASHED as PlayheadState;
      }
    }
  }

  stopPlayhead(): void {
    debug(`Initialize Stopping of Playhead.`);
    this.playheadState = PlayheadState.STOPPED as PlayheadState;
  }

  async getMasterM3U8() {
    debug(`Master Manifest Requested`);
    return this.masterManifest;
  }

  getAdditionalSourcePlaylistInfo() {
    return this.additionalSourcePlaylistInfo;
  }

  async createMediaM3U8(bw: number, segments: ISegments) {
    let data: IRecData = {
      mseq: this.recorderM3U8MseqCount,
      dseq: this.recorderM3U8DseqCount,
      targetDuration: this.recorderM3U8TargetDuration,
      allSegments: segments,
    };
    return await GenerateMediaM3U8(bw, data);
  }

  async createAudioM3U8(group: string, lang: string, segments: ISegments) {
    let data: IRecData = {
      mseq: this.recorderM3U8MseqCount,
      dseq: this.recorderM3U8DseqCount,
      targetDuration: this.recorderM3U8TargetDuration,
      allSegments: segments,
    };
    return await GenerateAudioM3U8(group, lang, data);
  }

  async createSubtitleM3U8(group: string, lang: string, segments: ISegments) {
    let data: IRecData = {
      mseq: this.recorderM3U8MseqCount,
      dseq: this.recorderM3U8DseqCount,
      targetDuration: this.recorderM3U8TargetDuration,
      allSegments: segments,
    };
    return await GenerateSubtitleM3U8(group, lang, data);
  }
  // -----------------------
  // -= Private functions =-
  // -----------------------
  async _loadAllManifest(): Promise<void> {
    try {
      if (this.engine) {
        await this._getEngineManifests();
      } else {
        await this._getLiveManifests();
      }
      await this._loadM3u8Segments();
      if (this.targetWindowSize !== -1) {
        debug(
          `Current Window Size-> [ ${this.currentWindowSize} ] seconds. Target Window Size-> [${this.targetWindowSize}]`
        );
      }
      if (this.targetRecordDuration !== -1) {
        debug(
          `Current Recording Duration-> [ ${this.currentRecordDuration} ] seconds. Target Recording Duration-> [${this.targetRecordDuration}]`
        );
      }

      if (!this.segments["video"][Object.keys(this.segments["video"])[0]]) {
        throw new Error("Unsuccessful when reaching HLS Source URL");
      }

      this.prevSourceSegCount = this.currSourceSegCount;

      // Determine if time to emitt event. New Segments may have been pushed.
      if (this.shouldEmitt) {
        // If type VOD then Emitt at outer level. NOT here!
        if (
          this.sourcePlaylistType !== PlaylistType.VOD &&
          this.playheadState === (PlayheadState.RUNNING as PlayheadState)
        ) {
          this.emit("mseq-increment", {
            allPlaylistSegments: this.segments,
            type: this.sourcePlaylistType,
            cookieJar: this.cookieJar,
            sessionId: this.sessionId,
          });
        }
        this.shouldEmitt = false;
      }
      debug(`Iteration of '_loadAllManifest()' done`);
    } catch (err) {
      debug(`Error when loading all manifests!`);
      return Promise.reject(err);
    }
  }

  async _getEngineManifests(): Promise<void> {
    const channelId = "1"; // (Read from options maybe?)
    try {
      if (this.sourceMasterManifest === "") {
        this.sourceMasterManifest = await this.engine.getMasterManifest(channelId);
        this.masterManifest = this.sourceMasterManifest;
      }
      this.mediaManifests = await this.engine.getMediaManifests(channelId);
      this.audioManifests = await this.engine.getAudioManifests(channelId);
    } catch (err) {
      debug(`Error: Issue retrieving manifests from engine! ${err}`);
      return Promise.reject(err);
    }
  }

  async _getLiveManifests(): Promise<void> {
    try {
      if (this.sourceMasterManifest === "") {
        debug(`Going to fetch Live Master Manifest!`);
        // Load & Parse all Media Manifest URIs from Master. Set value in sourceMasterManifest
        const parserData = await this._fetchAndParseMasterManifest(this.liveMasterUri);
        this.livePlaylistUris = parserData.playlistURIs;
        if (parserData.masterM3U === -1) {
          this.masterManifest = "";
        } else {
          this.masterManifest = await GenerateMasterM3U8(parserData.masterM3U, this.variantFilter);
        }
      }
      await this._fetchAllPlaylistManifest();

      return;
    } catch (err) {
      debug(`Failed to fetch Live Master Manifest! ${err}`);
      return Promise.reject(err);
    }
  }

  // -= M3U8 Load & Parser Functions =-
  async _loadM3u8Segments(): Promise<void> {
    let loadPromises: Promise<void>[] = [];
    // For each bandwidth...
    const bandwidths = Object.keys(this.mediaManifests);
    bandwidths.forEach((bw) => {
      loadPromises.push(this._loadMediaSegments(parseInt(bw)));
    });
    // For each audio group...
    const audioGroups = Object.keys(this.audioManifests);
    audioGroups.forEach((group) => {
      const audioLangs = Object.keys(this.audioManifests[group]);
      // For each language track...
      for (let i = 0; i < audioLangs.length; i++) {
        const lang = audioLangs[i];
        loadPromises.push(this._loadAudioSegments(group, lang));
      }
    });
    // For each subtitle group...
    const subtitleGroups = Object.keys(this.subtitleManifests);
    subtitleGroups.forEach((group) => {
      const subtitleLangs = Object.keys(this.subtitleManifests[group]);
      // For each language track...
      for (let i = 0; i < subtitleLangs.length; i++) {
        const lang = subtitleLangs[i];
        loadPromises.push(this._loadSubtitleSegments(group, lang));
      }
    });
    await Promise.all(loadPromises);
    // Post-loading: Window Size
    if (this.targetWindowSize !== -1) {
      const segRemovalData = this._retainWindowSize();
      this.recorderM3U8MseqCount += segRemovalData.segmentsReleased;
      debug(
        `Recorders internal media-sequence count ${
          segRemovalData.segmentsReleased === 0
            ? "is unchanged"
            : `now at: [ ${this.recorderM3U8MseqCount} ]`
        }`
      );
      if (segRemovalData.discontinuityTagsReleased !== 0) {
        this.recorderM3U8DseqCount += segRemovalData.discontinuityTagsReleased;
        debug(
          `Recorders internal discontinuity-sequence count now at: [ ${this.recorderM3U8DseqCount} ]`
        );
      }
    }
    // Post-loading: Endlist
    if (this.sourcePlaylistType === PlaylistType.VOD) {
      this._addEndlistTag();
    } else if (this.sourcePlaylistType === PlaylistType.LIVE) {
      // If no window size was entered by the user and HLS Stream type is Live,
      // then default a window size of 5 min.
      if (this.targetWindowSize === -1) {
        this.targetWindowSize = DEFAULT_MAX_WINDOW_SIZE;
        this.currentWindowSize = this._getCurrentWindowSize();
      }
    }
    debug(`Segment loading successful!`);
  }

  async _loadMediaSegments(bw: number): Promise<void> {
    const parser = m3u8.createStream();
    let m3uString = this.mediaManifests[bw];
    str2stream(m3uString).pipe(parser);

    return new Promise<void>((resolve, reject) => {
      parser.on("m3u", (m3u: any) => {
        let startIdx = 0;
        const sourceMediaSeq = m3u.get("mediaSequence");
        this.currSourceSegCount = m3u.items.PlaylistItem.length;
        this.recorderM3U8TargetDuration = m3u.get("targetDuration");
        if (m3u.get("discontinuitySequence")) {
          this.discontinuitySequence = m3u.get("discontinuitySequence");
        }
        // Calculate Start Index
        if (this.sourcePlaylistType !== PlaylistType.LIVE) {
          // Compare by segment amount
          if (this.segments["video"][bw] && this.segments["video"][bw].segList) {
            let storedSegCount = this.segments["video"][bw].segList.length;
            let countDiff = this.currSourceSegCount - storedSegCount;
            startIdx =
              this.currSourceSegCount - countDiff < 0 ? 0 : this.currSourceSegCount - countDiff;
          }
        } else {
          // Compare by mseq counts and segment amount
          if (this.segments["video"][bw] && this.segments["video"][bw].mediaSeq !== undefined) {
            const segCountDiff = this.currSourceSegCount - this.prevSourceSegCount;
            const mseqDiff = sourceMediaSeq - this.segments["video"][bw].mediaSeq;
            let pushAmount;
            // Calculate Offset
            if (segCountDiff + mseqDiff < 0) {
              pushAmount = 0;
              debug(`pushAmount:[${segCountDiff + mseqDiff}] -> 0`);
            } else {
              pushAmount = segCountDiff + mseqDiff;
            }
            // Assign Start Index Value
            startIdx =
              this.currSourceSegCount - pushAmount < 0 ? 0 : this.currSourceSegCount - pushAmount;

            debug(
              `mseqDiff:[${mseqDiff}] segCountDiff:[${segCountDiff}] pushAmount:[${pushAmount}] startIdx:[${startIdx}] of [${this.currSourceSegCount}]`
            );
            // Update stored mseq
            this.segments["video"][bw].mediaSeq = sourceMediaSeq;
          }
        }

        // For each 'new' playlist item...
        for (let i = startIdx; i < m3u.items.PlaylistItem.length; i++) {
          const playlistItem = m3u.items.PlaylistItem[i];
          // Init first time.
          if (!this.segments["video"][bw]) {
            this.segments["video"][bw] = {
              mediaSeq: sourceMediaSeq,
              segList: [],
            };
          }

          // Get the new Segment Item Index Number.
          let segIdx: number | null = this._getNextSegmentIndex(this.segments["video"][bw].segList);

          // Build new Segment Item
          let segment;
          if (this.livePlaylistUris) {
            let baseURL = "";
            const m = this.livePlaylistUris["video"][bw].match(/^(.*)\/.*?$/);
            if (m) {
              baseURL = m[1] + "/";
            }
            segment = this._playlistItemToSegment(playlistItem, segIdx, baseURL);
          } else {
            segment = this._playlistItemToSegment(playlistItem, segIdx);
          }
          // Carry over any unrecognized segment-level tags captured for this source segment
          // (keyed by its index within this fetched playlist) so they round-trip verbatim.
          const videoExtraTags = this.mediaSegmentExtraTags?.[bw]?.[i];
          if (videoExtraTags && videoExtraTags.length > 0) {
            segment.extraTags = videoExtraTags;
          }
          // Push new segment
          this.segments["video"][bw].segList.push(segment);
          // Allow for event to be emitted when done
          if (!this.shouldEmitt) {
            this.shouldEmitt = true;
          }
          // Lastly...
          // Update current recording duraiton & window size (seconds). Only needed for 1 profile/stream type.
          if (bw === parseInt(Object.keys(this.segments["video"])[0])) {
            if (this.targetRecordDuration !== -1) {
              this.currentRecordDuration += !segment.duration ? 0 : segment.duration;
            }
            if (this.targetWindowSize !== -1) {
              this.currentWindowSize += !segment.duration ? 0 : segment.duration;
            }
          }
        }
        resolve();
      });
      parser.on("error", (exc: any) => {
        reject(exc);
      });
    });
  }

  async _loadAudioSegments(audioGroup: string, audioLanguage: string): Promise<void> {
    const parser = m3u8.createStream();
    let m3uString = this.audioManifests[audioGroup][audioLanguage];
    str2stream(m3uString).pipe(parser);

    return new Promise<void>((resolve, reject) => {
      parser.on("m3u", (m3u: any) => {
        let startIdx = 0;
        const sourceMediaSeq = m3u.get("mediaSequence");
        const sourceSegCount = m3u.items.PlaylistItem.length;
        if (m3u.get("discontinuitySequence")) {
          this.discontinuitySequence = m3u.get("discontinuitySequence");
        }
        if (this.sourcePlaylistType !== PlaylistType.LIVE) {
          // Compare segment amount
          if (
            this.segments["audio"][audioGroup] &&
            this.segments["audio"][audioGroup][audioLanguage] &&
            this.segments["audio"][audioGroup][audioLanguage].segList
          ) {
            let storedSegCount = this.segments["audio"][audioGroup][audioLanguage].segList.length;
            let countDiff = sourceSegCount - storedSegCount;
            startIdx = sourceSegCount - countDiff < 0 ? 0 : sourceSegCount - countDiff;
          }
        } else {
          // Compare mseq counts
          if (
            this.segments["audio"][audioGroup] &&
            this.segments["audio"][audioGroup][audioLanguage] &&
            this.segments["audio"][audioGroup][audioLanguage].mediaSeq !== undefined
          ) {
            const segCountDiff = sourceSegCount - this.prevSourceSegCount;
            const mseqDiff =
              sourceMediaSeq - this.segments["audio"][audioGroup][audioLanguage].mediaSeq;
            let pushAmount;
            // Calculate Offset
            if (segCountDiff + mseqDiff < 0) {
              pushAmount = 0;
            } else {
              pushAmount = segCountDiff + mseqDiff;
            }
            // Assign Start Index Value
            startIdx = sourceSegCount - pushAmount < 0 ? 0 : sourceSegCount - pushAmount;
            // Update stored mseq
            this.segments["audio"][audioGroup][audioLanguage].mediaSeq = sourceMediaSeq;
          }
        }
        // For each 'new' playlist item...
        for (let i = startIdx; i < m3u.items.PlaylistItem.length; i++) {
          const playlistItem = m3u.items.PlaylistItem[i];
          // Init first time.
          if (!this.segments["audio"][audioGroup]) {
            this.segments["audio"][audioGroup] = {};
          }
          if (!this.segments["audio"][audioGroup][audioLanguage]) {
            this.segments["audio"][audioGroup][audioLanguage] = {
              mediaSeq: sourceMediaSeq,
              segList: [],
            };
          }
          // Get Next Segment Index Number
          let segIdx: number | null = this._getNextSegmentIndex(
            this.segments["audio"][audioGroup][audioLanguage].segList
          );
          // Build Segment Item
          let audioSegment;
          if (this.livePlaylistUris) {
            const baseURL = this.livePlaylistUris["audio"][audioGroup][audioLanguage];
            audioSegment = this._playlistItemToSegment(playlistItem, segIdx, baseURL);
          } else {
            audioSegment = this._playlistItemToSegment(playlistItem, segIdx);
          }
          // Carry over any unrecognized segment-level tags captured for this source segment.
          const audioExtraTags = this.audioSegmentExtraTags?.[audioGroup]?.[audioLanguage]?.[i];
          if (audioExtraTags && audioExtraTags.length > 0) {
            audioSegment.extraTags = audioExtraTags;
          }
          // Push New Segment Item
          this.segments["audio"][audioGroup][audioLanguage].segList.push(audioSegment);
          // Allow for event to be emitted when done
          if (!this.shouldEmitt) {
            this.shouldEmitt = true;
          }
        }
        resolve();
      });
      parser.on("error", (exc: any) => {
        reject(exc);
      });
    });
  }

  async _loadSubtitleSegments(subtitleGroup: string, subtitleLanguage: string): Promise<void> {
    const parser = m3u8.createStream();
    let m3uString = this.subtitleManifests[subtitleGroup][subtitleLanguage];
    str2stream(m3uString).pipe(parser);

    return new Promise<void>((resolve, reject) => {
      parser.on("m3u", (m3u: any) => {
        let startIdx = 0;
        const sourceMediaSeq = m3u.get("mediaSequence");
        const sourceSegCount = m3u.items.PlaylistItem.length;
        if (m3u.get("discontinuitySequence")) {
          this.discontinuitySequence = m3u.get("discontinuitySequence");
        }
        if (this.sourcePlaylistType !== PlaylistType.LIVE) {
          // Compare segment amount
          if (
            this.segments["subtitle"][subtitleGroup] &&
            this.segments["subtitle"][subtitleGroup][subtitleLanguage] &&
            this.segments["subtitle"][subtitleGroup][subtitleLanguage].segList
          ) {
            let storedSegCount =
              this.segments["subtitle"][subtitleGroup][subtitleLanguage].segList.length;
            let countDiff = sourceSegCount - storedSegCount;
            startIdx = sourceSegCount - countDiff < 0 ? 0 : sourceSegCount - countDiff;
          }
        } else {
          // Compare mseq counts
          if (
            this.segments["subtitle"][subtitleGroup] &&
            this.segments["subtitle"][subtitleGroup][subtitleLanguage] &&
            this.segments["subtitle"][subtitleGroup][subtitleLanguage].mediaSeq !== undefined
          ) {
            const segCountDiff = sourceSegCount - this.prevSourceSegCount;
            const mseqDiff =
              sourceMediaSeq - this.segments["subtitle"][subtitleGroup][subtitleLanguage].mediaSeq;
            let pushAmount;
            // Calculate Offset
            if (segCountDiff + mseqDiff < 0) {
              pushAmount = 0;
            } else {
              pushAmount = segCountDiff + mseqDiff;
            }
            // Assign Start Index Value
            startIdx = sourceSegCount - pushAmount < 0 ? 0 : sourceSegCount - pushAmount;
            // Update stored mseq
            this.segments["subtitle"][subtitleGroup][subtitleLanguage].mediaSeq = sourceMediaSeq;
          }
        }
        for (let i = startIdx; i < m3u.items.PlaylistItem.length; i++) {
          const playlistItem = m3u.items.PlaylistItem[i];
          if (!this.segments["subtitle"][subtitleGroup]) {
            this.segments["subtitle"][subtitleGroup] = {};
          }
          if (!this.segments["subtitle"][subtitleGroup][subtitleLanguage]) {
            this.segments["subtitle"][subtitleGroup][subtitleLanguage] = {
              mediaSeq: sourceMediaSeq,
              segList: [],
            };
          }
          // Get Next Segment Index Number
          let segIdx: number | null = this._getNextSegmentIndex(
            this.segments["subtitle"][subtitleGroup][subtitleLanguage].segList
          );
          // Build Segment Item
          let subtitleSegment;
          if (this.livePlaylistUris) {
            const baseURL = this.livePlaylistUris["subtitle"][subtitleGroup][subtitleLanguage];
            subtitleSegment = this._playlistItemToSegment(playlistItem, segIdx, baseURL);
          } else {
            subtitleSegment = this._playlistItemToSegment(playlistItem, segIdx);
          }
          // Carry over any unrecognized segment-level tags captured for this source segment.
          const subtitleExtraTags =
            this.subtitleSegmentExtraTags?.[subtitleGroup]?.[subtitleLanguage]?.[i];
          if (subtitleExtraTags && subtitleExtraTags.length > 0) {
            subtitleSegment.extraTags = subtitleExtraTags;
          }
          // Push New Segment Item
          this.segments["subtitle"][subtitleGroup][subtitleLanguage].segList.push(subtitleSegment);
          // Allow for event to be emitted when done
          if (!this.shouldEmitt) {
            this.shouldEmitt = true;
          }
        }
        resolve();
      });
      parser.on("error", (exc: any) => {
        reject(exc);
      });
    });
  }

  _playlistItemToSegment(playlistItem: any, idx: number | null, baseUrl?: string): Segment {
    let attributes = playlistItem["attributes"].attributes;
    // for all EXT-X-CUE related tags.
    let assetData = playlistItem.get("assetdata");
    let cueOut = playlistItem.get("cueout");
    let cueIn = playlistItem.get("cuein");
    let cueOutCont = playlistItem.get("cont-offset");
    let duration = 0;
    let scteData = playlistItem.get("sctedata");
    if (typeof cueOut !== "undefined") {
      duration = cueOut;
    } else if (typeof cueOutCont !== "undefined") {
      duration = playlistItem.get("cont-dur");
    }
    let cue =
      cueOut || cueIn || cueOutCont || assetData
        ? {
            out: typeof cueOut !== "undefined",
            cont: typeof cueOutCont !== "undefined" ? cueOutCont : null,
            scteData: typeof scteData !== "undefined" ? scteData : null,
            in: cueIn ? true : false,
            duration: duration,
            assetData: typeof assetData !== "undefined" ? assetData : null,
          }
        : null;
    // for all EXT-X-KEY related tags.
    let keyMethod = playlistItem.get("key-method");
    let keyUri = playlistItem.get("key-uri");
    let keyIv = playlistItem.get("key-iv");
    let keyFormat = playlistItem.get("key-keyformat");
    let keyFormatVersions = playlistItem.get("key-keyformatversions");
    let key =
      keyMethod || keyUri || keyIv || keyFormat || keyFormatVersions
        ? {
            method: typeof keyMethod !== "undefined" ? keyMethod : null,
            uri: typeof keyUri !== "undefined" ? keyUri : null,
            iv: typeof keyIv !== "undefined" ? keyIv : null,
            format: typeof keyFormat !== "undefined" ? keyFormat : null,
            formatVersions: typeof keyFormatVersions !== "undefined" ? keyFormatVersions : null,
          }
        : null;
    if (key?.uri) {
      if (!key?.uri.match("^http")) {
        if (baseUrl) {
          key.uri = url.resolve(baseUrl, key.uri);
        }
      }
    }

    // for all EXT-X-MAP related tags.
    let mapUri = playlistItem.get("map-uri");
    let mapByterange = playlistItem.get("map-byterange");
    let map =
      mapUri || mapByterange
        ? {
            uri: typeof mapUri !== "undefined" ? mapUri : null,
            byterange: typeof mapByterange !== "undefined" ? mapByterange : null,
          }
        : null;
    if (map?.uri) {
      if (!map?.uri.match("^http")) {
        if (baseUrl) {
          map.uri = url.resolve(baseUrl, map.uri);
        }
      }
    }

    // for all EXT-X-START related tags.
    let startTimeOffset = playlistItem.get("start-timeoffset");
    let startPrecise = playlistItem.get("start-precise");
    let startOffset =
      startTimeOffset || startPrecise
        ? {
            timeOffset: typeof startTimeOffset !== "undefined" ? startTimeOffset : null,
            precise: typeof startPrecise !== "undefined" ? startPrecise : null,
          }
        : null;

    // For Normal EXTINF + url
    let segmentUri: string = "";
    if (playlistItem.properties.uri) {
      if (playlistItem.properties.uri.match("^http")) {
        segmentUri = playlistItem.properties.uri;
      } else {
        if (baseUrl) {
          segmentUri = url.resolve(baseUrl, playlistItem.properties.uri);
        }
      }
    }
    // Base Segment Item
    let segment: Segment = {
      index: idx,
      duration: playlistItem.properties.duration ? playlistItem.properties.duration : null,
      uri: segmentUri ? segmentUri : null,
      cue: cue ? cue : null,
      key: key ? key : null,
      map: map ? map : null,
    };

    if (startOffset) {
      segment["startOffset"] = startOffset;
    }
    // for EXT-X-DISCONTINUITY
    if (playlistItem.properties.discontinuity) {
      segment["discontinuity"] = true;
    }
    // for EXT-X-PROGRAM-DATE-TIME
    if (playlistItem.properties.date) {
      segment["datetime"] = playlistItem.properties.date;
    }
    // for EXT-X-DATERANGE
    if ("daterange" in attributes) {
      segment["daterange"] = {};
      let allDaterangeAttributes = Object.keys(attributes["daterange"]);
      allDaterangeAttributes.forEach((attr) => {
        if (attr.match(/DURATION$/)) {
          segment["daterange"][attr.toLowerCase()] = parseFloat(attributes["daterange"][attr]);
        } else {
          segment["daterange"][attr.toLowerCase()] = attributes["daterange"][attr];
        }
      });
    }

    return segment;
  }

  _addEndlistTag(): void {
    try {
      const finalSegment: Segment = {
        index: null,
        duration: null,
        uri: null,
        endlist: true,
      };
      // Add tag to for all media
      const bandwidths = Object.keys(this.segments["video"]);
      bandwidths.forEach((bw) => {
        this.segments["video"][bw].segList.push(finalSegment);
      });
      // Add tag for all audio
      const groups = Object.keys(this.segments["audio"]);
      groups.forEach((group) => {
        const langs = Object.keys(this.segments["audio"][group]);
        for (let i = 0; i < langs.length; i++) {
          let lang = langs[i];
          this.segments["audio"][group][lang].segList.push(finalSegment);
        }
      });
      // Add tag for all subtitle
      const groupsSubs = Object.keys(this.segments["subtitle"]);
      groupsSubs.forEach((group) => {
        const langs = Object.keys(this.segments["subtitle"][group]);
        for (let i = 0; i < langs.length; i++) {
          let lang = langs[i];
          this.segments["subtitle"][group][lang].segList.push(finalSegment);
        }
      });
      debug(`Endlist tag! Added to all Media Playlists!`);
    } catch (err) {
      debug(`Error when adding Endlist tag! ${err}`);
      throw new Error(JSON.stringify(err));
    }
  }

  _retainWindowSize(): { segmentsReleased: number; discontinuityTagsReleased: number } {
    let output = {
      segmentsReleased: 0,
      discontinuityTagsReleased: 0,
    };
    while (this.currentWindowSize > this.targetWindowSize) {
      // Add tag to for all media
      const bandwidths = Object.keys(this.segments["video"]);
      const groups = Object.keys(this.segments["audio"]);
      const groupsSubs = Object.keys(this.segments["subtitle"]);
      // Abort if there is nothing to shift!
      if (bandwidths.length === 0 || this.segments["video"][bandwidths[0]].segList.length === 0) {
        break;
      }
      // Start Shifting on all video lists
      bandwidths.forEach((bw, index) => {
        const releasedSegmentItem = this.segments["video"][bw].segList.shift();
        if (index === 0) {
          if (releasedSegmentItem?.duration) {
            // Reduce current window size...
            this.currentWindowSize -= releasedSegmentItem?.duration
              ? releasedSegmentItem.duration
              : 0;
            output.segmentsReleased++;
          }
          if (releasedSegmentItem?.discontinuity) {
            output.discontinuityTagsReleased++;
          }
        }
      });
      // Shifting on all audio lists
      groups.forEach((group) => {
        const langs = Object.keys(this.segments["audio"][group]);
        for (let i = 0; i < langs.length; i++) {
          let lang = langs[i];
          this.segments["audio"][group][lang].segList.shift();
        }
      });

      // Shifting on all subtitle lists
      groupsSubs.forEach((group) => {
        const langs = Object.keys(this.segments["subtitle"][group]);
        for (let i = 0; i < langs.length; i++) {
          let lang = langs[i];
          this.segments["subtitle"][group][lang].segList.shift();
        }
      });
    }

    return output;
  }

  _getNextSegmentIndex(list: Segment[]): number | null {
    let nextIndex: number | null = 1;
    if (list.length > 0) {
      let endIdx = list.length - 1;
      let endSegItem = list[endIdx];
      if (endSegItem.index === null && list[endIdx - 1]) {
        endSegItem = list[endIdx - 1];
      }
      if (endSegItem.index) {
        nextIndex = endSegItem.index + 1;
      } else {
        nextIndex = null;
      }
      return nextIndex;
    } else {
      return nextIndex; // return 1
    }
  }

  //-----------------------
  // URI Fetch Functions
  //-----------------------
  async _fetchAndParseMasterManifest(
    masterURI: string | null
  ): Promise<{ playlistURIs: IPlaylists; masterM3U: any }> {
    if (masterURI === null) {
      throw new Error(`No master manifest URI provided`);
    }
    const playlistURIs: IPlaylists = {
      video: {},
      audio: {},
      subtitle: {},
    };

    const parser = m3u8.createStream();
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      `Request Timeout @ ${masterURI}`;
      controller.abort();
    }, FAIL_TIMEOUT);
    try {
      const response = await fetch(this.cookieJar, masterURI, {
        signal: controller.signal,
        method: "GET",
      });

      if (response.status >= 400 && response.status < 600) {
        let msg = `Failed to validate URI: ${masterURI}\nERROR! Returned Status Code: ${response.status}`;
        debug(msg);
        return Promise.reject(msg);
      }
      // Pipe response to m3u8 parser
      response.body.pipe(parser);
    } catch (err) {
      debug(`Failed to validate URI: ${masterURI}\n Full Error -> ${err}`);
      return Promise.reject(err);
    } finally {
      clearTimeout(timeout);
    }

    return new Promise<{ playlistURIs: IPlaylists; masterM3U: any }>((resolve, reject) => {
      parser.on("m3u", (m3u: any) => {
        debug(`Fetched a New Live Master Manifest from:\n${masterURI}`);
        // Handle Case where source is a playlist manifest.
        if (m3u.items.PlaylistItem.length > 0) {
          debug(`(ALERT!) Source Master Manifest is Actually a Playlist Manifest`);
          playlistURIs["video"]["1"] = masterURI;
          const resolveObj = {
            playlistURIs: playlistURIs,
            masterM3U: -1,
          };
          this.sourceMasterManifest = "NONE";
          resolve(resolveObj);
        }

        this.sourceMasterManifest = m3u.toString();

        let baseUrl = "";
        const m = masterURI.match(/^(.*)\/.*?$/);
        if (m) {
          baseUrl = m[1] + "/";
        }
        // Get all Profile manifest URIs in the Live Master Manifest
        // Apply the optional variantFilter so filtered-out video profiles are
        // never fetched. When no filter is set, every variant is kept.
        for (let i = 0; i < m3u.items.StreamItem.length; i++) {
          const streamItem = m3u.items.StreamItem[i];
          if (!videoStreamItemMatchesFilter(streamItem, this.variantFilter)) {
            debug(
              `variantFilter: skipping video profile bw=[${streamItem.get(
                "bandwidth"
              )}] res=[${
                streamItem.get("resolution")
                  ? streamItem.get("resolution").join("x")
                  : "n/a"
              }]`
            );
            continue;
          }
          const streamItemBW = streamItem.get("bandwidth");
          const mediaManifestUri = url.resolve(baseUrl, streamItem.get("uri"));
          playlistURIs["video"][streamItemBW] = "";
          playlistURIs["video"][streamItemBW] = mediaManifestUri;
        }
        if (
          this.variantFilter &&
          m3u.items.StreamItem.length > 0 &&
          Object.keys(playlistURIs["video"]).length === 0
        ) {
          debug(
            `(WARNING) variantFilter removed all ${m3u.items.StreamItem.length} video variant(s); no video profiles will be fetched`
          );
        }

        /*******************************************************************************************
         * Does not account for manifest that exclusively use Stream Items to share playlist urls. *
         * Here we assume that Media Items also include a URI attribute                            *
         *******************************************************************************************/

        let audioMediaItems = m3u.items.MediaItem.filter(
          (mItem: any) => mItem.get("type") === "AUDIO"
        );
        let countAudio = 0;
        for (let i = 0; i < audioMediaItems.length; i++) {
          const mediaItem = audioMediaItems[i];
          // Apply the optional audio variantFilter so filtered-out tracks are
          // never fetched. When no filter is set, every track is kept.
          if (!mediaItemMatchesFilter(mediaItem, this.variantFilter?.audio)) {
            debug(
              `variantFilter: skipping audio track group-id=[${mediaItem.get(
                "group-id"
              )}] language=[${mediaItem.get("language")}]`
            );
            continue;
          }
          let group = mediaItem.attributes.attributes["group-id"];
          let lang = mediaItem.attributes.attributes["language"];
          if (!playlistURIs["audio"][group]) {
            playlistURIs["audio"][group] = {};
          }
          if (!playlistURIs["audio"][group][lang]) {
            playlistURIs["audio"][group][lang] = "";
          }
          const mediaManifestUri = url.resolve(baseUrl, mediaItem.get("uri"));
          playlistURIs["audio"][group][lang] = mediaManifestUri;
          countAudio++;
        }
        // Do the same for Subtitle tracks
        let subtitleMediaItems = m3u.items.MediaItem.filter(
          (mItem: any) => mItem.get("type") === "SUBTITLES"
        );
        let countSubs = 0;
        for (let i = 0; i < subtitleMediaItems.length; i++) {
          const mediaItem = subtitleMediaItems[i];
          // Apply the optional subtitle variantFilter so filtered-out tracks
          // are never fetched. When no filter is set, every track is kept.
          if (!mediaItemMatchesFilter(mediaItem, this.variantFilter?.subtitle)) {
            debug(
              `variantFilter: skipping subtitle track group-id=[${mediaItem.get(
                "group-id"
              )}] language=[${mediaItem.get("language")}]`
            );
            continue;
          }
          let group = mediaItem.attributes.attributes["group-id"];
          let lang = mediaItem.attributes.attributes["language"];
          if (!playlistURIs["subtitle"][group]) {
            playlistURIs["subtitle"][group] = {};
          }
          if (!playlistURIs["subtitle"][group][lang]) {
            playlistURIs["subtitle"][group][lang] = "";
          }
          const mediaManifestUri = url.resolve(baseUrl, mediaItem.get("uri"));
          playlistURIs["subtitle"][group][lang] = mediaManifestUri;
          countSubs++;
        }

        debug(
          `All Live Media Manifest URIs have been collected. (${
            Object.keys(playlistURIs.video).length
          }) media profiles found! ${
            countAudio > 0 ? `with ${countAudio} audio profiles found!` : ""
          }      
            ${countSubs > 0 ? `and ${countSubs} subtitle profiles found!` : ""}`
        );
        const resolveObj = {
          playlistURIs: playlistURIs,
          masterM3U: m3u,
        };
        resolve(resolveObj);
        parser.on("error", (exc: any) => {
          debug(`Parser Error: ${JSON.stringify(exc)}`);
          reject(exc);
        });
      });
    });
  }

  async _fetchAllPlaylistManifest() {
    let FETCH_ATTEMPTS = 10;

    while (FETCH_ATTEMPTS > 0) {
      /**************************************
       * Set up the fetching all playlist [-]
       **************************************/

      // Reset Values Each Attempt
      let livePromises: any[] = [];
      let resultsList: any[] = [];
      let videoPlaylists: { [lang: string]: string } = {};
      let audioPlaylists: { [group: string]: { [lang: string]: string } } = {};
      let subtitlePlaylists: { [group: string]: { [lang: string]: string } } = {};
      if (this.livePlaylistUris) {
        videoPlaylists = this.livePlaylistUris.video;
        audioPlaylists = this.livePlaylistUris.audio;
        subtitlePlaylists = this.livePlaylistUris.subtitle;
      }
      try {
        // Append promises for fetching all video playlist
        let bandwidths = Object.keys(videoPlaylists);
        bandwidths.forEach((bw) => {
          livePromises.push(this._fetchPlaylistManifest(videoPlaylists[bw]));
          debug(`Pushed promise for fetching bw=[${bw}] from->${videoPlaylists[bw]}`);
        });
        // Append promises for fetching all audio playlist
        let audioGroups = Object.keys(audioPlaylists);
        audioGroups.forEach((group) => {
          let langs = Object.keys(audioPlaylists[group]);
          for (let i = 0; i < langs.length; i++) {
            let lang = langs[i];
            livePromises.push(this._fetchPlaylistManifest(audioPlaylists[group][lang]));
            debug(
              `Pushed promise for fetching group_lang=[${group}_${lang}] from->${audioPlaylists[group][lang]}`
            );
          }
        });
        // Append promises for fetching all subtitles playlist
        let subtitleGroups = Object.keys(subtitlePlaylists);
        subtitleGroups.forEach((group) => {
          let langs = Object.keys(subtitlePlaylists[group]);
          for (let i = 0; i < langs.length; i++) {
            let lang = langs[i];
            livePromises.push(this._fetchPlaylistManifest(subtitlePlaylists[group][lang]));
            debug(
              `Pushed promise for fetching group_lang=[${group}_${lang}] from->${subtitlePlaylists[group][lang]}`
            );
          }
        });
        // Fetch From Live Source
        debug(`Executing Promises I: Fetch From Live Source`);
        resultsList = await allSettled(livePromises);
        livePromises = [];
      } catch (err) {
        debug(`Promises I: FAILURE!\n${err}`);
        return;
      }

      /**************************************
       * Examine what was caught >(  / ' o)
       **************************************/

      // Handle if any promise got rejected
      if (resultsList.some((result) => result.status === "rejected")) {
        debug(
          `ALERT! Promises I: Failed, Rejection Found! Trying again...(tries left=${FETCH_ATTEMPTS})`
        );
        FETCH_ATTEMPTS--;
        await this._timer(1500);
        continue;
      }

      const allMediaSeqCounts = resultsList.map((item) => {
        if (item.status === "rejected") {
          return -1;
        }
        return item.value.mediaSequence;
      });
      // Handle if mediaSeqCounts are NOT synced up!
      // resultsList is ordered: video variants first, then audio, then subtitle
      // (matching the order the fetch promises were pushed above).
      const videoCount = Object.keys(videoPlaylists).length;
      const audioCount = Object.keys(audioPlaylists).reduce(
        (sum, group) => sum + Object.keys(audioPlaylists[group]).length,
        0
      );
      const subtitleCount = Object.keys(subtitlePlaylists).reduce(
        (sum, group) => sum + Object.keys(subtitlePlaylists[group]).length,
        0
      );
      const isSynced = (counts: number[]) => counts.every((val, i, arr) => val === arr[0]);
      let inSync: boolean;
      if (this.forceMediaSequenceSync) {
        // Default behavior: every variant across ALL media types must share one media-sequence.
        inSync = isSynced(allMediaSeqCounts);
      } else {
        // Sync each media type independently: all video variants must agree, all audio
        // variants must agree, all subtitle variants must agree, but the three media
        // types need NOT agree with each other.
        const videoSeqCounts = allMediaSeqCounts.slice(0, videoCount);
        const audioSeqCounts = allMediaSeqCounts.slice(videoCount, videoCount + audioCount);
        const subtitleSeqCounts = allMediaSeqCounts.slice(
          videoCount + audioCount,
          videoCount + audioCount + subtitleCount
        );
        inSync =
          isSynced(videoSeqCounts) && isSynced(audioSeqCounts) && isSynced(subtitleSeqCounts);
      }
      if (this.sourcePlaylistType !== PlaylistType.EVENT && !inSync) {
        debug(`Live Mseq counts=[${allMediaSeqCounts}]`);
        FETCH_ATTEMPTS--;
        debug(`ALERT! Live Source Data NOT in sync! Will try again after 1500ms`);
        await this._timer(1500);
        continue;
      }
      if (FETCH_ATTEMPTS === 0) {
        debug(`Fetching from Live-Source did not work! Returning to Playhead Loop...`);
        return;
      }
      debug(
        `Success! Managed to fetch from Live-Source, and all playlists are on the same Media-Sequence_${allMediaSeqCounts[0]}`
      );

      let valueList = resultsList.map((item) => item.value);
      if (
        valueList.length > 0 &&
        valueList[0].version &&
        !this.additionalSourcePlaylistInfo["version"]
      ) {
        this.additionalSourcePlaylistInfo["version"] = valueList[0].version;
      }
      if (
        valueList.length > 0 &&
        valueList[0].independentSegments &&
        !this.additionalSourcePlaylistInfo["independentSegments"]
      ) {
        this.additionalSourcePlaylistInfo["independentSegments"] = valueList[0].independentSegments;
      }
      if (
        valueList.length > 0 &&
        valueList[0].unrecognizedTags &&
        Object.keys(valueList[0].unrecognizedTags).length > 0 &&
        !this.additionalSourcePlaylistInfo["unrecognizedTags"]
      ) {
        this.additionalSourcePlaylistInfo["unrecognizedTags"] = valueList[0].unrecognizedTags;
      }
      this.mediaManifests = this._appendToMediaManifests(valueList);
      this.audioManifests = this._appendToAudioManifests(valueList);
      this.subtitleManifests = this._appendToSubtitleManifests(valueList);

      return;
    }
  }

  // Collect playlist-level tags that @eyevinn/m3u8 stored verbatim because it had no dedicated
  // handler for them. Recognized tags are remapped to friendly keys (see
  // RECOGNIZED_PLAYLIST_PROPERTY_KEYS); everything else is kept under its raw tag name so we can
  // re-emit it unchanged. The value is preserved exactly as parsed and is NOT interpreted.
  // Tags listed in `excludeKeys` were attributed to a specific segment by the segment-level
  // pre-pass and are re-emitted there instead, so they must NOT also appear in the header.
  _extractUnrecognizedPlaylistTags(m3u: m3u, excludeKeys?: Set<string>): { [tag: string]: any } {
    const unrecognizedTags: { [tag: string]: any } = {};
    const properties = m3u.properties || {};
    Object.keys(properties).forEach((key) => {
      if (RECOGNIZED_PLAYLIST_PROPERTY_KEYS.has(key)) {
        return;
      }
      if (excludeKeys && excludeKeys.has(key)) {
        return;
      }
      unrecognizedTags[key] = properties[key];
    });
    return unrecognizedTags;
  }

  // Raw-line pre-pass over a source media playlist. @eyevinn/m3u8 routes every tag it has no
  // handler for to the playlist-level M3U object and never attaches it to the open segment
  // (see docs/hls-tag-audit.md), so unrecognized SEGMENT-level tags lose both their per-segment
  // association and their ordering during parsing. This scan recovers both from the verbatim
  // manifest text: it buffers unrecognized tag lines and attributes them, in source order, to
  // the segment opened by the next #EXTINF. Tags that appear in the header before the first
  // segment stay playlist-level (handled by _extractUnrecognizedPlaylistTags). The returned
  // `segmentTagKeys` lets the caller drop those segment-scoped tags from the header so they are
  // never emitted twice. Nothing is interpreted; lines are preserved exactly as written.
  _extractUnrecognizedSegmentTags(rawManifest: string): {
    tagsByIndex: ISegmentExtraTags;
    segmentTagKeys: Set<string>;
  } {
    const tagsByIndex: ISegmentExtraTags = {};
    const segmentTagKeys: Set<string> = new Set();
    if (!rawManifest) {
      return { tagsByIndex, segmentTagKeys };
    }
    const lines = rawManifest.split(/\r?\n/);
    let pending: string[] = [];
    let extinfCount = 0; // number of #EXTINF lines seen so far; the open segment's index is extinfCount - 1
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      // Structural lines the parser swallows; never a segment tag.
      if (line === "" || line === "#EXTM3U" || line === "#EXT-X-ENDLIST") {
        continue;
      }
      if (line.indexOf("#EXTINF") === 0) {
        // Entering the segment at index `extinfCount`. Tags buffered before the FIRST #EXTINF are
        // playlist-level header tags, not segment tags, so drop them here. Tags buffered between
        // segments (after the previous URI) are kept — they apply to the next segment's URI and are
        // attributed when that URI line is reached below.
        if (extinfCount === 0) {
          pending = [];
        }
        extinfCount++;
        continue;
      }
      if (line.indexOf("#") === 0) {
        // Tag key is everything up to the first ':' — mirrors @eyevinn/m3u8's parseLine so our
        // header de-duplication keys line up with how the parser stored the property.
        const tagKey = line.slice(1).split(/:(.*)/)[0];
        if (!RECOGNIZED_HLS_TAGS.has(tagKey)) {
          pending.push(line);
        }
        continue;
      }
      // A non-tag line is a segment URI. In HLS, media segment tags — whether placed after the
      // previous URI or between this segment's #EXTINF and its URI — apply to this URI. Attribute
      // every buffered tag to this segment (index extinfCount - 1) when the URI line is reached.
      if (extinfCount > 0 && pending.length > 0) {
        const segmentIndex = extinfCount - 1;
        tagsByIndex[segmentIndex] = pending;
        pending.forEach((tagLine) => {
          segmentTagKeys.add(tagLine.slice(1).split(/:(.*)/)[0]);
        });
      }
      pending = [];
    }
    return { tagsByIndex, segmentTagKeys };
  }

  async _fetchPlaylistManifest(playlistUri: string): Promise<FetchResult> {
    const parser = m3u8.createStream();
    // Populated from the verbatim manifest text below, before it is handed to the parser (which
    // would otherwise discard per-segment position of unrecognized tags).
    let segmentPrePass: { tagsByIndex: ISegmentExtraTags; segmentTagKeys: Set<string> } = {
      tagsByIndex: {},
      segmentTagKeys: new Set(),
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      debug(`Request Timeout! Aborting Request to ${playlistUri}`);
      controller.abort();
    }, FAIL_TIMEOUT);
    try {
      const response = await fetch(this.cookieJar, playlistUri, {
        method: "GET",
        signal: controller.signal,
      });

      if (response.status >= 400 && response.status < 600) {
        let msg = `Failed to validate URI: ${playlistUri}\nERROR! Returned Status Code: ${response.status}`;
        debug(msg);
        return Promise.reject(msg);
      }

      // CHECK if manifest already has endlist tag
      let text = await response.text();
      if (text.includes("#EXT-X-ENDLIST")) {
        debug(`Detected source HLS stream type to be: VOD`);
        this.sourcePlaylistType = PlaylistType.VOD;
      } else if (text.includes("#EXT-X-PLAYLIST-TYPE:EVENT")) {
        debug(`Detected source HLS stream type to be: EVENT`);
        this.sourcePlaylistType = PlaylistType.EVENT;
      } else {
        debug(`Detected source HLS stream type to be: LIVE`);
        this.sourcePlaylistType = PlaylistType.LIVE;
      }
      // Scan the raw text for unrecognized segment-level tags BEFORE parsing, since the parser
      // drops their per-segment association (see _extractUnrecognizedSegmentTags).
      segmentPrePass = this._extractUnrecognizedSegmentTags(text);
      str2stream(text).pipe(parser);
    } catch (err) {
      debug(`Error: Request failed to ${playlistUri}.\nFull Error -> ${err}`);
      return Promise.reject(err);
    } finally {
      clearTimeout(timeout);
    }
    return new Promise((resolve, reject) => {
      parser.on("m3u", (m3u: m3u) => {
        try {
          const result: FetchResult = {
            m3u: m3u.toString(),
            mediaSequence: m3u.get("mediaSequence"),
            independentSegments: m3u.get("independentSegments"),
            version: m3u.get("version"),
            unrecognizedTags: this._extractUnrecognizedPlaylistTags(
              m3u,
              segmentPrePass.segmentTagKeys
            ),
            extraSegmentTags: segmentPrePass.tagsByIndex,
          };
          resolve(result);
        } catch (exc) {
          debug(`Error when parsing latest manifest`);
          reject(exc);
        }
      });
      parser.on("error", (exc: any) => {
        debug(`Playlist Parser Error: ${JSON.stringify(exc)}`);
        reject(exc);
      });
    });
  }

  _appendToMediaManifests(resultsList: FetchResult[]): IMediaManifestList {
    let LIST: IMediaManifestList = {};
    let bandwidths: string[] = [];
    // Rebuilt every fetch cycle in lock-step with the manifest list.
    this.mediaSegmentExtraTags = {};
    if (this.livePlaylistUris) {
      bandwidths = Object.keys(this.livePlaylistUris["video"]);
    }

    for (let i = 0; i < bandwidths.length; i++) {
      let bw = bandwidths[i];
      let m3u8Str = resultsList.shift();
      if (m3u8Str) {
        LIST[bw] = m3u8Str.m3u;
        this.mediaSegmentExtraTags[bw] = m3u8Str.extraSegmentTags || {};
      }
    }

    return LIST;
  }

  _appendToAudioManifests(resultsList: FetchResult[]): IAudioManifestList {
    let LIST: IAudioManifestList = {};
    let groups: string[] = [];
    this.audioSegmentExtraTags = {};

    if (this.livePlaylistUris) {
      groups = Object.keys(this.livePlaylistUris["audio"]);
    }
    for (let i = 0; i < groups.length; i++) {
      const group: string = groups[i];
      let langs: string[] = [];
      if (this.livePlaylistUris) {
        langs = Object.keys(this.livePlaylistUris["audio"][group]);
      }
      for (let j = 0; j < langs.length; j++) {
        const lang = langs[j];
        let m3u8Str = resultsList.shift();
        if (m3u8Str) {
          if (!LIST[group]) {
            LIST[group] = {};
          }
          if (!LIST[group][lang]) {
            LIST[group][lang] = "";
          }
          LIST[group][lang] = m3u8Str.m3u;
          if (!this.audioSegmentExtraTags[group]) {
            this.audioSegmentExtraTags[group] = {};
          }
          this.audioSegmentExtraTags[group][lang] = m3u8Str.extraSegmentTags || {};
        }
      }
    }
    return LIST;
  }

  _appendToSubtitleManifests(resultsList: FetchResult[]): IAudioManifestList {
    let LIST: IAudioManifestList = {};
    let groups: string[] = [];
    this.subtitleSegmentExtraTags = {};

    if (this.livePlaylistUris) {
      groups = Object.keys(this.livePlaylistUris["subtitle"]);
    }
    for (let i = 0; i < groups.length; i++) {
      const group: string = groups[i];
      let langs: string[] = [];
      if (this.livePlaylistUris) {
        langs = Object.keys(this.livePlaylistUris["subtitle"][group]);
      }
      for (let j = 0; j < langs.length; j++) {
        const lang = langs[j];
        let m3u8Str = resultsList.shift();
        if (m3u8Str) {
          if (!LIST[group]) {
            LIST[group] = {};
          }
          if (!LIST[group][lang]) {
            LIST[group][lang] = "";
          }
          LIST[group][lang] = m3u8Str.m3u;
          if (!this.subtitleSegmentExtraTags[group]) {
            this.subtitleSegmentExtraTags[group] = {};
          }
          this.subtitleSegmentExtraTags[group][lang] = m3u8Str.extraSegmentTags || {};
        }
      }
    }
    return LIST;
  }

  _getCurrentWindowSize(): number {
    let totalDurationInSeconds: number = 0;
    const bandwidth = Object.keys(this.segments["video"]);
    if (bandwidth.length > 0) {
      this.segments["video"][bandwidth[0]].segList.map((seg) => {
        if (seg.duration) {
          totalDurationInSeconds += seg.duration;
        }
      });
    }
    return totalDurationInSeconds;
  }

  _timer(ms: number): Promise<void> {
    return new Promise((res) => setTimeout(res, ms));
  }
}
