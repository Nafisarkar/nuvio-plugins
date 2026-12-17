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
 *
 * All lookups are cached in memory for the lifetime of the app session, so
 * browsing episodes of a show does not repeat TMDB/search/title downloads.
 */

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

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

const REQUEST_TIMEOUT_MS = 10000;
const REQUEST_RETRIES = 2; // additional attempts after the first one
const RETRY_BASE_DELAY_MS = 350;

const CACHE_LIMITS = {
    tmdb: 200,
    resolve: 200,
    title: 8
};

const CACHE_TTL_MS = {
    tmdb: 6 * 60 * 60 * 1000,       // 6 hours
    resolve: 30 * 60 * 1000,        // 30 minutes
    resolveMiss: 2 * 60 * 1000,     // 2 minutes for "not on DFLIX" answers
    title: 5 * 60 * 1000            // 5 minutes
};

// ---------------------------------------------------------------------------
// Session caches
// ---------------------------------------------------------------------------

const tmdbCache = new Map();
const resolveCache = new Map();
const titleCache = new Map();
const pendingRequests = new Map();

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function errorMessage(error) {
    if (!error) return 'Unknown error';
    return error.message ? error.message : String(error);
}

function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
        let finished = false;
        const timer = setTimeout(() => {
            if (finished) return;
            finished = true;
            const error = new Error(`${label} timed out after ${ms}ms`);
            error.retryable = true;
            reject(error);
        }, ms);

        Promise.resolve(promise).then(
            value => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

function makeHttpError(url, status) {
    const error = new Error(`HTTP ${status} for ${url}`);
    error.status = status;
    error.retryable = status === 408 || status === 425 || status === 429 || status >= 500;
    return error;
}

/**
 * Fetch JSON with a timeout and retries for transient failures
 * (network errors, timeouts, 408/425/429 and 5xx responses).
 */
async function requestJson(url, headers, label) {
    const requestLabel = label || 'Request';
    let lastError = null;

    for (let attempt = 0; attempt <= REQUEST_RETRIES; attempt++) {
        try {
            const response = await withTimeout(
                fetch(url, { method: 'GET', headers }),
                REQUEST_TIMEOUT_MS,
                requestLabel
            );

            if (!response || !response.ok) {
                throw makeHttpError(url, response ? response.status : 0);
            }

            try {
                return await response.json();
            } catch (parseError) {
                const error = new Error(`Invalid JSON response from ${url}`);
                error.retryable = false;
                throw error;
            }
        } catch (error) {
            lastError = error;
            const retryable = !(error && error.retryable === false);
            if (attempt >= REQUEST_RETRIES || !retryable) {
                break;
            }
            log('warn', `${requestLabel} failed (attempt ${attempt + 1}/${REQUEST_RETRIES + 1}): ${errorMessage(error)}. Retrying...`);
            await sleep(RETRY_BASE_DELAY_MS * (attempt + 1));
        }
    }

    throw lastError || new Error(`${requestLabel} failed`);
}

function cacheGet(cache, key) {
    const entry = cache.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
        cache.delete(key);
        return undefined;
    }
    return entry.value;
}

function cacheSet(cache, key, value, ttlMs, maxEntries) {
    if (cache.has(key)) {
        cache.delete(key);
    }
    cache.set(key, { value, expires: Date.now() + ttlMs });
    while (cache.size > maxEntries) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        cache.delete(oldestKey);
    }
}

/**
 * Read from a cache or run the loader once, sharing the in-flight promise
 * between concurrent callers. `null` results are cached too (negative cache).
 */
function loadCached(options) {
    const cached = cacheGet(options.cache, options.key);
    if (cached !== undefined) {
        return Promise.resolve(cached);
    }

    if (pendingRequests.has(options.key)) {
        return pendingRequests.get(options.key);
    }

    const promise = Promise.resolve()
        .then(options.loader)
        .then(
            value => {
                pendingRequests.delete(options.key);
                const ttlMs = typeof options.ttl === 'function' ? options.ttl(value) : options.ttl;
                if (value !== undefined && ttlMs > 0) {
                    cacheSet(options.cache, options.key, value, ttlMs, options.max);
                }
                return value;
            },
            error => {
                pendingRequests.delete(options.key);
                throw error;
            }
        );

    pendingRequests.set(options.key, promise);
    return promise;
}

