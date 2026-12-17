/**
 * Circle Network Extractor
 *
 * Flow:
 *   1. Resolve the TMDB ID to a title/year via the TMDB API.
 *   2. Search Circle's JSON API:
 *        GET http://new.circleftp.net:5000/api/posts?searchTerm=<title>&order=desc
 *      and keep results whose name/year/type match the requested title.
 *   3. Load the matching post(s):
 *        GET http://new.circleftp.net:5000/api/posts/<id>
 *      Movies (`singleVideo`) expose a direct file URL in `content`; TV shows
 *      (`series`) expose an array of seasons, each with episode links/titles.
 *   4. Return the direct stream URLs for the requested movie or episode.
 *
 * All lookups are cached in memory for the lifetime of the app session, so
 * browsing episodes of a show does not repeat TMDB/search/title downloads.
 */

import log from './log.js';

export const PROVIDER_NAME = 'Circle Network';

const SITE_URL = 'http://new.circleftp.net';
const API_URL = `${SITE_URL}:5000/api`;
const TMDB_API_URL = 'https://api.themoviedb.org/3';
// Public TMDB v3 API key (used only to resolve TMDB IDs to titles).
const TMDB_API_KEY = '4e44d9029b1270a757cddc766a1bcb63';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const API_HEADERS = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: `${SITE_URL}/`,
    Origin: SITE_URL
};

const STREAM_HEADERS = {
    'User-Agent': USER_AGENT
};

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

const REQUEST_TIMEOUT_MS = 10000;
const REQUEST_RETRIES = 2; // additional attempts after the first one
const RETRY_BASE_DELAY_MS = 350;
const STREAM_PROBE_TIMEOUT_MS = 5000;

const MAX_MOVIE_POSTS = 8;
const MAX_TV_POSTS = 4;

const CACHE_LIMITS = {
    tmdb: 200,
    search: 100,
    resolve: 200,
    post: 100,
    probe: 300
};

const CACHE_TTL_MS = {
    tmdb: 6 * 60 * 60 * 1000,       // 6 hours
    search: 30 * 60 * 1000,         // 30 minutes
    searchMiss: 2 * 60 * 1000,      // 2 minutes for empty search results
    resolve: 30 * 60 * 1000,        // 30 minutes
    resolveMiss: 2 * 60 * 1000,     // 2 minutes for "not on Circle" answers
    post: 5 * 60 * 1000,            // 5 minutes
    probe: 5 * 60 * 1000            // 5 minutes for stream health checks
};

// ---------------------------------------------------------------------------
// Session caches
// ---------------------------------------------------------------------------

const tmdbCache = new Map();
const searchCache = new Map();
const resolveCache = new Map();
const postCache = new Map();
const probeCache = new Map();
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
 * between concurrent callers. Empty/`null` results are cached too (negative
 * cache) using the `ttl` callback.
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
 * Decode the few HTML entities the Circle API leaves in names.
 */
