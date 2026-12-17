/**
 * circleftp - Built from src/circleftp/
 * Generated: 2026-12-17T20:12:39.645Z
 */
var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
var __getOwnPropSymbols = Object.getOwnPropertySymbols;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __propIsEnum = Object.prototype.propertyIsEnumerable;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __spreadValues = (a, b) => {
  for (var prop in b || (b = {}))
    if (__hasOwnProp.call(b, prop))
      __defNormalProp(a, prop, b[prop]);
  if (__getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(b)) {
      if (__propIsEnum.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    }
  return a;
};
var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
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

// src/circleftp/log.js
function log() {
  let logMethod = "log";
  const args = Array.from(arguments);
  if (["error", "warn", "info", "debug"].includes(args[0])) {
    logMethod = args[0];
    args.shift();
  }
  console[logMethod](`[${PROVIDER_NAME}]`, ...args);
}

// src/circleftp/extractor.js
var PROVIDER_NAME = "Circle Network";
var SITE_URL = "http://new.circleftp.net";
var API_URL = `${SITE_URL}:5000/api`;
var TMDB_API_URL = "https://api.themoviedb.org/3";
var TMDB_API_KEY = "4e44d9029b1270a757cddc766a1bcb63";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
var API_HEADERS = {
  "User-Agent": USER_AGENT,
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  Referer: `${SITE_URL}/`,
  Origin: SITE_URL
};
var STREAM_HEADERS = {
  "User-Agent": USER_AGENT
};
var REQUEST_TIMEOUT_MS = 1e4;
var REQUEST_RETRIES = 2;
var RETRY_BASE_DELAY_MS = 350;
var STREAM_PROBE_TIMEOUT_MS = 5e3;
var MAX_MOVIE_POSTS = 8;
var MAX_TV_POSTS = 4;
var CACHE_LIMITS = {
  tmdb: 200,
  search: 100,
  resolve: 200,
  post: 100,
  probe: 300
};
var CACHE_TTL_MS = {
  tmdb: 6 * 60 * 60 * 1e3,
  // 6 hours
  search: 30 * 60 * 1e3,
  // 30 minutes
  searchMiss: 2 * 60 * 1e3,
  // 2 minutes for empty search results
  resolve: 30 * 60 * 1e3,
  // 30 minutes
  resolveMiss: 2 * 60 * 1e3,
  // 2 minutes for "not on Circle" answers
  post: 5 * 60 * 1e3,
  // 5 minutes
  probe: 5 * 60 * 1e3
  // 5 minutes for stream health checks
};
var tmdbCache = /* @__PURE__ */ new Map();
var searchCache = /* @__PURE__ */ new Map();
var resolveCache = /* @__PURE__ */ new Map();
var postCache = /* @__PURE__ */ new Map();
var probeCache = /* @__PURE__ */ new Map();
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
function decodeEntities(value) {
  return String(value == null ? "" : value).replace(/&amp;/gi, "&").replace(/&#0*38;|&\s*038;/gi, "&").replace(/&#0*39;|&#x27;/gi, "'").replace(/&quot;|&#0*34;/gi, '"').replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
}
function normalizeTitle(value) {
  const raw = decodeEntities(value).trim().toLowerCase();
  const cleaned = raw.replace(/[\u2018\u2019\u02bc]/g, "'").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  return cleaned || raw;
}
function toFiniteNumber(value) {
  if (value === null || value === void 0 || value === "")
    return null;
  const number = Number(value);
  return isFinite(number) ? number : null;
}
function parseYear(value) {
  const match = String(value == null ? "" : value).match(/(19|20)\d{2}/);
  return match ? Number(match[0]) : null;
}
function derivePostName(post) {
  if (post && post.name)
    return String(post.name);
  const title = post && post.title ? String(post.title) : "";
  const cut = title.indexOf(" (");
  return cut > 0 ? title.slice(0, cut) : title;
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
function loadSearch(query) {
  return __async(this, null, function* () {
    log(`Searching Circle for "${query}"`);
    const url = `${API_URL}/posts?searchTerm=${encodeURIComponent(query)}&order=desc`;
    const data = yield requestJson(url, API_HEADERS, "Circle search");
    return Array.isArray(data && data.posts) ? data.posts : [];
  });
}
function getSearchResults(query) {
  const normalizedQuery = String(query || "").trim().toLowerCase();
  const key = `search:${normalizedQuery}`;
  return loadCached({
    cache: searchCache,
    key,
    ttl: (value) => Array.isArray(value) && value.length > 0 ? CACHE_TTL_MS.search : CACHE_TTL_MS.searchMiss,
    max: CACHE_LIMITS.search,
    loader: () => loadSearch(String(query || "").trim())
  });
}
function postMediaType(post) {
  if (!post || !post.id)
    return null;
  if (post.type === "singleVideo")
    return "movie";
  if (post.type === "series")
    return "tv";
  return null;
}
var NAME_SUFFIX_ALLOWLIST = /* @__PURE__ */ Object.create(null);
["us", "uk", "in", "india", "au", "canada", "japan", "korea", "south korea"].forEach((term) => {
  NAME_SUFFIX_ALLOWLIST[term] = true;
});
function scorePost(post, wantedType, wantedTitles, wantedYear) {
  const mediaType = postMediaType(post);
  if (!mediaType || mediaType !== wantedType)
    return 0;
  const candidateName = normalizeTitle(derivePostName(post));
  if (!candidateName)
    return 0;
  let nameScore = 0;
  for (let i = 0; i < wantedTitles.length; i++) {
    const wanted = wantedTitles[i];
    if (!wanted)
      continue;
    if (candidateName === wanted) {
      nameScore = Math.max(nameScore, 100);
      continue;
    }
    if (candidateName.indexOf(`${wanted} `) === 0) {
      const rest = candidateName.slice(wanted.length + 1).trim();
      if (NAME_SUFFIX_ALLOWLIST[rest]) {
        nameScore = Math.max(nameScore, 85);
      }
    }
  }
  if (!nameScore)
    return 0;
  const candidateYear = parseYear(post.year) || parseYear(post.title);
  if (wantedYear && candidateYear) {
    const diff = Math.abs(candidateYear - wantedYear);
    if (diff > 1)
      return 0;
    nameScore += diff === 0 ? 20 : 5;
  }
  if (post.quality)
    nameScore += 1;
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
function resolveCirclePosts(tmdbId, info) {
  const key = `resolve:${info.tmdbType}:${tmdbId}`;
  return loadCached({
    cache: resolveCache,
    key,
    ttl: (value) => Array.isArray(value) && value.length > 0 ? CACHE_TTL_MS.resolve : CACHE_TTL_MS.resolveMiss,
    max: CACHE_LIMITS.resolve,
    loader: () => resolveCirclePostsUncached(tmdbId, info)
  });
}
function resolveCirclePostsUncached(tmdbId, info) {
  return __async(this, null, function* () {
    const wantedType = info.tmdbType === "tv" ? "tv" : "movie";
    const wantedTitles = uniqueStrings([
      normalizeTitle(info.title),
      normalizeTitle(info.originalTitle)
    ]);
    const queries = uniqueStrings([info.title, info.originalTitle]);
    if (wantedTitles.length === 0 || queries.length === 0) {
      return [];
    }
    const found = /* @__PURE__ */ new Map();
    for (let i = 0; i < queries.length; i++) {
      const query = queries[i];
      let posts;
      try {
        posts = yield getSearchResults(query);
      } catch (error) {
        log("warn", `Search failed for "${query}": ${errorMessage(error)}`);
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
      if (found.size > 0)
        break;
    }
    const ranked = Array.from(found.values()).sort((a, b) => {
      if (b.score !== a.score)
        return b.score - a.score;
      const qualityDiff = qualityRankFromText(b.post.quality) - qualityRankFromText(a.post.quality);
      if (qualityDiff !== 0)
        return qualityDiff;
      return Number(b.post.id) - Number(a.post.id);
    });
    const limit = wantedType === "tv" ? MAX_TV_POSTS : MAX_MOVIE_POSTS;
    const ids = ranked.slice(0, limit).map((match) => match.post.id);
    if (ids.length > 0) {
      log(`Matched "${info.title}"${info.year ? ` (${info.year})` : ""} -> ${ids.length} Circle ${wantedType} post(s)`);
    } else {
      log(`"${info.title}"${info.year ? ` (${info.year})` : ""} is not available on Circle`);
    }
    return ids;
  });
}
function loadCirclePost(postId) {
  return __async(this, null, function* () {
    log(`Loading Circle post ${postId}`);
    const data = yield requestJson(`${API_URL}/posts/${encodeURIComponent(postId)}`, API_HEADERS, "Circle title");
    return {
      id: data && data.id != null ? data.id : postId,
      title: data && data.title ? String(data.title) : "",
      name: data && data.name ? String(data.name) : "",
      type: data && data.type ? String(data.type) : null,
      year: data && data.year != null ? String(data.year) : "",
      quality: data && data.quality ? String(data.quality) : "",
      content: data ? data.content : null
    };
  });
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
function parseSeasonNumber(value) {
  const text = String(value == null ? "" : value);
  const match = text.match(/season[\s._:-]*(\d+)/i) || text.match(/^s(\d+)$/i);
  return match ? Number(match[1]) : null;
}
function parseEpisodeCode(value) {
  const text = String(value == null ? "" : value);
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
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}
function extractLinks(post) {
  const content = post ? post.content : null;
  const links = [];
  if (typeof content === "string") {
    const url = content.trim();
    if (isHttpUrl(url)) {
      links.push({ url, title: post.title || "", seasonHint: null });
    }
    return links;
  }
  if (!Array.isArray(content)) {
    return links;
  }
  for (let i = 0; i < content.length; i++) {
    const section = content[i];
    if (!section)
      continue;
    if (Array.isArray(section.episodes)) {
      const seasonHint = parseSeasonNumber(section.seasonName) || parseSeasonNumber(section.name);
      for (let j = 0; j < section.episodes.length; j++) {
        const episode = section.episodes[j];
        if (!episode || !isHttpUrl(episode.link))
          continue;
        links.push({
          url: episode.link.trim(),
          title: episode.title ? String(episode.title) : "",
          seasonHint
        });
      }
    } else if (isHttpUrl(section.link)) {
      links.push({
        url: section.link.trim(),
        title: section.title ? String(section.title) : "",
        seasonHint: parseSeasonNumber(section.seasonName) || parseSeasonNumber(section.name)
      });
    } else if (isHttpUrl(section)) {
      links.push({ url: section.trim(), title: "", seasonHint: null });
    }
  }
  return links;
}
function selectEpisodeLinks(post, wantedSeason, wantedEpisode) {
  const content = post ? post.content : null;
  const selected = [];
  if (Array.isArray(content)) {
    for (let i = 0; i < content.length; i++) {
      const section = content[i];
      if (!section || !Array.isArray(section.episodes))
        continue;
      const sectionSeason = parseSeasonNumber(section.seasonName) || parseSeasonNumber(section.name);
      for (let j = 0; j < section.episodes.length; j++) {
        const episode = section.episodes[j];
        if (!episode || !isHttpUrl(episode.link))
          continue;
        const code = parseEpisodeCode(episode.title) || parseEpisodeCode(episode.link);
        let seasonNumber;
        let episodeNumber;
        if (code) {
          seasonNumber = code.season;
          episodeNumber = code.episode;
        } else {
          seasonNumber = sectionSeason != null ? sectionSeason : i + 1;
          episodeNumber = j + 1;
        }
        if (seasonNumber === wantedSeason && episodeNumber === wantedEpisode) {
          selected.push({
            url: episode.link.trim(),
            title: episode.title ? String(episode.title) : ""
          });
        }
      }
    }
  }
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
function qualityRankFromText(text) {
  const value = String(text == null ? "" : text).toLowerCase();
  if (/(^|\D)2160p?(\D|$)/.test(value) || /(^|[^a-z0-9])4k([^a-z0-9]|$)/.test(value) || /(^|[^a-z0-9])uhd([^a-z0-9]|$)/.test(value))
    return 2160;
  if (value.indexOf("1080") !== -1)
    return 1080;
  if (value.indexOf("720") !== -1)
    return 720;
  if (value.indexOf("480") !== -1)
    return 480;
  if (value.indexOf("360") !== -1)
    return 360;
  return 0;
}
function qualityRank(quality) {
  const rank = qualityRankFromText(quality);
  if (rank)
    return rank;
  const text = String(quality == null ? "" : quality);
  const match = text.match(/(\d{3,4})/);
  return match ? Number(match[1]) : 0;
}
function normalizeQuality(text, fallbackText) {
  let rank = qualityRankFromText(text);
  if (!rank)
    rank = qualityRankFromText(fallbackText);
  if (rank === 2160)
    return "2160p";
  if (rank === 1080)
    return "1080p";
  if (rank === 720)
    return "720p";
  if (rank === 480)
    return "480p";
  if (rank === 360)
    return "360p";
  return "Auto";
}
function detectSource(text) {
  const value = String(text == null ? "" : text).toLowerCase();
  if (/web[\s._-]*dl/.test(value))
    return "WEB-DL";
  if (/web[\s._-]*rip/.test(value))
    return "WEBRip";
  if (/blu[\s._-]*ray|bdrip/.test(value))
    return "BluRay";
  if (/remux/.test(value))
    return "REMUX";
  if (/hdrip/.test(value))
    return "HDRip";
  if (/dvdrip/.test(value))
    return "DVDRip";
  if (/hdtv/.test(value))
    return "HDTV";
  if (/hdts/.test(value))
    return "HDTS";
  if (/hdtc/.test(value))
    return "HDTC";
  if (/(^|[^a-z])cam([^a-z]|$)/.test(value))
    return "CAM";
  return "";
}
function detectCodec(text) {
  const value = String(text == null ? "" : text).toLowerCase();
  if (/x[\s._-]*265|h[\s._-]*265|hevc/.test(value))
    return "X265";
  if (/x[\s._-]*264|h[\s._-]*264/.test(value))
    return "X264";
  if (/av1/.test(value))
    return "AV1";
  return "";
}
function getFileExtension(url) {
  let path = String(url == null ? "" : url);
  path = path.split("#")[0].split("?")[0];
  try {
    path = decodeURIComponent(path);
  } catch (error) {
  }
  const match = path.match(/\.([a-z0-9]{2,5})$/i);
  return match ? match[1].toLowerCase() : "";
}
function buildStream(link, post) {
  const url = isHttpUrl(link && link.url) ? link.url.trim() : "";
  if (!url)
    return null;
  const filename = (() => {
    try {
      const clean = url.split("#")[0].split("?")[0];
      return decodeURIComponent(clean);
    } catch (error) {
      return url;
    }
  })();
  const quality = normalizeQuality(filename, `${post && post.quality ? post.quality : ""} ${link.title || ""}`);
  const container = getFileExtension(url);
  const source = detectSource(`${filename} ${post && post.quality ? post.quality : ""}`);
  const codec = detectCodec(filename);
  const titleParts = [quality];
  if (container)
    titleParts.push(container.toUpperCase());
  if (source)
    titleParts.push(source);
  if (codec)
    titleParts.push(codec);
  return {
    name: PROVIDER_NAME,
    title: titleParts.join(" \u2022 "),
    url,
    quality,
    headers: STREAM_HEADERS
  };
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
    return String(a.title).localeCompare(String(b.title));
  });
  return unique;
}
function probeStreamUrl(url) {
  return __async(this, null, function* () {
    try {
      const response = yield withTimeout(
        fetch(url, {
          method: "GET",
          headers: __spreadProps(__spreadValues({}, STREAM_HEADERS), { Range: "bytes=0-0" })
        }),
        STREAM_PROBE_TIMEOUT_MS,
        "Stream check"
      );
      if (!response)
        return true;
      try {
        if (response.body && typeof response.body.cancel === "function") {
          yield response.body.cancel();
        }
      } catch (cancelError) {
      }
      return response.status !== 404 && response.status !== 410;
    } catch (error) {
      return true;
    }
  });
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
function filterDeadStreams(streams) {
  return __async(this, null, function* () {
    if (streams.length === 0)
      return streams;
    const checks = yield Promise.all(streams.map((stream) => checkStreamUrl(stream.url)));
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
      log("warn", `Filtered out ${deadCount} dead stream(s) (HTTP 404/410)`);
    }
    return live;
  });
}
function extractStreams(tmdbId, mediaType, season, episode) {
  return __async(this, null, function* () {
    const cleanTmdbId = tmdbId === null || tmdbId === void 0 ? "" : String(tmdbId).trim();
    if (!cleanTmdbId) {
      log("warn", "Missing TMDB ID");
      return [];
    }
    const normalizedType = String(mediaType || "").toLowerCase() === "tv" ? "tv" : "movie";
    let wantedSeason = null;
    let wantedEpisode = null;
    if (normalizedType === "tv") {
      wantedSeason = toFiniteNumber(season);
      wantedEpisode = toFiniteNumber(episode);
      if (wantedSeason === null || wantedEpisode === null) {
        log("warn", "Missing season/episode for TV request");
        return [];
      }
    }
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
    let postIds;
    try {
      postIds = yield resolveCirclePosts(cleanTmdbId, info);
    } catch (error) {
      log("error", `Circle lookup failed for "${info.title}": ${errorMessage(error)}`);
      return [];
    }
    if (!Array.isArray(postIds) || postIds.length === 0) {
      return [];
    }
    const streams = [];
    for (let i = 0; i < postIds.length; i++) {
      let post;
      try {
        post = yield getCirclePost(postIds[i]);
      } catch (error) {
        log("warn", `Failed to load Circle post ${postIds[i]}: ${errorMessage(error)}`);
        continue;
      }
      if (normalizedType === "movie") {
        const links = extractLinks(post);
        for (let j = 0; j < links.length; j++) {
          const stream = buildStream(links[j], post);
          if (stream)
            streams.push(stream);
        }
      } else {
        const links = selectEpisodeLinks(post, wantedSeason, wantedEpisode);
        for (let j = 0; j < links.length; j++) {
          const stream = buildStream(links[j], post);
          if (stream)
            streams.push(stream);
        }
      }
    }
    if (streams.length === 0) {
      if (normalizedType === "tv") {
        log(`No streams found for ${info.title} S${wantedSeason}E${wantedEpisode}`);
      } else {
        log(`No streams found for ${info.title}`);
      }
      return [];
    }
    const sorted = sortAndDedupe(streams);
    const live = yield filterDeadStreams(sorted);
    if (live.length === 0) {
      log(`All ${sorted.length} stream(s) for ${info.title} are dead on the source host`);
      return [];
    }
    return live;
  });
}

// src/circleftp/index.js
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
