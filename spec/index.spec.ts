const nock = require("nock");
import { HLSRecorder, IMseqIncrementEventPayload, ISegments } from "..";
import { GenerateMediaM3U8 } from "../util/manifest_generator";
import {
  MockLiveM3U8Generator,
  EnumStreamType,
  ISetMultiVariantInput,
  ISetInitPlaylistDataInput,
} from "./support/MockLiveM3U8Generator";

const mockBaseUri = "https://mock.mock.com/";
const mockLiveUri = "https://mock.mock.com/live/master.m3u8";
const vTracks = [
  {
    bandwidth: 500500,
    width: 640,
    height: 266,
    codecs: "avc1.42c00c",
  },
  {
    bandwidth: 700700,
    width: 1280,
    height: 534,
    codecs: "avc1.42c00c",
  },
];
const aTracks = [
  {
    groupId: "aac",
    language: "en",
    name: "English",
    default: true,
  },
  {
    groupId: "aac",
    language: "sv",
    name: "Svenska",
    default: false,
  },
];
const sTracks = [
  {
    groupId: "cc",
    language: "en",
    name: "English",
    default: false,
  },
];

// HLSRecorder: BASE
describe("HLSRecorder", () => {
  let mockHLSSource: MockLiveM3U8Generator;
  beforeEach(() => {
    jasmine.clock().install();
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  it("should record Live type HLS stream, and end recording when target duration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      // const variants = Object.keys(data.allPlaylistSegments["video"]);
      // const variantData = data.allPlaylistSegments["video"][variants[0]];
      // console.log(`Recorded Segments: ${JSON.stringify(variantData, null, 2)}`);
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      //
      expect(segList[lastIdx - 1].index).toBe(12);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${lastIdx - 1}.ts`
      );
      //
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(6);
    });
  });
  it("should record Event type HLS stream, and end recording when target duration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10, // duration for all segments in playlist
      START_ON: 0, // top segment in playlist has this index
      END_ON: 6, // last segement in playlist h as this index
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, _mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-500500");
        _mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-700700");
        _mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 200,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      //
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${lastIdx - 1}.ts`
      );
      //
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0);
    });
  });
  it("should record VOD type HLS stream, and end recording when target duration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 1,
      DSEQ: 0,
      TARGET_DUR: 10, // duration for all segments in playlist
      START_ON: 0, // top segment in playlist has this index
      END_ON: 16, // last segement in playlist h as this index
    });
    _mockHLSSource.insertAt({
      replacementString: `#EXT-X-ENDLIST`,
      targetSegmentIndex: 16,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, _mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-500500");
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-700700");
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      //
      expect(segList[lastIdx - 1].index).toBe(16);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${lastIdx - 1}.ts`
      );
      //
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(1);
    });
  });
  //Test 9
  it("should record Live type HLS stream, with a sliding window if set", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const targetEndlistIndex = 100;
    // Mock Source Becomming a VOD,
    // will slap on an endlist tag at this seg index
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: 60,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      // Check First Segment
      expect(segList[0].index).toBe(targetEndlistIndex - 5);
      expect(segList[0].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 5 - 1}.ts`
      );
      // Check Second-to-Last Segment
      expect(segList[lastIdx - 1].index).toBe(targetEndlistIndex);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      // Check Last Segment
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(
        targetEndlistIndex - 5 - 1
      ); // Event stream is on the same mseq...
    });
  });
  it("should record Live type HLS stream, and if no window size is set, it should still slide according to default window size", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const targetEndlistIndex = 100;
    const DEFAULT_MAX_WINDOW_SIZE = 5 * 60;
    // Mock Source Becomming a VOD,
    // will slap on an endlist tag at this seg index
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList.length).toBe(DEFAULT_MAX_WINDOW_SIZE / 10 + 1);
      // Check First Segment
      expect(segList[0].index).toBe(71);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_${70}.ts`);
      // Check Second-to-Last Segment
      expect(segList[lastIdx - 1].index).toBe(targetEndlistIndex);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      // Check Last Segment
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(
        targetEndlistIndex - 5 - 1
      );
    });
  });
  it("should record Live type HLS stream, and handle DISCONTINUITY tags", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const placeDiscTagsAtTheseIndexes = [3, 6, 9, 12, 15, 18, 21];

    placeDiscTagsAtTheseIndexes.forEach((index) =>
      mockHLSSource.insertAt({
        replacementString: "#EXT-X-DISCONTINUITY",
        targetSegmentIndex: index,
        stopAfter: false,
      })
    );

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 200,
      windowSize: 60,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(recorder.recorderM3U8DseqCount).toBe(4);
      expect(segList.length).toBe(7);
      // Check First Segment
      expect(segList[0].index).toBe(15);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_${14}.ts`);
      expect(segList[0].discontinuity).toBe(undefined);
      expect(segList[1].index).toBe(16);
      expect(segList[1].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_${15}.ts`);
      expect(segList[1].discontinuity).toBe(true);
      // Check Second-to-Last Segment
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${20 - 1}.ts`
      );
      // Check Last Segment
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(14);
    });
  });
});

