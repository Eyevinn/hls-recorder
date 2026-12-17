/**
 * Restrict video variants by bandwidth. Any combination of the fields may be
 * provided; a variant must satisfy every provided constraint to be kept.
 */
export interface IBandwidthFilter {
  min?: number; // minimum bandwidth in bps (inclusive)
  max?: number; // maximum bandwidth in bps (inclusive)
  allowList?: number[]; // explicit allow-list of BANDWIDTH values; variant kept only if its bandwidth is in the list
}

/**
 * Restrict video variants by resolution. Any combination of the fields may be
 * provided; a variant must satisfy every provided constraint to be kept.
 */
export interface IResolutionFilter {
  minHeight?: number; // minimum resolution height in px (inclusive)
  maxHeight?: number; // maximum resolution height in px (inclusive)
  allowList?: string[]; // explicit allow-list of "WxH" resolution strings (e.g. "1280x720")
}

/**
 * Predicate-style config limiting which VIDEO variants the recorder fetches and
 * advertises. When unset, all variants are kept. A variant is kept only if it
 * satisfies every provided sub-filter (bandwidth AND resolution).
 *
 * Scoped to video stream items for now; audio/subtitle filtering (issue #63)
 * is expected to extend this shape with its own sub-filters while reusing the
 * matching helpers below.
 */
export interface IVariantFilter {
  bandwidth?: IBandwidthFilter;
  resolution?: IResolutionFilter;
}

function matchesBandwidthFilter(bandwidth: number | undefined, filter: IBandwidthFilter): boolean {
  if (filter.allowList && filter.allowList.length > 0) {
    if (bandwidth === undefined || !filter.allowList.includes(bandwidth)) {
      return false;
    }
  }
  if (filter.min !== undefined) {
    if (bandwidth === undefined || bandwidth < filter.min) {
      return false;
    }
  }
  if (filter.max !== undefined) {
    if (bandwidth === undefined || bandwidth > filter.max) {
      return false;
    }
  }
  return true;
}

function matchesResolutionFilter(
  resolution: number[] | undefined,
  filter: IResolutionFilter
): boolean {
  const width = Array.isArray(resolution) ? resolution[0] : undefined;
  const height = Array.isArray(resolution) ? resolution[1] : undefined;

  if (filter.allowList && filter.allowList.length > 0) {
    const resStr =
      width !== undefined && height !== undefined ? `${width}x${height}` : undefined;
    if (resStr === undefined || !filter.allowList.includes(resStr)) {
      return false;
    }
  }
  if (filter.minHeight !== undefined) {
    if (height === undefined || height < filter.minHeight) {
      return false;
    }
  }
  if (filter.maxHeight !== undefined) {
    if (height === undefined || height > filter.maxHeight) {
      return false;
    }
  }
  return true;
}

/**
 * Shared match logic used by both the variant-collection loop and the master
 * manifest regeneration so filtered-out profiles are neither fetched nor
 * advertised. Reads bandwidth/resolution directly off an @eyevinn/m3u8
 * StreamItem (bandwidth: number, resolution: [width, height]).
 *
 * Returns true (keep) when no filter is supplied, preserving default behaviour.
 */
export function videoStreamItemMatchesFilter(streamItem: any, filter?: IVariantFilter): boolean {
  if (!filter) {
    return true;
  }
  const bandwidth: number | undefined = streamItem.get("bandwidth");
  const resolution: number[] | undefined = streamItem.get("resolution");

  if (filter.bandwidth && !matchesBandwidthFilter(bandwidth, filter.bandwidth)) {
    return false;
  }
  if (filter.resolution && !matchesResolutionFilter(resolution, filter.resolution)) {
    return false;
  }
  return true;
}
