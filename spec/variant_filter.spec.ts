const nock = require("nock");
import { HLSRecorder, IVariantFilter } from "..";
import { GenerateMasterM3U8 } from "../util/manifest_generator";
import {
  MockLiveM3U8Generator,
  ISetMultiVariantInput,
} from "./support/MockLiveM3U8Generator";

const mockBaseUri = "https://mock.mock.com/";
const mockLiveUri = "https://mock.mock.com/live/master.m3u8";

// Three video profiles spanning distinct bandwidths and resolution heights so
// bandwidth- and resolution-based filters can each pick a different subset.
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
  {
    bandwidth: 2000000,
    width: 1920,
    height: 1080,
    codecs: "avc1.640028",
  },
];

// VIDEO variant filter (bandwidth + resolution)
describe("HLSRecorder variantFilter", () => {
  let mockHLSSource: MockLiveM3U8Generator;

  beforeEach(() => {
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracks,
      audioTracks: [],
      subtitleTracks: [],
    };
    mockHLSSource.setMultiVariant(config);
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant());
  });

  afterEach(() => {
    nock.cleanAll();
  });

  async function collectAndRegenerate(
    variantFilter?: IVariantFilter
  ): Promise<{ collectedBandwidths: string[]; master: string }> {
    const recorder = new HLSRecorder(mockLiveUri, { variantFilter });
    const parserData = await (recorder as any)._fetchAndParseMasterManifest(mockLiveUri);
    const collectedBandwidths = Object.keys(parserData.playlistURIs.video);
    const master = (await GenerateMasterM3U8(parserData.masterM3U, variantFilter)) as string;
    return { collectedBandwidths, master };
  }

  it("keeps all variants (and advertises all) when variantFilter is unset", async () => {
    const { collectedBandwidths, master } = await collectAndRegenerate(undefined);

    expect(collectedBandwidths.sort()).toEqual(["2000000", "500500", "700700"]);
    expect(master).toContain("BANDWIDTH=500500");
    expect(master).toContain("BANDWIDTH=700700");
    expect(master).toContain("BANDWIDTH=2000000");
  });

  it("collects only variants passing a bandwidth min/max bound and omits the rest from the master", async () => {
    const { collectedBandwidths, master } = await collectAndRegenerate({
      bandwidth: { min: 600000, max: 1000000 },
    });

    // Only 700700 lies within [600000, 1000000]
    expect(collectedBandwidths).toEqual(["700700"]);
    expect(master).toContain("BANDWIDTH=700700");
    expect(master).not.toContain("BANDWIDTH=500500");
    expect(master).not.toContain("BANDWIDTH=2000000");
  });

  it("collects only variants in a bandwidth allow-list and omits the rest from the master", async () => {
    const { collectedBandwidths, master } = await collectAndRegenerate({
      bandwidth: { allowList: [500500, 2000000] },
    });

    expect(collectedBandwidths.sort()).toEqual(["2000000", "500500"]);
    expect(master).toContain("BANDWIDTH=500500");
    expect(master).toContain("BANDWIDTH=2000000");
    expect(master).not.toContain("BANDWIDTH=700700");
  });

  it("collects only variants passing a resolution min/max height bound and omits the rest from the master", async () => {
    const { collectedBandwidths, master } = await collectAndRegenerate({
      resolution: { minHeight: 300, maxHeight: 600 },
    });

    // Only the 1280x534 (height 534) profile fits [300, 600]
    expect(collectedBandwidths).toEqual(["700700"]);
    expect(master).toContain("RESOLUTION=1280x534");
    expect(master).not.toContain("BANDWIDTH=500500");
    expect(master).not.toContain("BANDWIDTH=2000000");
  });

  it("collects only variants in a resolution allow-list and omits the rest from the master", async () => {
    const { collectedBandwidths, master } = await collectAndRegenerate({
      resolution: { allowList: ["1920x1080"] },
    });

    expect(collectedBandwidths).toEqual(["2000000"]);
    expect(master).toContain("RESOLUTION=1920x1080");
    expect(master).not.toContain("BANDWIDTH=500500");
    expect(master).not.toContain("BANDWIDTH=700700");
  });

  it("applies bandwidth AND resolution constraints together", async () => {
    const { collectedBandwidths, master } = await collectAndRegenerate({
      bandwidth: { min: 600000 },
      resolution: { maxHeight: 600 },
    });

    // bandwidth >= 600000 -> {700700, 2000000}; height <= 600 -> {500500, 700700}
    // intersection -> {700700}
    expect(collectedBandwidths).toEqual(["700700"]);
    expect(master).toContain("BANDWIDTH=700700");
    expect(master).not.toContain("BANDWIDTH=500500");
    expect(master).not.toContain("BANDWIDTH=2000000");
  });
});

