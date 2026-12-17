/**
 * DFLIX Extractor
 *
 * Flow:
 *   1. Resolve the TMDB ID to a title/year via the TMDB API.
 *   2. Ask dflix.live what it has for that title:
 *        GET /api/request-search?q=<title>&kind=<movie|tv>
 *      The response contains both the site's own library matches and the TMDB
 *      matches (with the dflix title id attached as `inLibrary`).
 *   3. Load the title payload:
 *        GET /api/title/<dflixId>
 *      which lists every available file (quality, container, stream URL and
 *      subtitles) for movies and every season/episode for TV shows.
 *   4. Return the direct stream URLs for the requested movie or episode.
 */

import { fetchJson } from '../_utils/http.js';
import log from './log.js';

export const PROVIDER_NAME = 'DFLIX';

const BASE_URL = 'https://dflix.live';
const TMDB_API_URL = 'https://api.themoviedb.org/3';
// Public TMDB v3 API key (used only to resolve TMDB IDs to titles).
const TMDB_API_KEY = '4e44d9029b1270a757cddc766a1bcb63';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const SITE_HEADERS = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${BASE_URL}/`,
    Origin: BASE_URL
};

const STREAM_HEADERS = {
    'User-Agent': USER_AGENT,
    Referer: `${BASE_URL}/`
};

/**
 * Normalize a title for loose comparisons.
 */
function normalizeTitle(value) {
    const raw = String(value == null ? '' : value).trim().toLowerCase();
    const cleaned = raw
        .replace(/[\u2018\u2019\u02bc]/g, "'")
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    // Keep non-latin titles usable: fall back to the raw lowercased string.
    return cleaned || raw;
}

function uniqueStrings(values) {
    const seen = {};
    const out = [];
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (!v || typeof v !== 'string') continue;
        const key = v.trim().toLowerCase();
        if (!key || seen[key]) continue;
        seen[key] = true;
        out.push(v.trim());
    }
    return out;
}

/**
 * Resolve a TMDB ID into title/year metadata.
 */
async function getTmdbInfo(tmdbId, mediaType) {
    const tmdbType = mediaType === 'tv' ? 'tv' : 'movie';
    const url = `${TMDB_API_URL}/${tmdbType}/${encodeURIComponent(tmdbId)}?api_key=${TMDB_API_KEY}&language=en-US`;

    const data = await fetchJson(
        PROVIDER_NAME,
        url,
        { 'User-Agent': USER_AGENT, Accept: 'application/json' }
    );

    const title = data.title || data.name || '';
    const originalTitle = data.original_title || data.original_name || '';
    const date = data.release_date || data.first_air_date || '';
    const year = date ? Number(String(date).slice(0, 4)) || null : null;

    return { tmdbType, title, originalTitle, year };
}

/**
 * Find the dflix.live internal title id for a TMDB entry.
 */
async function resolveDflixTitleId(tmdbId, info) {
    const queries = uniqueStrings([info.title, info.originalTitle]);
    if (queries.length === 0) {
        return null;
    }

    const wantedTitle = normalizeTitle(info.title);
    const wantedOriginal = normalizeTitle(info.originalTitle);
    const wantedYear = info.year;

    for (let i = 0; i < queries.length; i++) {
        const query = queries[i];
        let data;

        try {
            const url = `${BASE_URL}/api/request-search?q=${encodeURIComponent(query)}&kind=${encodeURIComponent(info.tmdbType)}`;
            data = await fetchJson(PROVIDER_NAME, url, SITE_HEADERS);
        } catch (error) {
            log('warn', `request-search failed for "${query}": ${error && error.message ? error.message : error}`);
            continue;
        }

        const tmdbList = Array.isArray(data.tmdb) ? data.tmdb : [];
        const tmdbHit = tmdbList.find(item => String(item.tmdbId) === String(tmdbId));

        if (tmdbHit && tmdbHit.inLibrary && tmdbHit.inLibrary.id) {
            log(`Matched TMDB ${tmdbId} -> DFLIX title ${tmdbHit.inLibrary.id} ("${tmdbHit.inLibrary.title}")`);
            return tmdbHit.inLibrary.id;
        }

        // Fallback: try to match a site library entry directly by title/year.
        // (Useful when dflix's TMDB match is missing but the title is present.)
        const libraryList = Array.isArray(data.library) ? data.library : [];
        const libraryHit = libraryList.find(item => {
            if (item.kind && item.kind !== info.tmdbType) return false;
            const name = normalizeTitle(item.title);
            const nameMatches = name === wantedTitle || (!!wantedOriginal && name === wantedOriginal);
            if (!nameMatches) return false;
            if (wantedYear && item.year) {
                return Math.abs(Number(item.year) - wantedYear) <= 1;
            }
            return true;
        });

        if (libraryHit) {
            log(`Matched "${info.title}" -> DFLIX title ${libraryHit.id} via library search`);
            return libraryHit.id;
        }

        if (tmdbHit) {
            // The TMDB entry is known to dflix but is not in their library.
            log(`TMDB ${tmdbId} ("${tmdbHit.title}") is not available on DFLIX`);
            return null;
        }
    }

    // Last resort: the site's plain search endpoint.
    try {
        const searchUrl = `${BASE_URL}/api/search?q=${encodeURIComponent(info.title)}&limit=20`;
        const searchData = await fetchJson(PROVIDER_NAME, searchUrl, SITE_HEADERS);
        const results = Array.isArray(searchData.results) ? searchData.results : [];
        const match = results.find(item => {
            if (item.kind && item.kind !== info.tmdbType) return false;
            const name = normalizeTitle(item.title);
            const nameMatches = name === wantedTitle || (!!wantedOriginal && name === wantedOriginal);
            if (!nameMatches) return false;
            if (wantedYear && item.year) {
                return Math.abs(Number(item.year) - wantedYear) <= 1;
            }
            return true;
        });

        if (match) {
            log(`Matched "${info.title}" -> DFLIX title ${match.id} via site search`);
            return match.id;
        }
    } catch (error) {
        log('warn', `Site search failed: ${error && error.message ? error.message : error}`);
    }

    return null;
}

/**
 * Turn a dflix "2160p" / "4K" / "SD" quality label into a consistent one.
 */
function normalizeQuality(quality) {
    const raw = String(quality == null ? '' : quality).trim();
    if (!raw) return 'Auto';

    const lower = raw.toLowerCase();
    if (lower === '4k' || lower === 'uhd' || lower === '2160' || lower === '2160p') return '2160p';
    if (lower === '1080' || lower === '1080p' || lower === 'fhd') return '1080p';
    if (lower === '720' || lower === '720p' || lower === 'hd') return '720p';
    if (lower === '480' || lower === '480p' || lower === 'sd') return '480p';
    return raw;
}

function qualityRank(quality) {
    const q = String(quality == null ? '' : quality).toLowerCase();
    if (q.indexOf('2160') !== -1 || q.indexOf('4k') !== -1) return 4;
    if (q.indexOf('1080') !== -1) return 3;
    if (q.indexOf('720') !== -1) return 2;
    if (q.indexOf('480') !== -1) return 1;
    return 0;
}

function absoluteUrl(path) {
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    if (path.charAt(0) === '/') return `${BASE_URL}${path}`;
    return `${BASE_URL}/${path}`;
}

/**
 * Build a Nuvio stream object from a dflix file entry.
 */
function buildStream(file) {
    const container = String(file.container || '').trim().toLowerCase();
    const quality = normalizeQuality(file.quality);

    let streamPath = file.streamUrl;
    if (!streamPath && file.id) {
        streamPath = `/api/stream/${file.id}${container ? `.${container}` : ''}`;
    }

    const url = absoluteUrl(streamPath);
    if (!url) return null;

    const extension = container ? container.toUpperCase() : '';
    const titleParts = [];
    if (quality !== 'Auto') titleParts.push(quality);
    if (extension) titleParts.push(extension);
    if (file.codec) titleParts.push(String(file.codec).toUpperCase());
    if (titleParts.length === 0) titleParts.push('Stream');

    const stream = {
        name: PROVIDER_NAME,
        title: titleParts.join(' • '),
        url,
        quality,
        headers: STREAM_HEADERS
    };

    const subtitles = Array.isArray(file.subtitles) ? file.subtitles : [];
    if (subtitles.length > 0) {
        stream.subtitles = subtitles
            .filter(sub => sub && sub.url)
            .map(sub => ({
                url: absoluteUrl(sub.url),
                lang: sub.lang || 'unknown',
                label: sub.label || sub.lang || 'Subtitle'
            }));
    }

    return stream;
}

/**
 * Sort streams by quality (highest first) and remove duplicate URLs.
 */
function sortAndDedupe(streams) {
    const seen = {};
    const unique = [];
    for (let i = 0; i < streams.length; i++) {
        const stream = streams[i];
        if (!stream || !stream.url || seen[stream.url]) continue;
        seen[stream.url] = true;
        unique.push(stream);
    }

    unique.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
    return unique;
}

export async function extractStreams(tmdbId, mediaType, season, episode) {
    const normalizedType = mediaType === 'tv' ? 'tv' : 'movie';

    let info;
    try {
        info = await getTmdbInfo(tmdbId, normalizedType);
    } catch (error) {
        log('error', `TMDB lookup failed for ${tmdbId}: ${error && error.message ? error.message : error}`);
        return [];
    }

    if (!info.title) {
        log('warn', `No title found on TMDB for ${normalizedType} ${tmdbId}`);
        return [];
    }

    const titleId = await resolveDflixTitleId(tmdbId, info);
    if (!titleId) {
        return [];
    }

    let titleData;
    try {
        titleData = await fetchJson(PROVIDER_NAME, `${BASE_URL}/api/title/${titleId}`, SITE_HEADERS);
    } catch (error) {
        log('error', `Failed to load DFLIX title ${titleId}: ${error && error.message ? error.message : error}`);
        return [];
    }

    if (titleData && titleData.kind && titleData.kind !== normalizedType) {
        log('warn', `Kind mismatch for DFLIX title ${titleId}: expected ${normalizedType}, got ${titleData.kind}`);
        return [];
    }

    const files = Array.isArray(titleData.files) ? titleData.files : [];

    if (normalizedType === 'movie') {
        const streams = files
            .filter(file => file && file.id)
            .map(buildStream)
            .filter(Boolean);

        return sortAndDedupe(streams);
    }

    // TV: match the requested season/episode.
    const wantedSeason = Number(season);
    const wantedEpisode = Number(episode);

    if (!isFinite(wantedSeason) || !isFinite(wantedEpisode)) {
        log('warn', 'Missing season/episode for TV request');
        return [];
    }

    const episodeFiles = files.filter(file => {
        if (!file) return false;
        return Number(file.season) === wantedSeason && Number(file.episode) === wantedEpisode;
    });

    if (episodeFiles.length === 0) {
        log(`No files found for ${titleData.title || info.title} S${wantedSeason}E${wantedEpisode}`);
        return [];
    }

    const streams = episodeFiles
        .filter(file => file && file.id)
        .map(buildStream)
        .filter(Boolean);

    return sortAndDedupe(streams);
}
