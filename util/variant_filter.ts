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
 * Restrict AUDIO or SUBTITLE media tracks by group-id and/or language. Each
 * field is an allow-list; a track is kept only if it satisfies every provided
 * constraint (group-id AND language). An empty/omitted field is not applied.
 */
export interface IMediaTrackFilter {
  groupId?: string[]; // allow-list of GROUP-ID values; track kept only if its group-id is in the list
  language?: string[]; // allow-list of LANGUAGE values; track kept only if its language is in the list
}

/**
 * Predicate-style config limiting which variants the recorder fetches and
 * advertises. When unset, all variants are kept. A video variant is kept only
 * if it satisfies every provided sub-filter (bandwidth AND resolution); an
 * audio/subtitle track is kept only if it satisfies its sub-filter (group-id
 * AND language). Each media type is filtered independently of the others.
 */
export interface IVariantFilter {
  bandwidth?: IBandwidthFilter;
  resolution?: IResolutionFilter;
  audio?: IMediaTrackFilter;
  subtitle?: IMediaTrackFilter;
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

function matchesMediaTrackFilter(
  groupId: string | undefined,
  language: string | undefined,
  filter: IMediaTrackFilter
): boolean {
  if (filter.groupId && filter.groupId.length > 0) {
    if (groupId === undefined || !filter.groupId.includes(groupId)) {
      return false;
    }
  }
  if (filter.language && filter.language.length > 0) {
    if (language === undefined || !filter.language.includes(language)) {
      return false;
    }
  }
  return true;
}

/**
 * Shared match logic for AUDIO/SUBTITLE media tracks, used by both the
 * media-item collection loops and the master manifest regeneration so filtered
 * tracks are neither fetched nor advertised. Reads group-id/language directly
 * off an @eyevinn/m3u8 MediaItem.
 *
 * `filterSection` is the relevant sub-filter (`variantFilter.audio` or
 * `variantFilter.subtitle`). Returns true (keep) when it is unset, preserving
 * default behaviour.
 */
export function mediaItemMatchesFilter(
  mediaItem: any,
  filterSection?: IMediaTrackFilter
): boolean {
  if (!filterSection) {
    return true;
  }
  const groupId: string | undefined = mediaItem.get("group-id");
  const language: string | undefined = mediaItem.get("language");
  return matchesMediaTrackFilter(groupId, language, filterSection);
}
