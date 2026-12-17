#!/usr/bin/env node
/**
 * DFLIX provider test suite.
 *
 * Runs deterministic mocked tests (retries, fallbacks, caching, stream
 * building) followed by a few live smoke tests against dflix.live.
 *
 * Usage:
 *   npm run build && npm run test:dflix
 *   npm run test:dflix -- --offline   # skip the live network tests
 */

const path = require('path');

const PROVIDER_PATH = path.join(__dirname, '..', 'dist', 'providers', 'dflix.js');
const { getStreams } = require(PROVIDER_PATH);

const realFetch = global.fetch;
let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (condition) {
        passed++;
        console.log(`  ✓ ${message}`);
    } else {
        failed++;
        console.error(`  ✗ ${message}`);
    }
}

function section(title) {
    console.log(`\n${title}`);
}

function jsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function makeMockRouter(routes) {
    const calls = [];
    global.fetch = async (url, options) => {
        const href = String(url);
        calls.push(href);
        for (const route of routes) {
            if (route.match(href)) {
                return route.handler(href, options, calls);
            }
        }
        throw new Error(`Unexpected request in test: ${href}`);
    };
    return calls;
}

async function mockedTests() {
    // ------------------------------------------------------------------
    section('1. Retries transient TMDB failures (503, then success)');
    {
        let attempts = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900001'),
                handler: () => {
                    attempts++;
                    if (attempts < 3) return jsonResponse(503, { status_message: 'unavailable' });
                    return jsonResponse(200, { title: 'Retry Movie', release_date: '2020-01-01' });
                }
            },
            {
                match: u => u.includes('request-search?q=Retry%20Movie'),
                handler: () => jsonResponse(200, {
                    library: [],
                    tmdb: [{ tmdbId: 900001, kind: 'movie', title: 'Retry Movie', inLibrary: { id: 7001, title: 'Retry Movie' } }]
                })
            },
            {
                match: u => u.includes('/api/title/7001'),
                handler: () => jsonResponse(200, {
                    id: 7001, kind: 'movie', title: 'Retry Movie',
                    files: [{ id: 1, container: 'mkv', quality: '1080p', codec: 'x264', streamUrl: '/api/stream/1.mkv', subtitles: [] }]
                })
            }
        ]);
        const streams = await getStreams('900001', 'movie');
        assert(attempts === 3, 'TMDB request retried twice before succeeding');
        assert(streams.length === 1 && streams[0].url === 'https://dflix.live/api/stream/1.mkv', 'stream returned after retry');
    }

    // ------------------------------------------------------------------
    section('2. Non-retryable HTTP 404 fails fast');
    {
        let attempts = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900002'),
                handler: () => {
                    attempts++;
                    return jsonResponse(404, { status_message: 'not found' });
                }
            }
        ]);
        const streams = await getStreams('900002', 'movie');
        assert(attempts === 1, '404 is not retried');
        assert(Array.isArray(streams) && streams.length === 0, 'returns empty array on 404');
    }

    // ------------------------------------------------------------------
    section('3. Original-title query fallback when English title is not in library');
    {
        const calls = makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900003'),
                handler: () => jsonResponse(200, {
                    title: 'English Title', original_title: 'Native Title', release_date: '2019-05-01'
                })
            },
            {
                match: u => u.includes('request-search?q=English%20Title'),
                handler: () => jsonResponse(200, {
                    library: [],
                    tmdb: [{ tmdbId: 900003, kind: 'movie', title: 'English Title', inLibrary: null }]
                })
            },
            {
                match: u => u.includes('request-search?q=Native%20Title'),
                handler: () => jsonResponse(200, {
                    library: [],
                    tmdb: [{ tmdbId: 900003, kind: 'movie', title: 'Native Title', inLibrary: { id: 7003, title: 'Native Title' } }]
                })
            },
            {
                match: u => u.includes('/api/title/7003'),
                handler: () => jsonResponse(200, {
                    id: 7003, kind: 'movie', title: 'Native Title',
                    files: [{ id: 3, container: 'mp4', quality: '1080p', streamUrl: '/api/stream/3.mp4', subtitles: [] }]
                })
            }
        ]);
        const streams = await getStreams('900003', 'movie');
        assert(calls.some(u => u.includes('q=Native%20Title')), 'tried the original title query');
        assert(streams.length === 1 && streams[0].url === 'https://dflix.live/api/stream/3.mp4', 'matched via original title');
    }

    // ------------------------------------------------------------------
    section('4. Library fallback when TMDB list has no entry');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900004'),
                handler: () => jsonResponse(200, { name: 'Fallback Show', original_name: 'Fallback Show', first_air_date: '2015-03-03' })
            },
            {
                match: u => u.includes('request-search?q=Fallback%20Show'),
                handler: () => jsonResponse(200, {
                    library: [
                        { id: 111, kind: 'tv', title: 'Different Show', year: 2015 },
                        { id: 222, kind: 'tv', title: 'Fallback Show', year: 2015 }
                    ],
                    tmdb: []
                })
            },
            {
                match: u => u.includes('/api/title/222'),
                handler: () => jsonResponse(200, {
                    id: 222, kind: 'tv', title: 'Fallback Show',
                    files: [
                        { id: 41, season: 1, episode: 2, container: 'mkv', quality: '720p', streamUrl: '/api/stream/41.mkv' },
                        { id: 42, season: 1, episode: 1, container: 'mkv', quality: '1080p', streamUrl: '/api/stream/42.mkv' }
                    ]
                })
            }
        ]);
        const streams = await getStreams('900004', 'tv', 1, 1);
        assert(streams.length === 1 && streams[0].url === 'https://dflix.live/api/stream/42.mkv', 'library fallback resolves and filters by episode');
    }

    // ------------------------------------------------------------------
    section('5. Movie stream ordering, dedupe, subtitle cleanup, URL fallback');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900005'),
                handler: () => jsonResponse(200, { title: 'Multi Movie', release_date: '2021-01-01' })
            },
            {
                match: u => u.includes('request-search?q=Multi%20Movie'),
                handler: () => jsonResponse(200, {
                    library: [],
                    tmdb: [{ tmdbId: 900005, kind: 'movie', title: 'Multi Movie', inLibrary: { id: 7005, title: 'Multi Movie' } }]
                })
            },
            {
                match: u => u.includes('/api/title/7005'),
                handler: () => jsonResponse(200, {
                    id: 7005, kind: 'movie', title: 'Multi Movie',
                    files: [
                        { id: 10, container: 'mp4', quality: null, codec: 'x264', streamUrl: '/api/stream/10.mp4', subtitles: [] },
                        { id: 11, container: 'mkv', quality: '720p', codec: 'x264', streamUrl: '/api/stream/11.mkv', subtitles: [] },
                        {
                            id: 12, container: 'mkv', quality: '4K', codec: 'x265', streamUrl: '/api/stream/12.mkv',
                            subtitles: [
                                { url: '/api/subtitles/12', lang: 'en', label: 'English' },
                                { url: '/api/subtitles/12', lang: 'en', label: 'English duplicate' },
                                { url: '/api/subtitles/13', lang: 'fr', label: 'French' },
                                { url: null, lang: 'de', label: 'Broken' }
                            ]
                        },
                        { id: 13, container: 'mkv', quality: '1080p', codec: 'x264', streamUrl: '/api/stream/12.mkv', subtitles: [] },
                        { id: 14, container: 'mp4', quality: '1080p', codec: 'x264', streamUrl: '', subtitles: [] }
                    ]
                })
            }
        ]);
        const streams = await getStreams('900005', 'movie');
        const urls = streams.map(s => s.url);
        assert(streams.length === 4, `deduped duplicate URL (got ${streams.length} streams)`);
        assert(urls[0] === 'https://dflix.live/api/stream/12.mkv', 'highest quality is first');
        assert(streams[0].quality === '2160p', '4K normalized to 2160p');
        assert(streams[0].subtitles.length === 2, 'duplicate/invalid subtitles removed');
        assert(urls.includes('https://dflix.live/api/stream/14.mp4'), 'stream URL built from id + container when missing');
        assert(streams[streams.length - 1].quality === 'Auto', 'missing quality becomes Auto');
        assert(streams[streams.length - 1].title.indexOf('Auto') === -1, 'Auto is omitted from the display title');
    }

    // ------------------------------------------------------------------
    section('6. Kind mismatch and missing TV parameters');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900006'),
                handler: () => jsonResponse(200, { title: 'Wrong Kind', release_date: '2020-01-01' })
            },
            {
                match: u => u.includes('request-search?q=Wrong%20Kind'),
                handler: () => jsonResponse(200, {
                    library: [],
                    tmdb: [{ tmdbId: 900006, kind: 'movie', title: 'Wrong Kind', inLibrary: { id: 7006, title: 'Wrong Kind' } }]
                })
            },
            {
                match: u => u.includes('/api/title/7006'),
                handler: () => jsonResponse(200, { id: 7006, kind: 'tv', title: 'Wrong Kind', files: [] })
            }
        ]);
        const streams = await getStreams('900006', 'movie');
        assert(streams.length === 0, 'kind mismatch returns empty array');
    }
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900007'),
                handler: () => jsonResponse(200, { name: 'No Episode Show', first_air_date: '2020-01-01' })
            },
            {
                match: u => u.includes('request-search?q=No%20Episode%20Show'),
                handler: () => jsonResponse(200, {
                    library: [],
                    tmdb: [{ tmdbId: 900007, kind: 'tv', title: 'No Episode Show', inLibrary: { id: 7007, title: 'No Episode Show' } }]
                })
            },
            {
                match: u => u.includes('/api/title/7007'),
                handler: () => jsonResponse(200, { id: 7007, kind: 'tv', title: 'No Episode Show', files: [] })
            }
        ]);
        const missing = await getStreams('900007', 'tv');
        const missingEmpty = await getStreams('900007', 'tv', '', '');
        assert(missing.length === 0 && missingEmpty.length === 0, 'missing season/episode returns empty array');
    }

    // ------------------------------------------------------------------
    section('7. Caching and concurrent request dedupe');
    {
        let tmdbCalls = 0;
        let searchCalls = 0;
        let titleCalls = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900008'),
                handler: async () => {
                    tmdbCalls++;
                    await new Promise(resolve => setTimeout(resolve, 30));
                    return jsonResponse(200, { name: 'Cached Show', first_air_date: '2018-01-01' });
                }
            },
            {
                match: u => u.includes('request-search?q=Cached%20Show'),
                handler: async () => {
                    searchCalls++;
                    return jsonResponse(200, {
                        library: [],
                        tmdb: [{ tmdbId: 900008, kind: 'tv', title: 'Cached Show', inLibrary: { id: 7008, title: 'Cached Show' } }]
                    });
                }
            },
            {
                match: u => u.includes('/api/title/7008'),
                handler: async () => {
                    titleCalls++;
                    await new Promise(resolve => setTimeout(resolve, 30));
                    return jsonResponse(200, {
                        id: 7008, kind: 'tv', title: 'Cached Show',
                        files: [
                            { id: 81, season: 1, episode: 1, container: 'mkv', quality: '1080p', streamUrl: '/api/stream/81.mkv' },
                            { id: 82, season: 1, episode: 2, container: 'mkv', quality: '1080p', streamUrl: '/api/stream/82.mkv' }
                        ]
                    });
                }
            }
        ]);

        const first = await Promise.all([getStreams('900008', 'tv', 1, 1), getStreams('900008', 'tv', 1, 1)]);
        assert(tmdbCalls === 1, `concurrent calls share the TMDB lookup (${tmdbCalls} call)`);
        assert(searchCalls === 1, `concurrent calls share the DFLIX search (${searchCalls} call)`);
        assert(titleCalls === 1, `concurrent calls share the title payload (${titleCalls} call)`);
        assert(first[0].length === 1 && first[1].length === 1, 'both concurrent callers got streams');

        const second = await getStreams('900008', 'tv', 1, 2);
        assert(second.length === 1 && second[0].url === 'https://dflix.live/api/stream/82.mkv', 'next episode resolved from cached title payload');
        assert(tmdbCalls === 1 && searchCalls === 1 && titleCalls === 1, 'no network calls repeated for cached show/episode');
    }

    // ------------------------------------------------------------------
    section('8. Invalid inputs');
    {
        let fetches = 0;
        global.fetch = async () => {
            fetches++;
            throw new Error('should not fetch');
        };
        const empty = await getStreams('', 'movie');
        const nullId = await getStreams(null, 'movie');
        assert(empty.length === 0 && nullId.length === 0, 'empty / null TMDB IDs return empty array');
        assert(fetches === 0, 'no network request for invalid TMDB ID');
    }

    // ------------------------------------------------------------------
    section('9. Non-retryable invalid JSON does not retry');
    {
        let attempts = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900009'),
                handler: () => {
                    attempts++;
                    return {
                        ok: true,
                        status: 200,
                        json: async () => {
                            throw new SyntaxError('Unexpected token < in JSON');
                        }
                    };
                }
            }
        ]);
        const streams = await getStreams('900009', 'movie');
        assert(attempts === 1, 'invalid JSON is not retried');
        assert(streams.length === 0, 'returns empty array on invalid JSON');
    }
}