// HLSRecorder: ENCRYPTED
describe("HLSRecorder, when source is encrypted,", () => {
  let mockHLSSource: MockLiveM3U8Generator;
  beforeEach(() => {
    jasmine.clock().install();
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10, // duration for all segments in playlist
      START_ON: 0, // top segment in playlist has this index
      END_ON: 6, // last segement in playlist h as this index
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500", {
          keyString: `#EXT-X-KEY:METHOD=AES-128,URI="mock-key.bin",IV=5432554205,KEYFORMAT="mock",KEYFORMATVERSIONS="1/2/5"`,
        });
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700", {
          keyString: `#EXT-X-KEY:METHOD=AES-128,URI="mock-key.bin",IV=5432554205,KEYFORMAT="mock",KEYFORMATVERSIONS="1/2/5"`,
        });
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  it("should record Live type HLS stream, and handle #EXT-X-KEY tag.", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const targetEndlistIndex = 15;
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[0].key).toEqual({
        method: "AES-128",
        uri: "https://mock.mock.com/live/mock-key.bin",
        iv: "5432554205",
        format: "mock",
        formatVersions: "1/2/5",
      });
      expect(segList[lastIdx - 1].index).toBe(15);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(9);
    });
  });
  it("should record Event type HLS stream, and handle #EXT-X-KEY tag.", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    nock.cleanAll();
    const targetEndlistIndex = 15;
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    const input: ISetInitPlaylistDataInput = {
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    };
    _mockHLSSource.setInitPlaylistData(input);
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, _mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-500500", {
          keyString: `#EXT-X-KEY:METHOD=AES-128,URI="mock-key.bin",IV=5432554205,KEYFORMAT="mock",KEYFORMATVERSIONS="1/2/5"`,
        });
        _mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-700700", {
          keyString: `#EXT-X-KEY:METHOD=AES-128,URI="mock-key.bin",IV=5432554205,KEYFORMAT="mock",KEYFORMATVERSIONS="1/2/5"`,
        });
        _mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[0].key).toEqual({
        method: "AES-128",
        uri: "https://mock.mock.com/live/mock-key.bin",
        iv: "5432554205",
        format: "mock",
        formatVersions: "1/2/5",
      });
      expect(segList[lastIdx - 1].index).toBe(15);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0);
    });
  });
  it("should record VOD type HLS stream, and handle #EXT-X-KEY tag.", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    nock.cleanAll();
    const targetEndlistIndex = 16;
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: targetEndlistIndex + 1,
    });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, _mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-500500", {
          keyString: `#EXT-X-KEY:METHOD=AES-128,URI="mock-key.bin",IV=5432554205,KEYFORMAT="mock",KEYFORMATVERSIONS="1/2/5"`,
        });
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-700700", {
          keyString: `#EXT-X-KEY:METHOD=AES-128,URI="mock-key.bin",IV=5432554205,KEYFORMAT="mock",KEYFORMATVERSIONS="1/2/5"`,
        });
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[0].key).toEqual({
        method: "AES-128",
        uri: "https://mock.mock.com/live/mock-key.bin",
        iv: "5432554205",
        format: "mock",
        formatVersions: "1/2/5",
      });
      expect(segList[lastIdx - 1].index).toBe(16);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0);
    });
  });
});

//HLSRecorder: Fragmented MP4
describe("HLSRecorder, when source uses fMP4,", () => {
  let mockHLSSource: MockLiveM3U8Generator;
  beforeEach(() => {
    jasmine.clock().install();
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500", {
          mapString: `#EXT-X-MAP:URI="mock-init.mp4"`,
        });
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700", {
          mapString: `#EXT-X-MAP:URI="mock-init.mp4"`,
        });
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  //Test 4
  it("should record Live type HLS stream, and handle #EXT-X-MAP tag.", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const targetEndlistIndex = 20;
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.m4s`);
      expect(segList[0].map).toEqual({
        uri: "https://mock.mock.com/live/mock-init.mp4",
        byterange: null,
      });
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.m4s`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(14);
    });
  });
  it("should record Event type HLS stream, and handle #EXT-X-MAP tag.", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    nock.cleanAll();
    const targetEndlistIndex = 20;
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, _mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-500500", {
          mapString: `#EXT-X-MAP:URI="mock-init.mp4"`,
        });
        _mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-700700", {
          mapString: `#EXT-X-MAP:URI="mock-init.mp4"`,
        });
        _mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.m4s`);
      expect(segList[0].map).toEqual({
        uri: "https://mock.mock.com/live/mock-init.mp4",
        byterange: null,
      });
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.m4s`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0);
    });
  });
  it("should record VOD type HLS stream, and handle #EXT-X-MAP tag.", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    nock.cleanAll();
    const targetEndlistIndex = 20;
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: targetEndlistIndex + 1,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, _mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-500500", {
          mapString: `#EXT-X-MAP:URI="mock-init.mp4"`,
        });
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-700700", {
          mapString: `#EXT-X-MAP:URI="mock-init.mp4"`,
        });
        return m3u8;
      });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.m4s`);
      expect(segList[0].map).toEqual({
        uri: "https://mock.mock.com/live/mock-init.mp4",
        byterange: null,
      });
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.m4s`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0);
    });
  });
});