function uniqueStrings(values) {
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (!value || typeof value !== 'string') continue;
        const key = value.trim().toLowerCase();
        if (!key || seen[key]) continue;
        seen[key] = true;
        out.push(value.trim());
    }
    return out;
}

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

function toFiniteNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return isFinite(number) ? number : null;
}

// ---------------------------------------------------------------------------
// TMDB metadata
// ---------------------------------------------------------------------------

async function loadTmdbInfo(tmdbId, tmdbType) {
    log(`Resolving TMDB ${tmdbType} ${tmdbId}`);
    const url = `${TMDB_API_URL}/${tmdbType}/${encodeURIComponent(tmdbId)}?api_key=${TMDB_API_KEY}&language=en-US`;
    const data = await requestJson(url, { 'User-Agent': USER_AGENT, Accept: 'application/json' }, 'TMDB lookup');

    const title = data.title || data.name || '';
    const originalTitle = data.original_title || data.original_name || '';
    const date = data.release_date || data.first_air_date || '';
    const year = date ? Number(String(date).slice(0, 4)) || null : null;

    return { tmdbType, title, originalTitle, year };
}

function getTmdbInfo(tmdbId, tmdbType) {
    const key = `tmdb:${tmdbType}:${tmdbId}`;
    return loadCached({
        cache: tmdbCache,
        key,
        ttl: CACHE_TTL_MS.tmdb,
        max: CACHE_LIMITS.tmdb,
        loader: () => loadTmdbInfo(tmdbId, tmdbType)
    });
}

// ---------------------------------------------------------------------------
// TMDB ID -> DFLIX title ID
// ---------------------------------------------------------------------------

function isSameTitleEntry(item, tmdbType, wantedTitle, wantedOriginal, wantedYear) {
    if (!item || !item.id) return false;
    if (item.kind && item.kind !== tmdbType) return false;

    const name = normalizeTitle(item.title);
    const nameMatches = name === wantedTitle || (!!wantedOriginal && name === wantedOriginal);
    if (!nameMatches) return false;

    if (wantedYear && item.year) {
        return Math.abs(Number(item.year) - wantedYear) <= 1;
    }
    return true;
}

async function resolveDflixTitleIdUncached(tmdbId, info) {
    const queries = uniqueStrings([info.title, info.originalTitle]);
    if (queries.length === 0) {
        return null;
    }

    const wantedTitle = normalizeTitle(info.title);
    const wantedOriginal = normalizeTitle(info.originalTitle);
    const wantedYear = info.year;
    let confirmedMissing = false;

    for (let i = 0; i < queries.length; i++) {
        const query = queries[i];
        let data;

        try {
            log(`Searching DFLIX for "${query}" (${info.tmdbType})`);
            const url = `${BASE_URL}/api/request-search?q=${encodeURIComponent(query)}&kind=${encodeURIComponent(info.tmdbType)}`;
            data = await requestJson(url, SITE_HEADERS, 'DFLIX search');
        } catch (error) {
            log('warn', `Search failed for "${query}": ${errorMessage(error)}`);
            continue;
        }

        const tmdbList = Array.isArray(data.tmdb) ? data.tmdb : [];
        const tmdbHit = tmdbList.find(item => item && String(item.tmdbId) === String(tmdbId));

        if (tmdbHit && tmdbHit.inLibrary && tmdbHit.inLibrary.id) {
            log(`Matched TMDB ${tmdbId} -> DFLIX title ${tmdbHit.inLibrary.id} ("${tmdbHit.inLibrary.title}")`);
            return tmdbHit.inLibrary.id;
        }

        // Fallback: match a site library entry directly by title/year.
        // Useful when DFLIX's TMDB match is missing but the title is present.
        const libraryList = Array.isArray(data.library) ? data.library : [];
        const libraryHit = libraryList.find(item =>
            isSameTitleEntry(item, info.tmdbType, wantedTitle, wantedOriginal, wantedYear)
        );

        if (libraryHit) {
            log(`Matched "${info.title}" -> DFLIX title ${libraryHit.id} via library search`);
            return libraryHit.id;
        }

        if (tmdbHit) {
            // Known to DFLIX's TMDB list, but no library copy for this query.
            // Keep trying the remaining queries (e.g. the original title).
            confirmedMissing = true;
        }
    }

    if (confirmedMissing) {
        log(`"${info.title}" (TMDB ${tmdbId}) is not available on DFLIX`);
        return null;
    }

    // Last resort: the site's plain search endpoint.
    try {
        log(`Falling back to site search for "${info.title}"`);
        const searchUrl = `${BASE_URL}/api/search?q=${encodeURIComponent(info.title)}&limit=20`;
        const searchData = await requestJson(searchUrl, SITE_HEADERS, 'DFLIX site search');
        const results = Array.isArray(searchData.results) ? searchData.results : [];
        const match = results.find(item =>
            isSameTitleEntry(item, info.tmdbType, wantedTitle, wantedOriginal, wantedYear)
        );

        if (match) {
            log(`Matched "${info.title}" -> DFLIX title ${match.id} via site search`);
            return match.id;
        }
    } catch (error) {
        log('warn', `Site search failed: ${errorMessage(error)}`);
    }

    return null;
}