async function liveTests() {
    global.fetch = realFetch;

    section('10. Live: Fight Club (movie 550)');
    {
        const streams = await getStreams('550', 'movie');
        assert(streams.length > 0, `found ${streams.length} stream(s)`);
        assert(streams.every(s => s.name === 'DFLIX' && /^https:\/\/dflix\.live\/api\/stream\//.test(s.url)), 'stream URLs point at dflix.live');
        console.log('   ', JSON.stringify(streams.map(s => ({ title: s.title, quality: s.quality, url: s.url }))));
    }

    section('11. Live: Breaking Bad S1E1 (tv 1396)');
    {
        const streams = await getStreams('1396', 'tv', 1, 1);
        assert(streams.length > 0, `found ${streams.length} stream(s)`);
        assert(streams[0].quality === '2160p', `top quality is 2160p (got ${streams[0] && streams[0].quality})`);
        console.log('   ', JSON.stringify(streams.map(s => ({ title: s.title, quality: s.quality, url: s.url, subtitles: s.subtitles ? s.subtitles.length : 0 }))));
    }

    section('12. Live: missing episode (Breaking Bad S9E1)');
    {
        const streams = await getStreams('1396', 'tv', 9, 1);
        assert(streams.length === 0, 'returns no streams for an episode that does not exist');
    }

    section('13. Live: unknown TMDB ID');
    {
        const streams = await getStreams('99999999', 'movie');
        assert(streams.length === 0, 'returns no streams for an unknown TMDB ID');
    }
}

async function main() {
    const offline = process.argv.includes('--offline');

    console.log(`DFLIX provider tests (${offline ? 'offline' : 'offline + live'})`);
    await mockedTests();

    if (!offline) {
        try {
            await liveTests();
        } catch (error) {
            failed++;
            console.error(`\nLive tests failed with error: ${error && error.message ? error.message : error}`);
        }
    }

    global.fetch = realFetch;

    console.log(`\nResult: ${passed} passed, ${failed} failed`);
    if (failed > 0) {
        process.exit(1);
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