// HLSRecorder: Multi-tracks
describe("HLSRecorder, when source has multiple tracks,", () => {
  beforeEach(() => {
    jasmine.clock().install();
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  //Test 5
  it("should record Live type HLS stream with demuxed audio, and stop when recordDuration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: aTracks,
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      })
      .get("/live/audio-aac_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "audio-aac_en");
        mockHLSSource.shiftSegments("audio-aac_en", 1);
        mockHLSSource.pushSegments("audio-aac_en", 1);
        return m3u8;
      })
      .get("/live/audio-aac_sv.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "audio-aac_sv");
        mockHLSSource.shiftSegments("audio-aac_sv", 1);
        mockHLSSource.pushSegments("audio-aac_sv", 1);
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const audioVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["audio"];

    const bandwidths = Object.keys(videoVariants);
    const groups = Object.keys(audioVariants);

    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(12);
      expect(segList[lastIdx - 1].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_11.ts`);
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
    });

    groups.forEach((group) => {
      const langs = Object.keys(audioVariants[group]);
      langs.forEach((lang) => {
        const segList = audioVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/audio-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(12);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/audio-${group}_${lang}-seg_11.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });
  });
  it("should record Live type HLS stream with subtitles, and stop when recordDuration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: sTracks,
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      })
      .get("/live/sub-cc_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "sub-cc_en");
        mockHLSSource.shiftSegments("sub-cc_en", 1);
        mockHLSSource.pushSegments("sub-cc_en", 1);
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const subVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["subtitle"];

    const bandwidths = Object.keys(videoVariants);
    const groups = Object.keys(subVariants);

    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(12);
      expect(segList[lastIdx - 1].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_11.ts`);
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
    });

    groups.forEach((group) => {
      const langs = Object.keys(subVariants[group]);
      langs.forEach((lang) => {
        const segList = subVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/sub-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(12);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/sub-${group}_${lang}-seg_11.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });
  });
  it("should record Live type HLS stream with demuxed audio and subtitles, and stop when recordDuration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: aTracks,
      subtitleTracks: sTracks,
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      })
      .get("/live/audio-aac_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "audio-aac_en");
        mockHLSSource.shiftSegments("audio-aac_en", 1);
        mockHLSSource.pushSegments("audio-aac_en", 1);
        return m3u8;
      })
      .get("/live/audio-aac_sv.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "audio-aac_sv");
        mockHLSSource.shiftSegments("audio-aac_sv", 1);
        mockHLSSource.pushSegments("audio-aac_sv", 1);
        return m3u8;
      })
      .get("/live/sub-cc_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "sub-cc_en");
        mockHLSSource.shiftSegments("sub-cc_en", 1);
        mockHLSSource.pushSegments("sub-cc_en", 1);
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const audioVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["audio"];
    const subVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["subtitle"];

    const bandwidths = Object.keys(videoVariants);
    const aGroups = Object.keys(audioVariants);
    const sGroups = Object.keys(subVariants);

    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(12);
      expect(segList[lastIdx - 1].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_11.ts`);
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
    });

    aGroups.forEach((group) => {
      const langs = Object.keys(audioVariants[group]);
      langs.forEach((lang) => {
        const segList = audioVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/audio-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(12);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/audio-${group}_${lang}-seg_11.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });

    sGroups.forEach((group) => {
      const langs = Object.keys(subVariants[group]);
      langs.forEach((lang) => {
        const segList = subVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/sub-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(12);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/sub-${group}_${lang}-seg_11.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });
  });
  it("should record Event type HLS stream with demuxed audio and subtitles, and stop when recordDuration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: aTracks,
      subtitleTracks: sTracks,
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-500500");
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "video-700700");
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      })
      .get("/live/audio-aac_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "audio-aac_en");
        mockHLSSource.pushSegments("audio-aac_en", 1);
        return m3u8;
      })
      .get("/live/audio-aac_sv.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "audio-aac_sv");
        mockHLSSource.pushSegments("audio-aac_sv", 1);
        return m3u8;
      })
      .get("/live/sub-cc_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.EVENT, "sub-cc_en");
        mockHLSSource.pushSegments("sub-cc_en", 1);
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const audioVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["audio"];
    const subVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["subtitle"];

    const bandwidths = Object.keys(videoVariants);
    const aGroups = Object.keys(audioVariants);
    const sGroups = Object.keys(subVariants);

    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(12);
      expect(segList[lastIdx - 1].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_11.ts`);
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
    });

    aGroups.forEach((group) => {
      const langs = Object.keys(audioVariants[group]);
      langs.forEach((lang) => {
        const segList = audioVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/audio-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(12);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/audio-${group}_${lang}-seg_11.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });

    sGroups.forEach((group) => {
      const langs = Object.keys(subVariants[group]);
      langs.forEach((lang) => {
        const segList = subVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/sub-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(12);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/sub-${group}_${lang}-seg_11.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });
  });
  it("should record VOD type HLS stream with demuxed audio and subtitles", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const mockHLSSource = new MockLiveM3U8Generator();
    const targetEndIndex = 36;
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: aTracks,
      subtitleTracks: sTracks,
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: targetEndIndex + 1,
    });
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndIndex,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-500500");
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "video-700700");
        return m3u8;
      })
      .get("/live/audio-aac_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "audio-aac_en");
        return m3u8;
      })
      .get("/live/audio-aac_sv.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "audio-aac_sv");
        return m3u8;
      })
      .get("/live/sub-cc_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.VOD, "sub-cc_en");
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const audioVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["audio"];
    const subVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["subtitle"];

    const bandwidths = Object.keys(videoVariants);
    const aGroups = Object.keys(audioVariants);
    const sGroups = Object.keys(subVariants);

    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(targetEndIndex);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndIndex - 1}.ts`
      );
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
    });

    aGroups.forEach((group) => {
      const langs = Object.keys(audioVariants[group]);
      langs.forEach((lang) => {
        const segList = audioVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/audio-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(targetEndIndex);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/audio-${group}_${lang}-seg_${targetEndIndex - 1}.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });

    sGroups.forEach((group) => {
      const langs = Object.keys(subVariants[group]);
      langs.forEach((lang) => {
        const segList = subVariants[group][lang].segList;
        const lastIdx = segList.length - 1;
        expect(segList[0].index).toBe(1);
        expect(segList[0].uri).toBe(`https://mock.mock.com/live/sub-${group}_${lang}-seg_0.ts`);
        expect(segList[lastIdx - 1].index).toBe(targetEndIndex);
        expect(segList[lastIdx - 1].uri).toBe(
          `https://mock.mock.com/live/sub-${group}_${lang}-seg_${targetEndIndex - 1}.ts`
        );
        expect(segList[lastIdx].index).toBe(null);
        expect(segList[lastIdx].endlist).toBe(true);
      });
    });
  });
});