function getDflixTitleId(tmdbId, info) {
    const key = `resolve:${info.tmdbType}:${tmdbId}`;
    return loadCached({
        cache: resolveCache,
        key,
        ttl: value => (value ? CACHE_TTL_MS.resolve : CACHE_TTL_MS.resolveMiss),
        max: CACHE_LIMITS.resolve,
        loader: () => resolveDflixTitleIdUncached(tmdbId, info)
    });
}

// ---------------------------------------------------------------------------
// DFLIX title payload
// ---------------------------------------------------------------------------

function compactFile(file) {
    const subtitles = Array.isArray(file.subtitles)
        ? file.subtitles
            .filter(sub => sub && sub.url)
            .map(sub => ({
                url: sub.url,
                lang: sub.lang || null,
                label: sub.label || null
            }))
        : [];

    return {
        id: file.id,
        season: file.season,
        episode: file.episode,
        container: file.container,
        quality: file.quality,
        codec: file.codec,
        streamUrl: file.streamUrl,
        subtitles
    };
}

async function loadDflixTitle(titleId) {
    log(`Loading DFLIX title ${titleId}`);
    const data = await requestJson(`${BASE_URL}/api/title/${titleId}`, SITE_HEADERS, 'DFLIX title');
    const rawFiles = data && Array.isArray(data.files) ? data.files : [];

    return {
        id: data && data.id != null ? data.id : titleId,
        kind: data && data.kind ? data.kind : null,
        title: data && data.title ? data.title : '',
        files: rawFiles.filter(file => file && file.id != null).map(compactFile)
    };
}

function getDflixTitle(titleId) {
    const key = `title:${titleId}`;
    return loadCached({
        cache: titleCache,
        key,
        ttl: CACHE_TTL_MS.title,
        max: CACHE_LIMITS.title,
        loader: () => loadDflixTitle(titleId)
    });
}

// ---------------------------------------------------------------------------
// Stream building
// ---------------------------------------------------------------------------

/**
 * Turn a DFLIX "2160p" / "4K" / "SD" quality label into a consistent one.
 */
function normalizeQuality(quality) {
    const raw = String(quality == null ? '' : quality).trim();
    if (!raw) return 'Auto';

    const lower = raw.toLowerCase();
    if (/(^|\D)2160p?(\D|$)/.test(lower) || lower.indexOf('4k') !== -1 || lower.indexOf('uhd') !== -1) return '2160p';
    if (lower.indexOf('1080') !== -1 || lower === 'fhd') return '1080p';
    if (lower.indexOf('720') !== -1) return '720p';
    if (lower.indexOf('480') !== -1) return '480p';
    if (lower === 'hd') return '720p';
    if (lower === 'sd') return '480p';
    return raw;
}

function qualityRank(quality) {
    const q = String(quality == null ? '' : quality).toLowerCase();
    const match = q.match(/(\d{3,4})/);
    if (match) return Number(match[1]);
    if (q.indexOf('4k') !== -1 || q.indexOf('uhd') !== -1) return 2160;
    if (q === 'hd') return 720;
    if (q === 'sd') return 480;
    return 0;
}