// AUDIO + SUBTITLE media-track filter (group-id + language)
describe("HLSRecorder variantFilter (audio/subtitle tracks)", () => {
  let mockHLSSource: MockLiveM3U8Generator;

  // Two audio groups, each with multiple languages, so group-id and language
  // allow-lists each select a distinct subset.
  const aTracks = [
    { groupId: "audio-aac", language: "en", name: "English", default: true },
    { groupId: "audio-aac", language: "sv", name: "Svenska", default: false },
    { groupId: "audio-ec3", language: "en", name: "English (EC3)", default: false },
  ];
  // Two subtitle groups across two languages.
  const sTracks = [
    { groupId: "subs", language: "en", name: "English", default: true },
    { groupId: "subs", language: "sv", name: "Svenska", default: false },
    { groupId: "subs-forced", language: "en", name: "English Forced", default: false },
  ];
  // One video stream-inf referencing the "audio-aac" audio group and the
  // "subs" subtitle group, so dangling-reference stripping can be exercised.
  const vTracksWithRefs = [
    {
      bandwidth: 700700,
      width: 1280,
      height: 534,
      codecs: "avc1.42c00c",
      audio: "audio-aac",
      subtitle: "subs",
    },
  ];

  beforeEach(() => {
    mockHLSSource = new MockLiveM3U8Generator();
    const config: ISetMultiVariantInput = {
      videoTracks: vTracksWithRefs,
      audioTracks: aTracks,
      subtitleTracks: sTracks,
    };
    mockHLSSource.setMultiVariant(config);
    nock(mockBaseUri)
      .persist()
      .get("/live/master.m3u8")
      .reply(200, mockHLSSource.getMultiVariant());
  });

  afterEach(() => {
    nock.cleanAll();
  });

  // Collect returns { audio: {group: {lang: uri}}, subtitle: {...} }. Flatten to
  // "group/lang" strings for easy assertions.
  function flattenMedia(section: { [g: string]: { [l: string]: string } }): string[] {
    const out: string[] = [];
    Object.keys(section).forEach((group) => {
      Object.keys(section[group]).forEach((lang) => {
        out.push(`${group}/${lang}`);
      });
    });
    return out.sort();
  }

  async function collectAndRegenerate(
    variantFilter?: IVariantFilter
  ): Promise<{ audio: string[]; subtitle: string[]; master: string }> {
    const recorder = new HLSRecorder(mockLiveUri, { variantFilter });
    const parserData = await (recorder as any)._fetchAndParseMasterManifest(mockLiveUri);
    const master = (await GenerateMasterM3U8(parserData.masterM3U, variantFilter)) as string;
    return {
      audio: flattenMedia(parserData.playlistURIs.audio),
      subtitle: flattenMedia(parserData.playlistURIs.subtitle),
      master,
    };
  }

  it("keeps all audio/subtitle tracks when variantFilter is unset", async () => {
    const { audio, subtitle, master } = await collectAndRegenerate(undefined);

    expect(audio).toEqual(["audio-aac/en", "audio-aac/sv", "audio-ec3/en"]);
    expect(subtitle).toEqual(["subs-forced/en", "subs/en", "subs/sv"]);
    expect(master).toContain('GROUP-ID="audio-aac"');
    expect(master).toContain('GROUP-ID="audio-ec3"');
    expect(master).toContain('GROUP-ID="subs"');
    expect(master).toContain('GROUP-ID="subs-forced"');
    // The video stream-inf keeps both group references.
    expect(master).toContain('AUDIO="audio-aac"');
    expect(master).toContain('SUBTITLES="subs"');
  });

  it("restricts audio by group-id in both collected URIs and regenerated master", async () => {
    const { audio, master } = await collectAndRegenerate({
      audio: { groupId: ["audio-aac"] },
    });

    expect(audio).toEqual(["audio-aac/en", "audio-aac/sv"]);
    expect(master).toContain('GROUP-ID="audio-aac"');
    expect(master).not.toContain('GROUP-ID="audio-ec3"');
    // audio-aac still referenced, so the stream-inf keeps AUDIO.
    expect(master).toContain('AUDIO="audio-aac"');
  });

  it("restricts audio by language in both collected URIs and regenerated master", async () => {
    const { audio, master } = await collectAndRegenerate({
      audio: { language: ["en"] },
    });

    expect(audio).toEqual(["audio-aac/en", "audio-ec3/en"]);
    // Swedish audio dropped everywhere; the master lists no sv audio URI.
    expect(master).not.toContain("master-audiotrack_audio-aac_sv.m3u8");
    expect(master).toContain("master-audiotrack_audio-aac_en.m3u8");
    expect(master).toContain("master-audiotrack_audio-ec3_en.m3u8");
  });

  it("restricts audio by group-id AND language together", async () => {
    const { audio, master } = await collectAndRegenerate({
      audio: { groupId: ["audio-aac"], language: ["sv"] },
    });

    expect(audio).toEqual(["audio-aac/sv"]);
    expect(master).toContain("master-audiotrack_audio-aac_sv.m3u8");
    expect(master).not.toContain("master-audiotrack_audio-aac_en.m3u8");
    expect(master).not.toContain('GROUP-ID="audio-ec3"');
  });

  it("restricts subtitles by group-id in both collected URIs and regenerated master", async () => {
    const { subtitle, master } = await collectAndRegenerate({
      subtitle: { groupId: ["subs"] },
    });

    expect(subtitle).toEqual(["subs/en", "subs/sv"]);
    expect(master).toContain('GROUP-ID="subs"');
    expect(master).not.toContain('GROUP-ID="subs-forced"');
    expect(master).toContain('SUBTITLES="subs"');
  });

  it("restricts subtitles by language in both collected URIs and regenerated master", async () => {
    const { subtitle, master } = await collectAndRegenerate({
      subtitle: { language: ["sv"] },
    });

    expect(subtitle).toEqual(["subs/sv"]);
    expect(master).toContain("master-subtrack_subs_sv.m3u8");
    expect(master).not.toContain("master-subtrack_subs_en.m3u8");
    expect(master).not.toContain("master-subtrack_subs-forced_en.m3u8");
  });

  it("strips a video stream-inf AUDIO reference whose group is fully filtered out", async () => {
    // Filtering audio down to group audio-ec3 removes audio-aac entirely, but
    // the single video stream-inf references audio-aac.
    const { audio, master } = await collectAndRegenerate({
      audio: { groupId: ["audio-ec3"] },
    });

    expect(audio).toEqual(["audio-ec3/en"]);
    expect(master).not.toContain('GROUP-ID="audio-aac"');
    // The dangling AUDIO="audio-aac" reference is removed from the stream-inf.
    expect(master).not.toContain('AUDIO="audio-aac"');
    // Subtitle reference is untouched (no subtitle filter supplied).
    expect(master).toContain('SUBTITLES="subs"');
    // Video profile itself is still advertised.
    expect(master).toContain("BANDWIDTH=700700");
  });

  it("strips a video stream-inf SUBTITLES reference whose group is fully filtered out", async () => {
    // Filtering subtitles to subs-forced removes the referenced subs group.
    const { subtitle, master } = await collectAndRegenerate({
      subtitle: { groupId: ["subs-forced"] },
    });

    expect(subtitle).toEqual(["subs-forced/en"]);
    expect(master).not.toContain('GROUP-ID="subs"');
    expect(master).toContain('GROUP-ID="subs-forced"');
    // The dangling SUBTITLES="subs" reference is removed from the stream-inf.
    expect(master).not.toContain('SUBTITLES="subs"');
    // Audio reference untouched (no audio filter supplied).
    expect(master).toContain('AUDIO="audio-aac"');
    expect(master).toContain("BANDWIDTH=700700");
  });

  it("filters audio and subtitles independently of video", async () => {
    const { audio, subtitle, master } = await collectAndRegenerate({
      bandwidth: { allowList: [700700] },
      audio: { groupId: ["audio-aac"] },
      subtitle: { language: ["en"] },
    });

    expect(audio).toEqual(["audio-aac/en", "audio-aac/sv"]);
    expect(subtitle).toEqual(["subs-forced/en", "subs/en"]);
    expect(master).toContain("BANDWIDTH=700700");
    expect(master).not.toContain('GROUP-ID="audio-ec3"');
    expect(master).not.toContain("master-subtrack_subs_sv.m3u8");
  });
});