// HLSRecorder: Cookies
describe("HLSRecorder, when source requires cookie", () => {
  beforeEach(() => {
    jasmine.clock().install();
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  it("should record Live type HLS stream, obtain cookies if any and pass cookieJar in 'mseq-increment' event", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const targetEndlistIndex = 20;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10, // duration for all segments in playlist
      START_ON: 0, // top segment in playlist has this index
      END_ON: 6, // last segement in playlist h as this index
    });
    // Mock Source Becomming a VOD,
    // will slap on an endlist tag at this seg index
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant(), {
        "Content-Type": "application/x-mpegURL;charset=UTF-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache",
        "strict-transport-security": "max-age=31536000; includeSubDomains",
        "cache-control": "public, max-age=60",
        "access-control-allow-credentials": "true",
        "set-cookie": "jwt=eyJhbGcihw; HttpOnly; SameSite=None; Path=/live",
        "access-control-max-age": "600",
      })
      .get("/live/level_0.m3u8")
      .reply(function (uri: string, requestBody: any) {
        if (!this.req.headers["cookie"].includes("jwt=eyJhbGcihw")) {
          return [201, "Invalid Cookie"];
        } else {
          const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
          mockHLSSource.pushSegments("video-500500", 1);
          return [200, m3u8];
        }
      })
      .get("/live/level_1.m3u8")
      .reply(function (uri: string, requestBody: any) {
        if (!this.req.headers["cookie"].includes("jwt=eyJhbGcihw")) {
          return [201, "Invalid Cookie"];
        } else {
          const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
          mockHLSSource.pushSegments("video-700700", 1);
          return [200, m3u8];
        }
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      // Check First Segment
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      // Check Second-to-Last Segment
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      // Check Last Segment
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0); // Event stream is on the same mseq...
    });
  });
});

// HLSRecorder: PLAYLIST-TYPE=EVENT
describe("HLSRecorder, when source is EVENT,", () => {
  let mockHLSSource: MockLiveM3U8Generator;
  beforeEach(() => {
    jasmine.clock().install();
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10, // duration for all segments in playlist
      START_ON: 0, // top segment in playlist has this index
      END_ON: 6, // last segement in playlist h as this index
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  it("should record Event type HLS stream, and end recording when #EXT-X-ENDLIST appears in HLS stream", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const targetEndlistIndex = 15;
    // Mock Source Becomming a VOD,
    // will slap on an endlist tag at this seg index
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      // Check First Segment
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      // Check Second-to-Last Segment
      expect(segList[lastIdx - 1].index).toBe(15);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      // Check Last Segment
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(0); // Event stream is on the same mseq...
    });
  });
});