function absoluteUrl(path) {
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    if (path.charAt(0) === '/') return `${BASE_URL}${path}`;
    return `${BASE_URL}/${path}`;
}

/**
 * Build a Nuvio stream object from a DFLIX file entry.
 */
function buildStream(file) {
    const container = String(file.container || '').trim().toLowerCase();
    const quality = normalizeQuality(file.quality);

    let streamPath = file.streamUrl;
    if (!streamPath && file.id != null) {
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

    const seenSubtitles = Object.create(null);
    const subtitles = [];
    const rawSubtitles = Array.isArray(file.subtitles) ? file.subtitles : [];
    for (let i = 0; i < rawSubtitles.length; i++) {
        const sub = rawSubtitles[i];
        const subUrl = absoluteUrl(sub.url);
        if (!subUrl || seenSubtitles[subUrl]) continue;
        seenSubtitles[subUrl] = true;
        subtitles.push({
            url: subUrl,
            lang: sub.lang || 'unknown',
            label: sub.label || sub.lang || 'Subtitle'
        });
    }

    if (subtitles.length > 0) {
        stream.subtitles = subtitles;
    }

    return stream;
}

/**
 * Sort streams by quality (highest first), prefer streams with subtitles on
 * ties, and remove duplicate URLs.
 */
function sortAndDedupe(streams) {
    const seen = Object.create(null);
    const unique = [];
    for (let i = 0; i < streams.length; i++) {
        const stream = streams[i];
        if (!stream || !stream.url || seen[stream.url]) continue;
        seen[stream.url] = true;
        unique.push(stream);
    }

    unique.sort((a, b) => {
        const qualityDiff = qualityRank(b.quality) - qualityRank(a.quality);
        if (qualityDiff !== 0) return qualityDiff;
        const subsA = a.subtitles ? a.subtitles.length : 0;
        const subsB = b.subtitles ? b.subtitles.length : 0;
        return subsB - subsA;
    });

    return unique;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function extractStreams(tmdbId, mediaType, season, episode) {
    const cleanTmdbId = tmdbId === null || tmdbId === undefined ? '' : String(tmdbId).trim();
    if (!cleanTmdbId) {
        log('warn', 'Missing TMDB ID');
        return [];
    }

    const normalizedType = String(mediaType || '').toLowerCase() === 'tv' ? 'tv' : 'movie';

    let info;
    try {
        info = await getTmdbInfo(cleanTmdbId, normalizedType);
    } catch (error) {
        log('error', `TMDB lookup failed for ${cleanTmdbId}: ${errorMessage(error)}`);
        return [];
    }

    if (!info || !info.title) {
        log('warn', `No title found on TMDB for ${normalizedType} ${cleanTmdbId}`);
        return [];
    }

    let titleId;
    try {
        titleId = await getDflixTitleId(cleanTmdbId, info);
    } catch (error) {
        log('error', `DFLIX lookup failed for "${info.title}": ${errorMessage(error)}`);
        return [];
    }

    if (!titleId) {
        return [];
    }

    let titleData;
    try {
        titleData = await getDflixTitle(titleId);
    } catch (error) {
        log('error', `Failed to load DFLIX title ${titleId}: ${errorMessage(error)}`);
        return [];
    }

    if (titleData.kind && titleData.kind !== normalizedType) {
        log('warn', `Kind mismatch for DFLIX title ${titleId}: expected ${normalizedType}, got ${titleData.kind}`);
        return [];
    }

    const files = titleData.files;

    if (normalizedType === 'movie') {
        const streams = files.map(buildStream).filter(Boolean);
        return sortAndDedupe(streams);
    }

    // TV: match the requested season/episode.
    const wantedSeason = toFiniteNumber(season);
    const wantedEpisode = toFiniteNumber(episode);

    if (wantedSeason === null || wantedEpisode === null) {
        log('warn', 'Missing season/episode for TV request');
        return [];
    }

    const episodeFiles = files.filter(file =>
        Number(file.season) === wantedSeason && Number(file.episode) === wantedEpisode
    );

    if (episodeFiles.length === 0) {
        log(`No files found for ${titleData.title || info.title} S${wantedSeason}E${wantedEpisode}`);
        return [];
    }

    const streams = episodeFiles.map(buildStream).filter(Boolean);
    return sortAndDedupe(streams);
}
