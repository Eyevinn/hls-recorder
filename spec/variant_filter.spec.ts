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