describe("HLSRecorder, when source is not perfect,", () => {
  beforeEach(() => {
    jasmine.clock().install();
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  it("should record Live type HLS stream, and handle if source mseq increases more than 1 step", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const targetEndlistIndex = 21;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 3);
        mockHLSSource.pushSegments("video-500500", 3);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 3);
        mockHLSSource.pushSegments("video-700700", 3);
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(21);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(15);
    });
  });
  it("should record Live type HLS stream, and handle if source mseq accross variants are not synced", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    let countA = 0;
    let countB = 0;
    const targetEndlistIndex = 21;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        countA++;
        if (countA !== 3) {
          mockHLSSource.shiftSegments("video-500500", 1);
          mockHLSSource.pushSegments("video-500500", 1);
        }
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        countB++;
        if (countB !== 4) {
          mockHLSSource.shiftSegments("video-700700", 1);
          mockHLSSource.pushSegments("video-700700", 1);
        }
        return m3u8;
      });

    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-${bw}-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(targetEndlistIndex);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-${bw}-seg_${targetEndlistIndex - 1}.ts`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(15);
    });
  });
  it("should record Live type HLS stream, and handle if source is not a multi-variant manifest", async () => {
    let LAST_RETURNED_EVENT_DATA: any;
    const targetEndlistIndex = 21;
    let countA = 0;
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: targetEndlistIndex,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/video-500500.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        countA++;
        if (countA !== 1) {
          mockHLSSource.shiftSegments("video-500500", 1);
          mockHLSSource.pushSegments("video-500500", 1);
        }
        return m3u8;
      });

    const recorder = new HLSRecorder("https://mock.mock.com/live/video-500500.m3u8", {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: { allPlaylistSegments: ISegments }) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-500500-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(21);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-500500-seg_${targetEndlistIndex - 1}.ts`
      );
      expect(segList[targetEndlistIndex].index).toBe(null);
      expect(segList[targetEndlistIndex].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(15);
    });
  });
});

