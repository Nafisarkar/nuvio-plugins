# Nuvio Providers

Custom streaming providers for the **Nuvio** app. This repository ships the **DFLIX** provider, which streams movies and TV shows from [dflix.live](https://dflix.live/), the **Circle Network** provider, which streams movies and TV shows from [circleftp.net](http://new.circleftp.net/), plus the original Baechu Squad provider.

📖 **[Read the Comprehensive Developer Guide](DOCUMENTATION.md)**

---

## Install in Nuvio

> The plugin repository is published automatically to GitHub Pages by the workflow in `.github/workflows/build-and-publish.yml`.

1. Open **Nuvio** and go to **Settings** → **Plugins**
2. Add this repository URL:

   ```text
   https://nafisarkar.github.io/nuvio-plugins/manifest.json
   ```

3. Tap **Refresh** so Nuvio loads the provider list
4. Enable **DFLIX**, **Circle Network**, and any other provider you want
5. Open a movie or TV episode and pick a **DFLIX** or **Circle Network** stream from the source list

### What you get

| Provider | ID | Movies | TV Shows | Formats | Source |
| --- | --- | :---: | :---: | --- | --- |
| **DFLIX** | `dflix` | ✅ | ✅ | MKV, MP4 (up to 4K) | [dflix.live](https://dflix.live/) |
| **Circle Network** | `circleftp` | ✅ | ✅ | MKV, MP4 (up to 4K) | [circleftp.net](http://new.circleftp.net/) |
| Baechu Squad | `baechu-squad` | — | ✅ | Torrent (`torrent://`) | Baechu Squad listings |

### About the DFLIX provider

- Resolves the TMDB ID to the title/year, then looks the title up in the DFLIX library.
- Returns the direct playable stream URL(s) for the requested movie or `SxxExx` episode, sorted by quality (2160p → 1080p → 720p → 480p → Auto).
- Attaches subtitle tracks when the source file has them.
- If a title or episode is not available in the DFLIX library, the provider returns an empty list (nothing broken, just no streams).

> **Requirements:** an internet connection, and the title must exist in DFLIX's catalog.

### About the Circle Network provider

- Resolves the TMDB ID to the title/year, then searches Circle's JSON API (`new.circleftp.net`) and matches the exact title, release year, and media type (movie or series).
- Loads the matching Circle post and returns the direct file URL(s) for movies or the requested `SxxExx` episode for TV shows. Multiple quality/audio variants of the same title are merged.
- Extracts quality, container, source (BluRay, WEB-DL, …) and codec from the filenames, sorts streams by quality (2160p → 1080p → 720p → 480p), and removes duplicates.
- Probes each stream with a 1-byte range request and filters out links that definitively return HTTP 404/410 (Circle's FTP mirrors occasionally go offline); transient network errors never hide a stream.
- Returns an empty list when a title or episode is not on Circle or all of its mirrors are offline.

> **Notes:** Circle file links are plain `http://` URLs. If a title is missing or a host is down on Circle's side, the provider simply returns no streams for that title. TMDB metadata, search results, posts, and stream health checks are cached in memory for the session, and transient failures are retried automatically.

---

## Local Development

Requires **Node.js 18+** (Node 20+ recommended).

```bash
# 1. Install build dependencies
npm install

# 2. Build every provider from src/ into dist/
npm run build

# 3. Serve the repository locally (manifest + providers) on port 3000
npm start
```

`npm start` prints your LAN URL, e.g. `http://192.168.1.5:3000/manifest.json`.

### Testing in the Nuvio app

1. Use the **development build** of Nuvio (`npx expo run:android` / `npx expo run:ios`).
2. Go to **Settings** → **Developer** → **Plugin Tester**.
3. **Individual Plugin tab:** load `http://<your-ip>:3000/providers/dflix.js`, enter a TMDB ID (e.g. `550` for Fight Club, or `1396` + season `1` + episode `1` for Breaking Bad), and run the test.
4. **Repo Tester tab:** load `http://<your-ip>:3000/manifest.json`, fetch the manifest, and test all providers.

If a provider works in Node.js but fails inside the app, it is usually a Hermes compatibility issue (see [Troubleshooting](#troubleshooting)).

### Automated tests

The providers ship with test suites covering retries, timeouts, title-matching fallbacks, stream sorting/dedupe, dead-link filtering, caching and live smoke tests:

```bash
npm run build
npm run test:dflix            # DFLIX mocked + live tests
npm run test:circleftp        # Circle Network mocked + live tests
npm test                      # run both suites

# Mocked tests only (no network):
npm run test:dflix -- --offline
npm run test:circleftp -- --offline
```

> Both providers cache TMDB metadata, title mappings, and title payloads in memory for the session, so switching episodes or re-opening a title is fast and avoids repeated network calls. Transient network/HTTP failures are retried automatically.

### Testing locally with Node

```javascript
// test-dflix.js
const { getStreams } = require('./dist/providers/dflix.js');

async function test() {
  const movieStreams = await getStreams('550', 'movie');            // Fight Club
  console.log('Movie streams:', movieStreams);

  const tvStreams = await getStreams('1396', 'tv', 1, 1);           // Breaking Bad S01E01
  console.log('TV streams:', tvStreams);
}

test();
```

```bash
node test-dflix.js
```

---

## Project Structure

```text
nuvio-plugins/
├── src/                          # Provider source code
│   ├── dflix/
│   │   ├── index.js              # Nuvio entry point (getStreams)
│   │   ├── extractor.js          # DFLIX scraping + stream building logic
│   │   ├── log.js                # Prefixed logger
│   │   └── scraper.json          # Provider metadata for the generated manifest
│   ├── circleftp/
│   │   ├── index.js              # Nuvio entry point (getStreams)
│   │   ├── extractor.js          # Circle API search, matching, episode + stream logic
│   │   ├── log.js                # Prefixed logger
│   │   └── scraper.json          # Provider metadata for the generated manifest
│   ├── baechu-squad/
│   ├── _template/                # Starter template for new providers
│   └── _utils/                   # Shared HTTP / user-agent helpers
├── manifest.json                 # Repository name/version/description (manifest template)
├── scraper-defaults.json         # Fallback metadata for generated scraper entries
├── build.js                      # Bundles src/<provider>/ -> dist/providers/<provider>.js
├── server.js                     # Local static server for the Plugin Tester
├── scripts/
│   ├── test-dflix.js             # Automated tests for the DFLIX provider
│   └── test-circleftp.js         # Automated tests for the Circle Network provider
├── .github/workflows/
│   └── build-and-publish.yml     # Builds and publishes dist/ to gh-pages on push to main
└── dist/                         # Generated publish output (gitignored)
    ├── manifest.json
    └── providers/
        ├── dflix.js
        ├── circleftp.js
        └── baechu-squad.js
```

The generated `dist/` folder is the package served to Nuvio. It contains a flat `manifest.json` and bundled provider files under `providers/`.

---

## Build System

```bash
# Build all providers into dist/
npm run build

# Build only specific providers
node build.js dflix
node build.js dflix baechu-squad

# Build into a custom directory
node build.js --out-dir build

# Minify output
node build.js --minify

# Transpile async/await in single-file providers
node build.js --transpile
```

### Per-provider metadata

Each `src/<provider>/scraper.json` supplies that provider's manifest entry (`id`, `name`, `description`, `supportedTypes`, `formats`, `logo`, etc.). Missing fields fall back to `scraper-defaults.json` and the root `manifest.json`.

---

## Publishing

1. Commit and push changes to `main`.
2. The **Build and publish providers** workflow installs dependencies, runs `npm run build`, and force-pushes `dist/` to the `gh-pages` branch.
3. GitHub Pages serves the `gh-pages` branch, so the manifest is always available at:

   ```text
   https://nafisarkar.github.io/nuvio-plugins/manifest.json
   ```

You can override the publish branch with a repository variable named `PUBLISH_BRANCH`.

---

## Adding a New Provider

1. Create `src/<provider-name>/` with an `index.js` exporting `getStreams(tmdbId, mediaType, season, episode)`, plus `extractor.js` and `scraper.json`.
2. Use `import`/`export` and `async/await` freely in `src/` — `build.js` bundles everything and transpiles `async/await` to generator functions for Hermes.
3. Run `node build.js <provider-name>` and test the generated file in `dist/providers/<provider-name>.js`.

```javascript
// src/myprovider/scraper.json
{
    "id": "myprovider",
    "name": "My Provider",
    "description": "Short description shown in Nuvio.",
    "version": "1.0.0",
    "author": "your-name",
    "supportedTypes": ["movie", "tv"],
    "enabled": true,
    "logo": "",
    "contentLanguage": ["en"],
    "formats": ["mkv", "mp4"],
    "limited": false,
    "disabledPlatforms": [],
    "supportsExternalPlayer": true
}
```

See [`DOCUMENTATION.md`](DOCUMENTATION.md) for the full developer guide and the stream object format.

---

## Stream Object Format

Providers return an array of stream objects:

```javascript
{
  name: "DFLIX",                     // Provider identifier
  title: "1080p • MKV • X264",       // Display label
  url: "https://dflix.live/api/stream/88757.mkv", // Playable URL (mkv, mp4, m3u8)
  quality: "1080p",                  // 2160p, 1080p, 720p, 480p or Auto
  headers: {                         // Optional playback headers
    "User-Agent": "Mozilla/5.0...",
    "Referer": "https://dflix.live/"
  },
  subtitles: [                       // Optional subtitle tracks
    { "url": "https://...", "lang": "en", "label": "English" }
  ]
}
```

---

## Troubleshooting

- **`SyntaxError: async functions are unsupported`** — the provider was not built/transpiled. Run `npm run build` (or `node build.js <provider>`).
- **Plugin loads but returns no streams** — the title/episode may not be in the provider's library, or the TMDB ID is incorrect. Check the Plugin Tester logs.
- **Circle Network returns nothing for a title that exists on the site** — the matching Circle post may be missing/wrong type or year, or every mirror for that title may be offline (all links on a host returning HTTP 404). Circle's own API is the source of truth; dead links are filtered automatically.
- **TMDB lookup fails / HTTP 401 or 429** — the public TMDB API key in `src/dflix/extractor.js` and `src/circleftp/extractor.js` may be rate-limited. Replace `TMDB_API_KEY` with your own free [TMDB API key](https://www.themoviedb.org/settings/api) and rebuild.
- **Manifest 404 after publishing** — make sure the workflow finished and GitHub Pages is enabled for the `gh-pages` branch: **Repository Settings** → **Pages** → **Source: Deploy from a branch** → `gh-pages` / `root`.
- **Works in Node but not in the app** — test with the Nuvio **Plugin Tester** (debug build). The app runs on Hermes with React Native, not Node.js.

---

## License

This project is licensed under the **GNU General Public License v3.0**.

## Disclaimer

- **No content is hosted by this repository.**
- Providers fetch publicly available streams from third-party websites.
- Users are responsible for compliance with local laws.
- For DMCA concerns, contact the actual content hosts.

## Acknowledgements

Thanks to the original [nuvio-providers](https://github.com/yoruix/nuvio-providers) repo for the inspiration.
