/**
 * dflix - Built from src/dflix/
 * Generated: 2026-12-17T20:12:39.651Z
 */
var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// src/dflix/log.js
function log() {
  let logMethod = "log";
  const args = Array.from(arguments);
  if (["error", "warn", "info", "debug"].includes(args[0])) {
    logMethod = args[0];
    args.shift();
  }
  console[logMethod](`[${PROVIDER_NAME}]`, ...args);
}

// src/dflix/extractor.js
var PROVIDER_NAME = "DFLIX";
var BASE_URL = "https://dflix.live";
var TMDB_API_URL = "https://api.themoviedb.org/3";
var TMDB_API_KEY = "4e44d9029b1270a757cddc766a1bcb63";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
var SITE_HEADERS = {
  "User-Agent": USER_AGENT,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${BASE_URL}/`,
  Origin: BASE_URL
};
var STREAM_HEADERS = {
  "User-Agent": USER_AGENT,
  Referer: `${BASE_URL}/`
};
var REQUEST_TIMEOUT_MS = 1e4;
var REQUEST_RETRIES = 2;
var RETRY_BASE_DELAY_MS = 350;
var CACHE_LIMITS = {
  tmdb: 200,
  resolve: 200,
  title: 8
};
var CACHE_TTL_MS = {
  tmdb: 6 * 60 * 60 * 1e3,
  // 6 hours
  resolve: 30 * 60 * 1e3,
  // 30 minutes
  resolveMiss: 2 * 60 * 1e3,
  // 2 minutes for "not on DFLIX" answers
  title: 5 * 60 * 1e3
  // 5 minutes
};
var tmdbCache = /* @__PURE__ */ new Map();
var resolveCache = /* @__PURE__ */ new Map();
var titleCache = /* @__PURE__ */ new Map();
var pendingRequests = /* @__PURE__ */ new Map();
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function errorMessage(error) {
  if (!error)
    return "Unknown error";
  return error.message ? error.message : String(error);
}
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => {
      if (finished)
        return;
      finished = true;
      const error = new Error(`${label} timed out after ${ms}ms`);
      error.retryable = true;
      reject(error);
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (finished)
          return;
        finished = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (finished)
          return;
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
function requestJson(url, headers, label) {
  return __async(this, null, function* () {
    const requestLabel = label || "Request";
    let lastError = null;
    for (let attempt = 0; attempt <= REQUEST_RETRIES; attempt++) {
      try {
        const response = yield withTimeout(
          fetch(url, { method: "GET", headers }),
          REQUEST_TIMEOUT_MS,
          requestLabel
        );
        if (!response || !response.ok) {
          throw makeHttpError(url, response ? response.status : 0);
        }
        try {
          return yield response.json();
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
        log("warn", `${requestLabel} failed (attempt ${attempt + 1}/${REQUEST_RETRIES + 1}): ${errorMessage(error)}. Retrying...`);
        yield sleep(RETRY_BASE_DELAY_MS * (attempt + 1));
      }
    }
    throw lastError || new Error(`${requestLabel} failed`);
  });
}
function cacheGet(cache, key) {
  const entry = cache.get(key);
  if (!entry)
    return void 0;
  if (entry.expires <= Date.now()) {
    cache.delete(key);
    return void 0;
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
    if (oldestKey === void 0)
      break;
    cache.delete(oldestKey);
  }
}
function loadCached(options) {
  const cached = cacheGet(options.cache, options.key);
  if (cached !== void 0) {
    return Promise.resolve(cached);
  }
  if (pendingRequests.has(options.key)) {
    return pendingRequests.get(options.key);
  }
  const promise = Promise.resolve().then(options.loader).then(
    (value) => {
      pendingRequests.delete(options.key);
      const ttlMs = typeof options.ttl === "function" ? options.ttl(value) : options.ttl;
      if (value !== void 0 && ttlMs > 0) {
        cacheSet(options.cache, options.key, value, ttlMs, options.max);
      }
      return value;
    },
    (error) => {
      pendingRequests.delete(options.key);
      throw error;
    }
  );
  pendingRequests.set(options.key, promise);
  return promise;
}
function uniqueStrings(values) {
  const seen = /* @__PURE__ */ Object.create(null);
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (!value || typeof value !== "string")
      continue;
    const key = value.trim().toLowerCase();
    if (!key || seen[key])
      continue;
    seen[key] = true;
    out.push(value.trim());
  }
  return out;
}
function normalizeTitle(value) {
  const raw = String(value == null ? "" : value).trim().toLowerCase();
  const cleaned = raw.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  return cleaned || raw;
}
function toFiniteNumber(value) {
  if (value === null || value === void 0 || value === "")
    return null;
  const number = Number(value);
  return isFinite(number) ? number : null;
}
function loadTmdbInfo(tmdbId, tmdbType) {
  return __async(this, null, function* () {
    log(`Resolving TMDB ${tmdbType} ${tmdbId}`);
    const url = `${TMDB_API_URL}/${tmdbType}/${encodeURIComponent(tmdbId)}?api_key=${TMDB_API_KEY}&language=en-US`;
    const data = yield requestJson(url, { "User-Agent": USER_AGENT, Accept: "application/json" }, "TMDB lookup");
    const title = data.title || data.name || "";
    const originalTitle = data.original_title || data.original_name || "";
    const date = data.release_date || data.first_air_date || "";
    const year = date ? Number(String(date).slice(0, 4)) || null : null;
    return { tmdbType, title, originalTitle, year };
  });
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
function isSameTitleEntry(item, tmdbType, wantedTitle, wantedOriginal, wantedYear) {
  if (!item || !item.id)
    return false;
  if (item.kind && item.kind !== tmdbType)
    return false;
  const name = normalizeTitle(item.title);
  const nameMatches = name === wantedTitle || !!wantedOriginal && name === wantedOriginal;
  if (!nameMatches)
    return false;
  if (wantedYear && item.year) {
    return Math.abs(Number(item.year) - wantedYear) <= 1;
  }
  return true;
}
function resolveDflixTitleIdUncached(tmdbId, info) {
  return __async(this, null, function* () {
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
        data = yield requestJson(url, SITE_HEADERS, "DFLIX search");
      } catch (error) {
        log("warn", `Search failed for "${query}": ${errorMessage(error)}`);
        continue;
      }
      const tmdbList = Array.isArray(data.tmdb) ? data.tmdb : [];
      const tmdbHit = tmdbList.find((item) => item && String(item.tmdbId) === String(tmdbId));
      if (tmdbHit && tmdbHit.inLibrary && tmdbHit.inLibrary.id) {
        log(`Matched TMDB ${tmdbId} -> DFLIX title ${tmdbHit.inLibrary.id} ("${tmdbHit.inLibrary.title}")`);
        return tmdbHit.inLibrary.id;
      }
      const libraryList = Array.isArray(data.library) ? data.library : [];
      const libraryHit = libraryList.find(
        (item) => isSameTitleEntry(item, info.tmdbType, wantedTitle, wantedOriginal, wantedYear)
      );
      if (libraryHit) {
        log(`Matched "${info.title}" -> DFLIX title ${libraryHit.id} via library search`);
        return libraryHit.id;
      }
      if (tmdbHit) {
        confirmedMissing = true;
      }
    }
    if (confirmedMissing) {
      log(`"${info.title}" (TMDB ${tmdbId}) is not available on DFLIX`);
      return null;
    }
    try {
      log(`Falling back to site search for "${info.title}"`);
      const searchUrl = `${BASE_URL}/api/search?q=${encodeURIComponent(info.title)}&limit=20`;
      const searchData = yield requestJson(searchUrl, SITE_HEADERS, "DFLIX site search");
      const results = Array.isArray(searchData.results) ? searchData.results : [];
      const match = results.find(
        (item) => isSameTitleEntry(item, info.tmdbType, wantedTitle, wantedOriginal, wantedYear)
      );
      if (match) {
        log(`Matched "${info.title}" -> DFLIX title ${match.id} via site search`);
        return match.id;
      }
    } catch (error) {
      log("warn", `Site search failed: ${errorMessage(error)}`);
    }
    return null;
  });
}
function getDflixTitleId(tmdbId, info) {
  const key = `resolve:${info.tmdbType}:${tmdbId}`;
  return loadCached({
    cache: resolveCache,
    key,
    ttl: (value) => value ? CACHE_TTL_MS.resolve : CACHE_TTL_MS.resolveMiss,
    max: CACHE_LIMITS.resolve,
    loader: () => resolveDflixTitleIdUncached(tmdbId, info)
  });
}
function compactFile(file) {
  const subtitles = Array.isArray(file.subtitles) ? file.subtitles.filter((sub) => sub && sub.url).map((sub) => ({
    url: sub.url,
    lang: sub.lang || null,
    label: sub.label || null
  })) : [];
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
function loadDflixTitle(titleId) {
  return __async(this, null, function* () {
    log(`Loading DFLIX title ${titleId}`);
    const data = yield requestJson(`${BASE_URL}/api/title/${titleId}`, SITE_HEADERS, "DFLIX title");
    const rawFiles = data && Array.isArray(data.files) ? data.files : [];
    return {
      id: data && data.id != null ? data.id : titleId,
      kind: data && data.kind ? data.kind : null,
      title: data && data.title ? data.title : "",
      files: rawFiles.filter((file) => file && file.id != null).map(compactFile)
    };
  });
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
function normalizeQuality(quality) {
  const raw = String(quality == null ? "" : quality).trim();
  if (!raw)
    return "Auto";
  const lower = raw.toLowerCase();
  if (/(^|\D)2160p?(\D|$)/.test(lower) || lower.indexOf("4k") !== -1 || lower.indexOf("uhd") !== -1)
    return "2160p";
  if (lower.indexOf("1080") !== -1 || lower === "fhd")
    return "1080p";
  if (lower.indexOf("720") !== -1)
    return "720p";
  if (lower.indexOf("480") !== -1)
    return "480p";
  if (lower === "hd")
    return "720p";
  if (lower === "sd")
    return "480p";
  return raw;
}
function qualityRank(quality) {
  const q = String(quality == null ? "" : quality).toLowerCase();
  const match = q.match(/(\d{3,4})/);
  if (match)
    return Number(match[1]);
  if (q.indexOf("4k") !== -1 || q.indexOf("uhd") !== -1)
    return 2160;
  if (q === "hd")
    return 720;
  if (q === "sd")
    return 480;
  return 0;
}
function absoluteUrl(path) {
  if (!path)
    return "";
  if (/^https?:\/\//i.test(path))
    return path;
  if (path.charAt(0) === "/")
    return `${BASE_URL}${path}`;
  return `${BASE_URL}/${path}`;
}
function buildStream(file) {
  const container = String(file.container || "").trim().toLowerCase();
  const quality = normalizeQuality(file.quality);
  let streamPath = file.streamUrl;
  if (!streamPath && file.id != null) {
    streamPath = `/api/stream/${file.id}${container ? `.${container}` : ""}`;
  }
  const url = absoluteUrl(streamPath);
  if (!url)
    return null;
  const extension = container ? container.toUpperCase() : "";
  const titleParts = [];
  if (quality !== "Auto")
    titleParts.push(quality);
  if (extension)
    titleParts.push(extension);
  if (file.codec)
    titleParts.push(String(file.codec).toUpperCase());
  if (titleParts.length === 0)
    titleParts.push("Stream");
  const stream = {
    name: PROVIDER_NAME,
    title: titleParts.join(" \u2022 "),
    url,
    quality,
    headers: STREAM_HEADERS
  };
  const seenSubtitles = /* @__PURE__ */ Object.create(null);
  const subtitles = [];
  const rawSubtitles = Array.isArray(file.subtitles) ? file.subtitles : [];
  for (let i = 0; i < rawSubtitles.length; i++) {
    const sub = rawSubtitles[i];
    const subUrl = absoluteUrl(sub.url);
    if (!subUrl || seenSubtitles[subUrl])
      continue;
    seenSubtitles[subUrl] = true;
    subtitles.push({
      url: subUrl,
      lang: sub.lang || "unknown",
      label: sub.label || sub.lang || "Subtitle"
    });
  }
  if (subtitles.length > 0) {
    stream.subtitles = subtitles;
  }
  return stream;
}
function sortAndDedupe(streams) {
  const seen = /* @__PURE__ */ Object.create(null);
  const unique = [];
  for (let i = 0; i < streams.length; i++) {
    const stream = streams[i];
    if (!stream || !stream.url || seen[stream.url])
      continue;
    seen[stream.url] = true;
    unique.push(stream);
  }
  unique.sort((a, b) => {
    const qualityDiff = qualityRank(b.quality) - qualityRank(a.quality);
    if (qualityDiff !== 0)
      return qualityDiff;
    const subsA = a.subtitles ? a.subtitles.length : 0;
    const subsB = b.subtitles ? b.subtitles.length : 0;
    return subsB - subsA;
  });
  return unique;
}
function extractStreams(tmdbId, mediaType, season, episode) {
  return __async(this, null, function* () {
    const cleanTmdbId = tmdbId === null || tmdbId === void 0 ? "" : String(tmdbId).trim();
    if (!cleanTmdbId) {
      log("warn", "Missing TMDB ID");
      return [];
    }
    const normalizedType = String(mediaType || "").toLowerCase() === "tv" ? "tv" : "movie";
    let info;
    try {
      info = yield getTmdbInfo(cleanTmdbId, normalizedType);
    } catch (error) {
      log("error", `TMDB lookup failed for ${cleanTmdbId}: ${errorMessage(error)}`);
      return [];
    }
    if (!info || !info.title) {
      log("warn", `No title found on TMDB for ${normalizedType} ${cleanTmdbId}`);
      return [];
    }
    let titleId;
    try {
      titleId = yield getDflixTitleId(cleanTmdbId, info);
    } catch (error) {
      log("error", `DFLIX lookup failed for "${info.title}": ${errorMessage(error)}`);
      return [];
    }
    if (!titleId) {
      return [];
    }
    let titleData;
    try {
      titleData = yield getDflixTitle(titleId);
    } catch (error) {
      log("error", `Failed to load DFLIX title ${titleId}: ${errorMessage(error)}`);
      return [];
    }
    if (titleData.kind && titleData.kind !== normalizedType) {
      log("warn", `Kind mismatch for DFLIX title ${titleId}: expected ${normalizedType}, got ${titleData.kind}`);
      return [];
    }
    const files = titleData.files;
    if (normalizedType === "movie") {
      const streams2 = files.map(buildStream).filter(Boolean);
      return sortAndDedupe(streams2);
    }
    const wantedSeason = toFiniteNumber(season);
    const wantedEpisode = toFiniteNumber(episode);
    if (wantedSeason === null || wantedEpisode === null) {
      log("warn", "Missing season/episode for TV request");
      return [];
    }
    const episodeFiles = files.filter(
      (file) => Number(file.season) === wantedSeason && Number(file.episode) === wantedEpisode
    );
    if (episodeFiles.length === 0) {
      log(`No files found for ${titleData.title || info.title} S${wantedSeason}E${wantedEpisode}`);
      return [];
    }
    const streams = episodeFiles.map(buildStream).filter(Boolean);
    return sortAndDedupe(streams);
  });
}

// src/dflix/index.js
function getStreams(tmdbId, mediaType, season, episode) {
  return __async(this, null, function* () {
    try {
      if (tmdbId === null || tmdbId === void 0 || String(tmdbId).trim() === "") {
        log("warn", "Missing TMDB ID");
        return [];
      }
      const isTv = String(mediaType || "").toLowerCase() === "tv";
      if (!isTv) {
        log(`Request: movie ${tmdbId}`);
      } else if (season !== void 0 && season !== null && season !== "" && episode !== void 0 && episode !== null && episode !== "") {
        log(`Request: tv ${tmdbId}: S${season}E${episode}`);
      } else {
        log(`Request: tv ${tmdbId} (missing season/episode)`);
      }
      const streams = yield extractStreams(tmdbId, mediaType, season, episode);
      if (!Array.isArray(streams)) {
        return [];
      }
      log(`Returning ${streams.length} stream(s)`);
      return streams;
    } catch (error) {
      log("error", `Unexpected error: ${error && error.message ? error.message : error}`);
      return [];
    }
  });
}
module.exports = { getStreams };