describe("HLSRecorder, when source is only a media manifest,", () => {
  beforeEach(() => {
    jasmine.clock().install();
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });
  it("should record Live type HLS stream, and handle when target recording duration is reached", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 1,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        _mockHLSSource.pushSegments("video-500500", 1);
        _mockHLSSource.shiftSegments("video-500500", 1);
        return m3u8;
      });
    const recorder = new HLSRecorder(mockBaseUri + "live/level_0.m3u8", {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-500500-seg_1.ts`); // <-- 1 not 0, since HLSRecorder will send req to nock twice in one iteration for this case
      expect(segList[lastIdx - 1].index).toBe(12);
      expect(segList[lastIdx - 1].uri).toBe(`https://mock.mock.com/live/video-500500-seg_12.ts`);
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(8);
    });
  });
  it("should record Event type HLS stream, and handle when Event ends", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 1,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: 20,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        _mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      });
    const recorder = new HLSRecorder(mockBaseUri + "live/level_0.m3u8", {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-500500-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-500500-seg_${20 - 1}.ts`
      );
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(1);
    });
  });
  it("should record VOD type HLS stream, and handle it", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    let _m3u8: string | null = "";
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 1,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 21,
      VERSION: 5,
      INDEP_SEGS: true,
    });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: 20,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        return m3u8;
      });
    const recorder = new HLSRecorder(mockBaseUri + "live/level_0.m3u8", {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
      let level_0 = parseInt(Object.keys(data.allPlaylistSegments.video)[0]);
      _m3u8 = await GenerateMediaM3U8(level_0, {
        allSegments: LAST_RETURNED_EVENT_DATA.allPlaylistSegments,
        targetDuration: recorder.recorderM3U8TargetDuration,
        mseq: 0,
        independentSegments: recorder.getAdditionalSourcePlaylistInfo().independentSegments,
        version: recorder.getAdditionalSourcePlaylistInfo().version,
      });
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const videoVariants = LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"];
    const bandwidths = Object.keys(videoVariants);
    bandwidths.forEach((bw) => {
      const segList = videoVariants[bw].segList;
      const lastIdx = segList.length - 1;

      expect(_m3u8?.indexOf("#EXT-X-VERSION:5")).not.toBe(-1);
      expect(_m3u8?.indexOf("#EXT-X-INDEPENDENT-SEGMENTS")).not.toBe(-1);
      expect(segList[0].index).toBe(1);
      expect(segList[0].uri).toBe(`https://mock.mock.com/live/video-500500-seg_0.ts`);
      expect(segList[lastIdx - 1].index).toBe(20);
      expect(segList[lastIdx - 1].uri).toBe(
        `https://mock.mock.com/live/video-500500-seg_${20 - 1}.ts`
      );
      expect(segList[lastIdx].index).toBe(null);
      expect(segList[lastIdx].endlist).toBe(true);
      expect(LAST_RETURNED_EVENT_DATA.allPlaylistSegments["video"][bw].mediaSeq).toBe(1);
    });
  });
  it("should pass through and re-emit an unrecognized playlist-level tag, preserving it verbatim", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const FUTURE_TAG = `#EXT-X-FUTURE-TAG:FOO=1,BAR="baz"`;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    let _m3u8: string | null = "";
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 1,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 21,
      VERSION: 5,
      EXTRA_PLAYLIST_TAGS: [FUTURE_TAG],
    });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: 20,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        return m3u8;
      });
    const recorder = new HLSRecorder(mockBaseUri + "live/level_0.m3u8", {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
      let level_0 = parseInt(Object.keys(data.allPlaylistSegments.video)[0]);
      _m3u8 = await GenerateMediaM3U8(level_0, {
        allSegments: LAST_RETURNED_EVENT_DATA.allPlaylistSegments,
        targetDuration: recorder.recorderM3U8TargetDuration,
        mseq: 0,
        version: recorder.getAdditionalSourcePlaylistInfo().version,
        unrecognizedTags: recorder.getAdditionalSourcePlaylistInfo().unrecognizedTags,
      });
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    const sourceInfo = recorder.getAdditionalSourcePlaylistInfo();
    // The unrecognized tag was captured under its raw tag name, verbatim...
    expect(sourceInfo.unrecognizedTags).toBeDefined();
    expect(sourceInfo.unrecognizedTags!["EXT-X-FUTURE-TAG"]).toBe(`FOO=1,BAR="baz"`);
    // ...and recognized/handled tags were NOT misclassified as unrecognized.
    expect(sourceInfo.unrecognizedTags!["version"]).toBeUndefined();
    expect(sourceInfo.unrecognizedTags!["mediaSequence"]).toBeUndefined();
    expect(sourceInfo.unrecognizedTags!["targetDuration"]).toBeUndefined();

    // ...and it is re-emitted verbatim in the regenerated manifest, exactly once.
    expect(_m3u8?.indexOf(FUTURE_TAG)).not.toBe(-1);
    expect(_m3u8?.split(FUTURE_TAG).length).toBe(2);
    // Currently-supported tags are still emitted as before.
    expect(_m3u8?.indexOf("#EXT-X-VERSION:5")).not.toBe(-1);
    expect(_m3u8?.indexOf("#EXT-X-TARGETDURATION:")).not.toBe(-1);
  });
  it("should pass through an unrecognized SEGMENT-level tag, round-tripping it to the correct segment", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    // A made-up per-segment tag with no @eyevinn/m3u8 handler, placed before one specific segment.
    const SEG_TAG = `#EXT-X-SEGMENT-NOTE:ID=7`;
    const TARGET_SEGMENT_INDEX = 5;
    nock.cleanAll();
    const _mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    let _m3u8: string | null = "";
    _mockHLSSource.setMultiVariant(config);
    _mockHLSSource.setInitPlaylistData({
      MSEQ: 1,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 21,
      VERSION: 5,
    });
    // Emit the unknown tag immediately before the target segment's #EXTINF (stopAfter: false so
    // the segment itself is still written), and close the playlist as VOD after segment 19.
    _mockHLSSource.insertAt({
      replacementString: SEG_TAG,
      targetSegmentIndex: TARGET_SEGMENT_INDEX,
      stopAfter: false,
    });
    _mockHLSSource.insertAt({
      replacementString: "#EXT-X-ENDLIST",
      targetSegmentIndex: 20,
      stopAfter: true,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = _mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        return m3u8;
      });
    const recorder = new HLSRecorder(mockBaseUri + "live/level_0.m3u8", {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
      let level_0 = parseInt(Object.keys(data.allPlaylistSegments.video)[0]);
      _m3u8 = await GenerateMediaM3U8(level_0, {
        allSegments: LAST_RETURNED_EVENT_DATA.allPlaylistSegments,
        targetDuration: recorder.recorderM3U8TargetDuration,
        mseq: 0,
        version: recorder.getAdditionalSourcePlaylistInfo().version,
        unrecognizedTags: recorder.getAdditionalSourcePlaylistInfo().unrecognizedTags,
      });
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    // The tag is attributed to the matching segment (by uri) as a verbatim, ordered extraTags entry.
    const videoKey = Object.keys(LAST_RETURNED_EVENT_DATA.allPlaylistSegments.video)[0];
    const segList: any[] = LAST_RETURNED_EVENT_DATA.allPlaylistSegments.video[videoKey].segList;
    const taggedSeg = segList.find(
      (s: any) => s.uri && s.uri.indexOf("video-500500-seg_5.ts") !== -1
    );
    expect(taggedSeg).toBeDefined();
    expect(taggedSeg.extraTags).toEqual([SEG_TAG]);
    // Neighbouring segments are untouched.
    const neighbourSeg = segList.find(
      (s: any) => s.uri && s.uri.indexOf("video-500500-seg_6.ts") !== -1
    );
    expect(neighbourSeg).toBeDefined();
    expect(neighbourSeg.extraTags).toBeUndefined();
    // A segment-scoped unknown tag must NOT leak into the playlist-level (header) capture.
    const sourceInfo = recorder.getAdditionalSourcePlaylistInfo();
    expect(
      sourceInfo.unrecognizedTags && sourceInfo.unrecognizedTags["EXT-X-SEGMENT-NOTE"]
    ).toBeUndefined();

    // ...and it round-trips into the regenerated manifest exactly once, in the right position:
    // immediately before the target segment's #EXTINF/URI.
    expect(_m3u8?.indexOf(SEG_TAG)).not.toBe(-1);
    expect(_m3u8?.split(SEG_TAG).length).toBe(2);
    const lines = (_m3u8 as string).split("\n");
    const tagLineIdx = lines.indexOf(SEG_TAG);
    expect(tagLineIdx).toBeGreaterThan(-1);
    expect(lines[tagLineIdx + 1].indexOf("#EXTINF")).toBe(0);
    expect(lines[tagLineIdx + 2].indexOf("video-500500-seg_5.ts")).not.toBe(-1);
    // The tag appears nowhere in the header (before the first segment URI).
    const firstSegUriIdx = lines.findIndex((l) => l.indexOf("video-500500-seg_0.ts") !== -1);
    expect(lines.slice(0, firstSegUriIdx).indexOf(SEG_TAG)).toBe(-1);
  });
});