function decodeEntities(value) {
    return String(value == null ? '' : value)
        .replace(/&amp;/gi, '&')
        .replace(/&#0*38;|&\s*038;/gi, '&')
        .replace(/&#0*39;|&#x27;/gi, "'")
        .replace(/&quot;|&#0*34;/gi, '"')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>');
}

/**
 * Normalize a title for loose comparisons.
 */
function normalizeTitle(value) {
    const raw = decodeEntities(value).trim().toLowerCase();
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

function parseYear(value) {
    const match = String(value == null ? '' : value).match(/(19|20)\d{2}/);
    return match ? Number(match[0]) : null;
}

function derivePostName(post) {
    if (post && post.name) return String(post.name);
    const title = post && post.title ? String(post.title) : '';
    const cut = title.indexOf(' (');
    return cut > 0 ? title.slice(0, cut) : title;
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
// Circle API search
// ---------------------------------------------------------------------------

async function loadSearch(query) {
    log(`Searching Circle for "${query}"`);
    const url = `${API_URL}/posts?searchTerm=${encodeURIComponent(query)}&order=desc`;
    const data = await requestJson(url, API_HEADERS, 'Circle search');
    return Array.isArray(data && data.posts) ? data.posts : [];
}

function getSearchResults(query) {
    const normalizedQuery = String(query || '').trim().toLowerCase();
    const key = `search:${normalizedQuery}`;
    return loadCached({
        cache: searchCache,
        key,
        ttl: value => (Array.isArray(value) && value.length > 0 ? CACHE_TTL_MS.search : CACHE_TTL_MS.searchMiss),
        max: CACHE_LIMITS.search,
        loader: () => loadSearch(String(query || '').trim())
    });
}

// ---------------------------------------------------------------------------
// Circle post matching
// ---------------------------------------------------------------------------

function postMediaType(post) {
    if (!post || !post.id) return null;
    if (post.type === 'singleVideo') return 'movie';
    if (post.type === 'series') return 'tv';
    // Software, games, other single files, etc.
    return null;
}

const NAME_SUFFIX_ALLOWLIST = Object.create(null);
['us', 'uk', 'in', 'india', 'au', 'canada', 'japan', 'korea', 'south korea'].forEach(term => {
    NAME_SUFFIX_ALLOWLIST[term] = true;
});

/**
 * Score how well a Circle post matches the requested title.
 * Returns 0 when the post is not a usable match.
 */
function scorePost(post, wantedType, wantedTitles, wantedYear) {
    const mediaType = postMediaType(post);
    if (!mediaType || mediaType !== wantedType) return 0;

    const candidateName = normalizeTitle(derivePostName(post));
    if (!candidateName) return 0;

    let nameScore = 0;
    for (let i = 0; i < wantedTitles.length; i++) {
        const wanted = wantedTitles[i];
        if (!wanted) continue;

        if (candidateName === wanted) {
            nameScore = Math.max(nameScore, 100);
            continue;
        }

        // Site names sometimes carry a region suffix, e.g. "The Office (US)".
        if (candidateName.indexOf(`${wanted} `) === 0) {
            const rest = candidateName.slice(wanted.length + 1).trim();
            if (NAME_SUFFIX_ALLOWLIST[rest]) {
                nameScore = Math.max(nameScore, 85);
            }
        }
    }

    if (!nameScore) return 0;

    const candidateYear = parseYear(post.year) || parseYear(post.title);
    if (wantedYear && candidateYear) {
        const diff = Math.abs(candidateYear - wantedYear);
        if (diff > 1) return 0;
        nameScore += diff === 0 ? 20 : 5;
    }

    // Prefer entries that actually advertise audio/quality info on ties.
    if (post.quality) nameScore += 1;

    return nameScore;
}

function findMatchingPosts(posts, wantedType, wantedTitles, wantedYear) {
    const matches = [];
    for (let i = 0; i < (posts || []).length; i++) {
        const post = posts[i];
        const score = scorePost(post, wantedType, wantedTitles, wantedYear);
        if (score > 0) {
            matches.push({ post, score });
        }
    }
    return matches;
}

/**
 * Resolve TMDB info to Circle post IDs (all exact-matching variants, best first).
 */
function resolveCirclePosts(tmdbId, info) {
    const key = `resolve:${info.tmdbType}:${tmdbId}`;
    return loadCached({
        cache: resolveCache,
        key,
        ttl: value => (Array.isArray(value) && value.length > 0 ? CACHE_TTL_MS.resolve : CACHE_TTL_MS.resolveMiss),
        max: CACHE_LIMITS.resolve,
        loader: () => resolveCirclePostsUncached(tmdbId, info)
    });
}

async function resolveCirclePostsUncached(tmdbId, info) {
    const wantedType = info.tmdbType === 'tv' ? 'tv' : 'movie';
    const wantedTitles = uniqueStrings([
        normalizeTitle(info.title),
        normalizeTitle(info.originalTitle)
    ]);
    const queries = uniqueStrings([info.title, info.originalTitle]);

    if (wantedTitles.length === 0 || queries.length === 0) {
        return [];
    }

    const found = new Map();

    for (let i = 0; i < queries.length; i++) {
        const query = queries[i];
        let posts;
        try {
            posts = await getSearchResults(query);
        } catch (error) {
            log('warn', `Search failed for "${query}": ${errorMessage(error)}`);
            continue;
        }

        const matches = findMatchingPosts(posts, wantedType, wantedTitles, info.year);
        for (let j = 0; j < matches.length; j++) {
            const match = matches[j];
            const existing = found.get(match.post.id);
            if (!existing || match.score > existing.score) {
                found.set(match.post.id, match);
            }
        }

        // The primary title already found candidates; no need to search the
        // original title (which is identical for most English titles anyway).
        if (found.size > 0) break;
    }

    const ranked = Array.from(found.values()).sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const qualityDiff = qualityRankFromText(b.post.quality) - qualityRankFromText(a.post.quality);
        if (qualityDiff !== 0) return qualityDiff;
        return Number(b.post.id) - Number(a.post.id);
    });

    const limit = wantedType === 'tv' ? MAX_TV_POSTS : MAX_MOVIE_POSTS;
    const ids = ranked.slice(0, limit).map(match => match.post.id);

    if (ids.length > 0) {
        log(`Matched "${info.title}"${info.year ? ` (${info.year})` : ''} -> ${ids.length} Circle ${wantedType} post(s)`);
    } else {
        log(`"${info.title}"${info.year ? ` (${info.year})` : ''} is not available on Circle`);
    }

    return ids;
}

// ---------------------------------------------------------------------------
// Circle post payload
// ---------------------------------------------------------------------------

async function loadCirclePost(postId) {
    log(`Loading Circle post ${postId}`);
    const data = await requestJson(`${API_URL}/posts/${encodeURIComponent(postId)}`, API_HEADERS, 'Circle title');

    return {
        id: data && data.id != null ? data.id : postId,
        title: data && data.title ? String(data.title) : '',
        name: data && data.name ? String(data.name) : '',
        type: data && data.type ? String(data.type) : null,
        year: data && data.year != null ? String(data.year) : '',
        quality: data && data.quality ? String(data.quality) : '',
        content: data ? data.content : null
    };
}

function getCirclePost(postId) {
    const key = `post:${postId}`;
    return loadCached({
        cache: postCache,
        key,
        ttl: CACHE_TTL_MS.post,
        max: CACHE_LIMITS.post,
        loader: () => loadCirclePost(postId)
    });
}

// ---------------------------------------------------------------------------
// Episode / link parsing
// ---------------------------------------------------------------------------

function parseSeasonNumber(value) {
    const text = String(value == null ? '' : value);
    const match = text.match(/season[\s._:-]*(\d+)/i) || text.match(/^s(\d+)$/i);
    return match ? Number(match[1]) : null;
}

function parseEpisodeCode(value) {
    const text = String(value == null ? '' : value);
    let match = text.match(/s(?:eason)?[\s.:_-]*(\d+)[\s.:_-]*e(?:p(?:isode)?)?[\s.:_-]*(\d+)/i);
    if (match) {
        return { season: Number(match[1]), episode: Number(match[2]) };
    }
    match = text.match(/(?:^|[^\d])(\d{1,2})x(\d{1,2})(?:[^\d]|$)/i);
    if (match) {
        return { season: Number(match[1]), episode: Number(match[2]) };
    }
    return null;
}

function isHttpUrl(value) {
    return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

/**
 * Flatten all playable links in a Circle post's `content`.
 */
function extractLinks(post) {
    const content = post ? post.content : null;
    const links = [];

    if (typeof content === 'string') {
        const url = content.trim();
        if (isHttpUrl(url)) {
            links.push({ url, title: post.title || '', seasonHint: null });
        }
        return links;
    }

    if (!Array.isArray(content)) {
        return links;
    }

    for (let i = 0; i < content.length; i++) {
        const section = content[i];
        if (!section) continue;

        if (Array.isArray(section.episodes)) {
            const seasonHint = parseSeasonNumber(section.seasonName) || parseSeasonNumber(section.name);
            for (let j = 0; j < section.episodes.length; j++) {
                const episode = section.episodes[j];
                if (!episode || !isHttpUrl(episode.link)) continue;
                links.push({
                    url: episode.link.trim(),
                    title: episode.title ? String(episode.title) : '',
                    seasonHint
                });
            }
        } else if (isHttpUrl(section.link)) {
            links.push({
                url: section.link.trim(),
                title: section.title ? String(section.title) : '',
                seasonHint: parseSeasonNumber(section.seasonName) || parseSeasonNumber(section.name)
            });
        } else if (isHttpUrl(section)) {
            links.push({ url: section.trim(), title: '', seasonHint: null });
        }
    }

    return links;
}

/**
 * Pick the links for a specific season/episode. Each section carries a season
 * hint, and each episode title/filename carries an SxxExx code; prefer the
 * per-episode code, fall back to the section hint, then to section order.
 */
function selectEpisodeLinks(post, wantedSeason, wantedEpisode) {
    const content = post ? post.content : null;
    const selected = [];

    if (Array.isArray(content)) {
        for (let i = 0; i < content.length; i++) {
            const section = content[i];
            if (!section || !Array.isArray(section.episodes)) continue;

            const sectionSeason = parseSeasonNumber(section.seasonName) || parseSeasonNumber(section.name);

            for (let j = 0; j < section.episodes.length; j++) {
                const episode = section.episodes[j];
                if (!episode || !isHttpUrl(episode.link)) continue;

                const code = parseEpisodeCode(episode.title) || parseEpisodeCode(episode.link);
                let seasonNumber;
                let episodeNumber;
                if (code) {
                    seasonNumber = code.season;
                    episodeNumber = code.episode;
                } else {
                    // No SxxExx marker: rely on the season label/order and the
                    // episode's position within the section.
                    seasonNumber = sectionSeason != null ? sectionSeason : i + 1;
                    episodeNumber = j + 1;
                }

                if (seasonNumber === wantedSeason && episodeNumber === wantedEpisode) {
                    selected.push({
                        url: episode.link.trim(),
                        title: episode.title ? String(episode.title) : ''
                    });
                }
            }
        }
    }

    // Fallback for flat content arrays that lack season/episode metadata.
    if (selected.length === 0) {
        const flat = extractLinks(post);
        for (let i = 0; i < flat.length; i++) {
            const code = parseEpisodeCode(flat[i].title) || parseEpisodeCode(flat[i].url);
            if (code && code.season === wantedSeason && code.episode === wantedEpisode) {
                selected.push({ url: flat[i].url, title: flat[i].title });
            }
        }
    }

    return selected;
}

// ---------------------------------------------------------------------------
// Stream building
// ---------------------------------------------------------------------------

function qualityRankFromText(text) {
    const value = String(text == null ? '' : text).toLowerCase();
    if (/(^|\D)2160p?(\D|$)/.test(value)
        || /(^|[^a-z0-9])4k([^a-z0-9]|$)/.test(value)
        || /(^|[^a-z0-9])uhd([^a-z0-9]|$)/.test(value)) return 2160;
    if (value.indexOf('1080') !== -1) return 1080;
    if (value.indexOf('720') !== -1) return 720;
    if (value.indexOf('480') !== -1) return 480;
    if (value.indexOf('360') !== -1) return 360;
    return 0;
}

function qualityRank(quality) {
    const rank = qualityRankFromText(quality);
    if (rank) return rank;
    const text = String(quality == null ? '' : quality);
    const match = text.match(/(\d{3,4})/);
    return match ? Number(match[1]) : 0;
}

/**
 * Turn quality hints (filename, post quality label) into a consistent label.
 */
function normalizeQuality(text, fallbackText) {
    let rank = qualityRankFromText(text);
    if (!rank) rank = qualityRankFromText(fallbackText);
    if (rank === 2160) return '2160p';
    if (rank === 1080) return '1080p';
    if (rank === 720) return '720p';
    if (rank === 480) return '480p';
    if (rank === 360) return '360p';
    return 'Auto';
}

function detectSource(text) {
    const value = String(text == null ? '' : text).toLowerCase();
    if (/web[\s._-]*dl/.test(value)) return 'WEB-DL';
    if (/web[\s._-]*rip/.test(value)) return 'WEBRip';
    if (/blu[\s._-]*ray|bdrip/.test(value)) return 'BluRay';
    if (/remux/.test(value)) return 'REMUX';
    if (/hdrip/.test(value)) return 'HDRip';
    if (/dvdrip/.test(value)) return 'DVDRip';
    if (/hdtv/.test(value)) return 'HDTV';
    if (/hdts/.test(value)) return 'HDTS';
    if (/hdtc/.test(value)) return 'HDTC';
    if (/(^|[^a-z])cam([^a-z]|$)/.test(value)) return 'CAM';
    return '';
}

function detectCodec(text) {
    const value = String(text == null ? '' : text).toLowerCase();
    if (/x[\s._-]*265|h[\s._-]*265|hevc/.test(value)) return 'X265';
    if (/x[\s._-]*264|h[\s._-]*264/.test(value)) return 'X264';
    if (/av1/.test(value)) return 'AV1';
    return '';
}

function getFileExtension(url) {
    let path = String(url == null ? '' : url);
    path = path.split('#')[0].split('?')[0];
    try {
        path = decodeURIComponent(path);
    } catch (error) {
        // Keep the raw path if it contains malformed escapes.
    }
    const match = path.match(/\.([a-z0-9]{2,5})$/i);
    return match ? match[1].toLowerCase() : '';
}

/**
 * Build a Nuvio stream object from a Circle link.
 */
function buildStream(link, post) {
    const url = isHttpUrl(link && link.url) ? link.url.trim() : '';
    if (!url) return null;

    const filename = (() => {
        try {
            const clean = url.split('#')[0].split('?')[0];
            return decodeURIComponent(clean);
        } catch (error) {
            return url;
        }
    })();

    const quality = normalizeQuality(filename, `${post && post.quality ? post.quality : ''} ${link.title || ''}`);
    const container = getFileExtension(url);
    const source = detectSource(`${filename} ${post && post.quality ? post.quality : ''}`);
    const codec = detectCodec(filename);

    const titleParts = [quality];
    if (container) titleParts.push(container.toUpperCase());
    if (source) titleParts.push(source);
    if (codec) titleParts.push(codec);

    return {
        name: PROVIDER_NAME,
        title: titleParts.join(' • '),
        url,
        quality,
        headers: STREAM_HEADERS
    };
}

/**
 * Remove duplicate URLs, then sort by quality (highest first).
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
        return String(a.title).localeCompare(String(b.title));
    });

    return unique;
}

// ---------------------------------------------------------------------------
// Stream health check
// ---------------------------------------------------------------------------

/**
 * Circle's FTP mirrors occasionally go offline (e.g. an entire host returning
 * 404 for every file). Probe each stream with a 1-byte range request and drop
 * URLs that definitively answer 404/410. Network errors and timeouts are
 * treated as "alive" so a transient blip never hides a working stream.
 */
async function probeStreamUrl(url) {
    try {
        const response = await withTimeout(
            fetch(url, {
                method: 'GET',
                headers: { ...STREAM_HEADERS, Range: 'bytes=0-0' }
            }),
            STREAM_PROBE_TIMEOUT_MS,
            'Stream check'
        );

        if (!response) return true;

        // Release the response body without reading it (it may be large if the
        // server ignores the Range header).
        try {
            if (response.body && typeof response.body.cancel === 'function') {
                await response.body.cancel();
            }
        } catch (cancelError) {
            // Ignore body-cancel failures.
        }

        return response.status !== 404 && response.status !== 410;
    } catch (error) {
        return true;
    }
}

function checkStreamUrl(url) {
    const key = `probe:${url}`;
    return loadCached({
        cache: probeCache,
        key,
        ttl: CACHE_TTL_MS.probe,
        max: CACHE_LIMITS.probe,
        loader: () => probeStreamUrl(url)
    });
}

async function filterDeadStreams(streams) {
    if (streams.length === 0) return streams;

    const checks = await Promise.all(streams.map(stream => checkStreamUrl(stream.url)));
    const live = [];
    let deadCount = 0;

    for (let i = 0; i < streams.length; i++) {
        if (checks[i]) {
            live.push(streams[i]);
        } else {
            deadCount++;
        }
    }

    if (deadCount > 0) {
        log('warn', `Filtered out ${deadCount} dead stream(s) (HTTP 404/410)`);
    }

    return live;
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

    let wantedSeason = null;
    let wantedEpisode = null;
    if (normalizedType === 'tv') {
        wantedSeason = toFiniteNumber(season);
        wantedEpisode = toFiniteNumber(episode);
        if (wantedSeason === null || wantedEpisode === null) {
            log('warn', 'Missing season/episode for TV request');
            return [];
        }
    }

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

    let postIds;
    try {
        postIds = await resolveCirclePosts(cleanTmdbId, info);
    } catch (error) {
        log('error', `Circle lookup failed for "${info.title}": ${errorMessage(error)}`);
        return [];
    }

    if (!Array.isArray(postIds) || postIds.length === 0) {
        return [];
    }

    const streams = [];

    for (let i = 0; i < postIds.length; i++) {
        let post;
        try {
            post = await getCirclePost(postIds[i]);
        } catch (error) {
            log('warn', `Failed to load Circle post ${postIds[i]}: ${errorMessage(error)}`);
            continue;
        }

        if (normalizedType === 'movie') {
            const links = extractLinks(post);
            for (let j = 0; j < links.length; j++) {
                const stream = buildStream(links[j], post);
                if (stream) streams.push(stream);
            }
        } else {
            const links = selectEpisodeLinks(post, wantedSeason, wantedEpisode);
            for (let j = 0; j < links.length; j++) {
                const stream = buildStream(links[j], post);
                if (stream) streams.push(stream);
            }
        }
    }

    if (streams.length === 0) {
        if (normalizedType === 'tv') {
            log(`No streams found for ${info.title} S${wantedSeason}E${wantedEpisode}`);
        } else {
            log(`No streams found for ${info.title}`);
        }
        return [];
    }

    const sorted = sortAndDedupe(streams);
    const live = await filterDeadStreams(sorted);

    if (live.length === 0) {
        log(`All ${sorted.length} stream(s) for ${info.title} are dead on the source host`);
        return [];
    }

    return live;
}