// TODO: Test error/failing cases
describe("HLSRecorder, when ", () => {
  beforeEach(() => {
    jasmine.clock().install();
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });

  it("should record Live type HLS stream, ----- ", async () => {});
});

// TODO: Test Channel Engine Support
describe("HLSRecorder, when ", () => {
  beforeEach(() => {
    jasmine.clock().install();
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });

  it("should record Live type HLS stream, ----- ", async () => {});
});

// HLSRecorder: sessionId
describe("HLSRecorder, when a sessionId is provided,", () => {
  let mockHLSSource: MockLiveM3U8Generator;
  beforeEach(() => {
    jasmine.clock().install();
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      });
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    nock.cleanAll();
  });

  it("should include the sessionId in the emitted mseq-increment payload", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const recorder = new HLSRecorder(
      mockLiveUri,
      {
        recordDuration: 120,
        windowSize: -1,
        vod: true,
      },
      "xyz-session-123"
    );
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    expect(LAST_RETURNED_EVENT_DATA.sessionId).toBe("xyz-session-123");
  });

  it("should keep current behavior when no sessionId is provided (sessionId is undefined)", async () => {
    let LAST_RETURNED_EVENT_DATA: IMseqIncrementEventPayload | any;
    const recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    recorder.on("mseq-increment", async (data: IMseqIncrementEventPayload) => {
      LAST_RETURNED_EVENT_DATA = data;
    });
    recorder.on("error", (err: any) => {
      throw new Error("Something Bad Happend (>.<)" + err);
    });

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());
    await recorder.start();

    expect(LAST_RETURNED_EVENT_DATA.sessionId).toBeUndefined();
  });
});

// HLSRecorder: forceMediaSequenceSync (demuxed, non-aligning media-sequences)
describe("HLSRecorder, when a demuxed source has video/audio media-sequences that never align,", () => {
  // Builds a demuxed LIVE source where the audio variant carries a constant
  // media-sequence offset relative to the video variants, so the two media
  // types never share the same media-sequence on any fetch attempt.
  const buildMockSource = () => {
    const mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [aTracks[0]], // single audio variant (aac/en)
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    mockHLSSource.setInitPlaylistData({
      MSEQ: 0,
      DSEQ: 0,
      TARGET_DUR: 10,
      START_ON: 0,
      END_ON: 6,
    });
    // Give the audio variant a constant media-sequence offset vs video so the
    // two media types can never be forced into the same media-sequence.
    mockHLSSource.liveStreamData["audio-aac_en"].MSEQ = 100;
    mockHLSSource.liveStreamData["audio-aac_en"].START_ON = 100;
    mockHLSSource.liveStreamData["audio-aac_en"].END_ON = 106;

    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant())
      .get("/live/level_0.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-500500");
        mockHLSSource.shiftSegments("video-500500", 1);
        mockHLSSource.pushSegments("video-500500", 1);
        return m3u8;
      })
      .get("/live/level_1.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "video-700700");
        mockHLSSource.shiftSegments("video-700700", 1);
        mockHLSSource.pushSegments("video-700700", 1);
        return m3u8;
      })
      .get("/live/audio-aac_en.m3u8")
      .reply(200, () => {
        const m3u8 = mockHLSSource.getMediaPlaylistM3U8(EnumStreamType.LIVE, "audio-aac_en");
        mockHLSSource.shiftSegments("audio-aac_en", 1);
        mockHLSSource.pushSegments("audio-aac_en", 1);
        return m3u8;
      });
    return mockHLSSource;
  };

  afterEach(() => {
    nock.cleanAll();
  });

  it("should NOT collect manifests with the flag at its default (forceMediaSequenceSync=true)", async () => {
    buildMockSource();
    const recorder: any = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
    });
    // Default must preserve today's behavior.
    expect(recorder.forceMediaSequenceSync).toBe(true);

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());

    const parserData = await recorder._fetchAndParseMasterManifest(mockLiveUri);
    recorder.livePlaylistUris = parserData.playlistURIs;

    await recorder._fetchAllPlaylistManifest();

    // Cross-media-type sync never satisfied -> nothing collected.
    expect(Object.keys(recorder.mediaManifests).length).toBe(0);
    expect(Object.keys(recorder.audioManifests).length).toBe(0);
  });

  it("should collect manifests per media type independently when forceMediaSequenceSync=false", async () => {
    buildMockSource();
    const recorder: any = new HLSRecorder(mockLiveUri, {
      recordDuration: 120,
      windowSize: -1,
      vod: true,
      forceMediaSequenceSync: false,
    });
    expect(recorder.forceMediaSequenceSync).toBe(false);

    spyOn(recorder, "_timer").and.callFake(() => Promise.resolve());

    const parserData = await recorder._fetchAndParseMasterManifest(mockLiveUri);
    recorder.livePlaylistUris = parserData.playlistURIs;

    await recorder._fetchAllPlaylistManifest();

    // Each media type is internally consistent -> collected despite video/audio
    // being on different media-sequences.
    const videoBandwidths = Object.keys(recorder.mediaManifests);
    expect(videoBandwidths.length).toBe(2);
    expect(Object.keys(recorder.audioManifests)).toContain("aac");
    expect(Object.keys(recorder.audioManifests["aac"])).toContain("en");
    videoBandwidths.forEach((bw) => {
      expect(typeof recorder.mediaManifests[bw]).toBe("string");
    });
  });
});

// _extractUnrecognizedSegmentTags: per-segment attribution of unknown tags, including the
// HLS-legal placement of a segment tag BETWEEN its #EXTINF and its URI.
describe("HLSRecorder._extractUnrecognizedSegmentTags, segment-tag attribution,", () => {
  let recorder: HLSRecorder;
  beforeEach(() => {
    recorder = new HLSRecorder(mockLiveUri, {
      recordDuration: -1,
      windowSize: -1,
      vod: true,
    });
  });
  afterEach(() => {
    nock.cleanAll();
  });

  it("attributes a tag placed AFTER a segment's URI (before the next #EXTINF) to the next segment", () => {
    const manifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:10",
      "#EXTINF:10.0,",
      "a.ts",
      "#EXT-X-GAP",
      "#EXTINF:10.0,",
      "b.ts",
      "#EXTINF:10.0,",
      "c.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const { tagsByIndex, segmentTagKeys } = recorder._extractUnrecognizedSegmentTags(manifest);
    // #EXT-X-GAP sits after a.ts and before b.ts's #EXTINF -> it belongs to b.ts (index 1).
    expect(tagsByIndex).toEqual({ 1: ["#EXT-X-GAP"] });
    expect(segmentTagKeys.has("EXT-X-GAP")).toBe(true);
  });

  it("attributes a tag placed BETWEEN a MIDDLE segment's #EXTINF and its URI to THAT segment", () => {
    // #EXTINF / a.ts / #EXTINF / #EXT-X-GAP / b.ts / #EXTINF / c.ts
    // The old (flush-on-#EXTINF) logic wrongly moved #EXT-X-GAP from b.ts to c.ts, marking the
    // good segment a gap and missing the real one. The tag must land on b.ts (index 1).
    const manifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:10",
      "#EXTINF:10.0,",
      "a.ts",
      "#EXTINF:10.0,",
      "#EXT-X-GAP",
      "b.ts",
      "#EXTINF:10.0,",
      "c.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const { tagsByIndex, segmentTagKeys } = recorder._extractUnrecognizedSegmentTags(manifest);
    expect(tagsByIndex).toEqual({ 1: ["#EXT-X-GAP"] });
    // The good segments carry no extra tags.
    expect(tagsByIndex[0]).toBeUndefined();
    expect(tagsByIndex[2]).toBeUndefined();
    expect(segmentTagKeys.has("EXT-X-GAP")).toBe(true);
  });

  it("attributes a tag placed BETWEEN the LAST segment's #EXTINF and its URI to the last segment (not dropped to the header)", () => {
    // #EXTINF / a.ts / #EXTINF / #EXT-X-GAP / b.ts   (b.ts is the final segment)
    // The old logic never flushed (no trailing #EXTINF), so the tag was lost from the segment and
    // leaked into the playlist-level capture. It must now land on b.ts (index 1).
    const manifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:10",
      "#EXTINF:10.0,",
      "a.ts",
      "#EXTINF:10.0,",
      "#EXT-X-GAP",
      "b.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const { tagsByIndex, segmentTagKeys } = recorder._extractUnrecognizedSegmentTags(manifest);
    expect(tagsByIndex).toEqual({ 1: ["#EXT-X-GAP"] });
    expect(segmentTagKeys.has("EXT-X-GAP")).toBe(true);
  });

  it("treats tags BEFORE the first #EXTINF as header tags, never attributing them to a segment", () => {
    const manifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:10",
      "#EXT-X-CUSTOM-HEADER:yes",
      "#EXTINF:10.0,",
      "a.ts",
      "#EXTINF:10.0,",
      "b.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const { tagsByIndex, segmentTagKeys } = recorder._extractUnrecognizedSegmentTags(manifest);
    expect(tagsByIndex).toEqual({});
    expect(segmentTagKeys.has("EXT-X-CUSTOM-HEADER")).toBe(false);
  });
});
