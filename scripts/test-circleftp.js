#!/usr/bin/env node
/**
 * Circle Network provider test suite.
 *
 * Runs deterministic mocked tests (retries, matching, episode selection,
 * stream building/sorting, dead-link filtering, caching) followed by a few
 * live smoke tests against circleftp.net.
 *
 * Usage:
 *   npm run build && npm run test:circleftp
 *   npm run test:circleftp -- --offline   # skip the live network tests
 */

const path = require('path');

const PROVIDER_PATH = path.join(__dirname, '..', 'dist', 'providers', 'circleftp.js');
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

function probeResponse(status) {
    return {
        ok: status >= 200 && status < 300,
        status,
        body: {
            cancel: async () => {}
        }
    };
}

function makeMockRouter(routes) {
    const calls = [];
    global.fetch = async (url, options) => {
        const href = String(url);
        calls.push({ url: href, options: options || {} });
        for (const route of routes) {
            if (route.match(href, options)) {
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
                match: u => u.includes('api.themoviedb.org/3/movie/900101'),
                handler: () => {
                    attempts++;
                    if (attempts < 3) return jsonResponse(503, { status_message: 'unavailable' });
                    return jsonResponse(200, { title: 'Retry Movie', release_date: '2020-01-01' });
                }
            },
            {
                match: u => u.includes('new.circleftp.net:5000/api/posts?searchTerm=Retry%20Movie'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8001, name: 'Retry Movie', title: 'Retry Movie (2020) 1080p WEB-DL', year: '2020', type: 'singleVideo', quality: '1080p WEB-DL' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8001'),
                handler: () => jsonResponse(200, {
                    id: 8001, name: 'Retry Movie', title: 'Retry Movie (2020) 1080p WEB-DL', year: '2020', type: 'singleVideo', quality: '1080p WEB-DL',
                    content: 'http://ftp1.circleftp.net/FILE/Movies/Retry.Movie.2020.1080p.WEB-DL.x264.mkv'
                })
            },
            {
                match: u => u.startsWith('http://ftp1.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);
        const streams = await getStreams('900101', 'movie');
        assert(attempts === 3, 'TMDB request retried twice before succeeding');
        assert(streams.length === 1 && streams[0].url === 'http://ftp1.circleftp.net/FILE/Movies/Retry.Movie.2020.1080p.WEB-DL.x264.mkv', 'stream returned after retry');
        assert(streams[0].name === 'Circle Network', 'stream uses the provider name');
        assert(streams[0].quality === '1080p', 'quality normalized from filename');
        assert(streams[0].title === '1080p • MKV • WEB-DL • X264', `stream title built from metadata (got "${streams[0].title}")`);
    }

    // ------------------------------------------------------------------
    section('2. Non-retryable HTTP 404 fails fast');
    {
        let attempts = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900102'),
                handler: () => {
                    attempts++;
                    return jsonResponse(404, { status_message: 'not found' });
                }
            }
        ]);
        const streams = await getStreams('900102', 'movie');
        assert(attempts === 1, '404 is not retried');
        assert(Array.isArray(streams) && streams.length === 0, 'returns empty array on 404');
    }

    // ------------------------------------------------------------------
    section('3. Original-title query fallback');
    {
        const calls = makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900103'),
                handler: () => jsonResponse(200, {
                    title: 'English Title', original_title: 'Native Title', release_date: '2019-05-01'
                })
            },
            {
                match: u => u.includes('searchTerm=English%20Title'),
                handler: () => jsonResponse(200, { posts: [] })
            },
            {
                match: u => u.includes('searchTerm=Native%20Title'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8003, name: 'Native Title', title: 'Native Title (2019) 720p', year: '2019', type: 'singleVideo', quality: '720p' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8003'),
                handler: () => jsonResponse(200, {
                    id: 8003, name: 'Native Title', title: 'Native Title (2019) 720p', year: '2019', type: 'singleVideo', quality: '720p',
                    content: 'http://ftp2.circleftp.net/FILE/Movies/Native.Title.2019.720p.mp4'
                })
            },
            {
                match: u => u.startsWith('http://ftp2.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);
        const streams = await getStreams('900103', 'movie');
        assert(calls.some(c => c.url.includes('searchTerm=Native%20Title')), 'tried the original title query');
        assert(streams.length === 1 && streams[0].url === 'http://ftp2.circleftp.net/FILE/Movies/Native.Title.2019.720p.mp4', 'matched via original title');
    }

    // ------------------------------------------------------------------
    section('4. TV season/episode selection (season labels + SxxExx codes)');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900104'),
                handler: () => jsonResponse(200, { name: 'Episode Show', original_name: 'Episode Show', first_air_date: '2015-03-03' })
            },
            {
                match: u => u.includes('searchTerm=Episode%20Show'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8004, name: 'Episode Show', title: 'Episode Show (TV Series 2015-2017)', year: '2015-2017', type: 'series' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8004'),
                handler: () => jsonResponse(200, {
                    id: 8004, name: 'Episode Show', title: 'Episode Show (TV Series 2015-2017)', year: '2015-2017', type: 'series',
                    content: [
                        {
                            seasonName: 'Season 1',
                            episodes: [
                                { title: 'Episode Show.S:1E:2', link: 'http://ftp4.circleftp.net/FILE/Episode.Show.S01E02.1080p.mkv' },
                                { title: 'Episode Show.S:1E:1', link: 'http://ftp4.circleftp.net/FILE/Episode.Show.S01E01.1080p.mkv' }
                            ]
                        },
                        {
                            // Missing label: must be resolved from the episode title.
                            seasonName: '',
                            episodes: [
                                { title: 'Episode Show S2E1', link: 'http://ftp4.circleftp.net/FILE/Episode.Show.S02E01.720p.mp4' }
                            ]
                        },
                        {
                            // Missing label and no SxxExx: falls back to section order.
                            seasonName: '',
                            episodes: [
                                { title: 'Episode 1', link: 'http://ftp4.circleftp.net/FILE/Episode.Show.S03E01.480p.mkv' }
                            ]
                        }
                    ]
                })
            },
            {
                match: u => u.startsWith('http://ftp4.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);

        const s1e1 = await getStreams('900104', 'tv', 1, 1);
        assert(s1e1.length === 1 && s1e1[0].url.endsWith('Episode.Show.S01E01.1080p.mkv'), 'S1E1 picked from titled episode');
        const s1e2 = await getStreams('900104', 'tv', 1, 2);
        assert(s1e2.length === 1 && s1e2[0].url.endsWith('Episode.Show.S01E02.1080p.mkv'), 'S1E2 picked from titled episode');
        const s2e1 = await getStreams('900104', 'tv', 2, 1);
        assert(s2e1.length === 1 && s2e1[0].url.endsWith('Episode.Show.S02E01.720p.mp4'), 'season resolved from SxxExx when seasonName is blank');
        const s3e1 = await getStreams('900104', 'tv', 3, 1);
        assert(s3e1.length === 1 && s3e1[0].url.endsWith('Episode.Show.S03E01.480p.mkv'), 'episode position used when no SxxExx exists');
        const missingEp = await getStreams('900104', 'tv', 4, 1);
        assert(missingEp.length === 0, 'missing season/episode returns empty array');
    }

    // ------------------------------------------------------------------
    section('5. Movie matching filters wrong types, sequels, wrong years; allows region suffix');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900105'),
                handler: () => jsonResponse(200, { title: 'The Target', release_date: '1999-10-15' })
            },
            {
                match: u => u.includes('searchTerm=The%20Target'),
                handler: () => jsonResponse(200, {
                    posts: [
                        { id: 8101, name: 'The Target', title: 'The Target (2023)', year: '2023', type: 'singleVideo' },       // wrong year
                        { id: 8102, name: 'The Target', title: 'The Target (TV Series 1999)', year: '1999', type: 'series' },  // wrong type
                        { id: 8103, name: 'The Target 2', title: 'The Target 2 (1999)', year: '1999', type: 'singleVideo' },   // sequel
                        { id: 8104, name: 'The Target', title: 'The Target (1999)', year: '1999', type: 'singleFile' },         // not a video
                        { id: 8105, name: 'The Target', title: 'The Target (1999) 1080p', year: '1999', type: 'singleVideo', quality: '1080p' }
                    ]
                })
            },
            {
                match: u => u.includes('/api/posts/8105'),
                handler: () => jsonResponse(200, {
                    id: 8105, name: 'The Target', title: 'The Target (1999) 1080p', year: '1999', type: 'singleVideo', quality: '1080p',
                    content: 'http://ftp5.circleftp.net/FILE/The.Target.1999.1080p.mkv'
                })
            },
            {
                match: u => u.startsWith('http://ftp5.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);
        const streams = await getStreams('900105', 'movie');
        assert(streams.length === 1 && streams[0].url === 'http://ftp5.circleftp.net/FILE/The.Target.1999.1080p.mkv', 'only the exact title/year/type match is used');
    }
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900106'),
                handler: () => jsonResponse(200, { name: 'The Region Show', original_name: 'The Region Show', first_air_date: '2005-03-24' })
            },
            {
                match: u => u.includes('searchTerm=The%20Region%20Show'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8106, name: 'The Region Show (US)', title: 'The Region Show (US) (TV Series 2005-)', year: '2005', type: 'series' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8106'),
                handler: () => jsonResponse(200, {
                    id: 8106, name: 'The Region Show (US)', title: 'The Region Show (US) (TV Series 2005-)', year: '2005', type: 'series',
                    content: [{ seasonName: 'Season 1', episodes: [{ title: 'Show.S01E01', link: 'http://ftp5.circleftp.net/FILE/Show.S01E01.mkv' }] }]
                })
            },
            {
                match: u => u.startsWith('http://ftp5.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);
        const streams = await getStreams('900106', 'tv', 1, 1);
        assert(streams.length === 1, 'site name with "(US)" region suffix still matches');
    }

    // ------------------------------------------------------------------
    section('6. Stream ordering, dedupe, and dead-link filtering');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900107'),
                handler: () => jsonResponse(200, { title: 'Multi Movie', release_date: '2021-01-01' })
            },
            {
                match: u => u.includes('searchTerm=Multi%20Movie'),
                handler: () => jsonResponse(200, {
                    posts: [
                        { id: 8007, name: 'Multi Movie', title: 'Multi Movie (2021) 2160p', year: '2021', type: 'singleVideo', quality: '2160p' },
                        { id: 8008, name: 'Multi Movie', title: 'Multi Movie (2021) 1080p', year: '2021', type: 'singleVideo', quality: '1080p' }
                    ]
                })
            },
            {
                match: u => u.includes('/api/posts/8007'),
                handler: () => jsonResponse(200, {
                    id: 8007, name: 'Multi Movie', title: 'Multi Movie (2021) 2160p', year: '2021', type: 'singleVideo', quality: '2160p BluRay',
                    content: 'http://ftp6.circleftp.net/FILE/Multi.Movie.2021.2160p.BluRay.x265.mkv'
                })
            },
            {
                match: u => u.includes('/api/posts/8008'),
                handler: () => jsonResponse(200, {
                    id: 8008, name: 'Multi Movie', title: 'Multi Movie (2021) 1080p', year: '2021', type: 'singleVideo', quality: '1080p HDRip',
                    content: [
                        { seasonName: 'Movie', episodes: [{ title: 'Multi Movie', link: 'http://ftp6.circleftp.net/FILE/Multi.Movie.2021.1080p.mp4' }] },
                        { seasonName: 'Movie', episodes: [{ title: 'Multi Movie', link: 'http://ftp6.circleftp.net/FILE/Multi.Movie.2021.1080p.mp4' }] }, // duplicate URL
                        { seasonName: 'Movie', episodes: [{ title: 'Dead link', link: 'http://dead6.circleftp.net/FILE/Gone.mkv' }] },
                        { seasonName: 'Movie', episodes: [{ title: 'Broken link', link: 'http://flaky6.circleftp.net/FILE/Multi.Movie.2021.720p.mkv' }] }
                    ]
                })
            },
            {
                match: u => u.startsWith('http://dead6.circleftp.net/'),
                handler: () => probeResponse(404)
            },
            {
                match: u => u.startsWith('http://flaky6.circleftp.net/'),
                handler: () => {
                    throw new Error('network hiccup');
                }
            },
            {
                match: u => u.startsWith('http://ftp6.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);

        const streams = await getStreams('900107', 'movie');
        const urls = streams.map(s => s.url);
        assert(streams.length === 3, `deduped duplicate and dropped dead link (got ${streams.length} streams)`);
        assert(urls[0] === 'http://ftp6.circleftp.net/FILE/Multi.Movie.2021.2160p.BluRay.x265.mkv', 'highest quality is first');
        assert(streams[0].quality === '2160p', '2160p quality detected from filename');
        assert(streams[0].title === '2160p • MKV • BluRay • X265', `2160p title built (got "${streams[0].title}")`);
        assert(!urls.some(u => u.includes('dead6')), '404 stream removed');
        assert(urls.some(u => u.includes('flaky6')), 'network error during probe keeps the stream (optimistic)');
        assert(streams[streams.length - 1].quality === '720p', 'lowest quality sorted last');
    }

    // ------------------------------------------------------------------
    section('6b. Encoder watermarks containing "4k" do not fake 2160p');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900112'),
                handler: () => jsonResponse(200, { title: 'Watermark Movie', release_date: '2022-06-01' })
            },
            {
                match: u => u.includes('searchTerm=Watermark%20Movie'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8012, name: 'Watermark Movie', title: 'Watermark Movie (2022) 1080p', year: '2022', type: 'singleVideo', quality: '1080p WEB-DL' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8012'),
                handler: () => jsonResponse(200, {
                    id: 8012, name: 'Watermark Movie', title: 'Watermark Movie (2022) 1080p', year: '2022', type: 'singleVideo', quality: '1080p WEB-DL',
                    content: 'http://ftp6.circleftp.net/FILE/Watermark.Movie.2022.1080p.NF.WEB-DL.DDP5.1.H.264-4kHdHub.Com.mkv'
                })
            },
            {
                match: u => u.startsWith('http://ftp6.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);
        const streams = await getStreams('900112', 'movie');
        assert(streams.length === 1 && streams[0].quality === '1080p', `watermark ignored, detected ${streams[0] && streams[0].quality}`);
    }
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900113'),
                handler: () => jsonResponse(200, { title: 'True 4K Movie', release_date: '2022-06-01' })
            },
            {
                match: u => u.includes('searchTerm=True%204K%20Movie'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8013, name: 'True 4K Movie', title: 'True 4K Movie (2022) 4K', year: '2022', type: 'singleVideo', quality: '4K HDR' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8013'),
                handler: () => jsonResponse(200, {
                    id: 8013, name: 'True 4K Movie', title: 'True 4K Movie (2022) 4K', year: '2022', type: 'singleVideo', quality: '4K HDR',
                    content: 'http://ftp6.circleftp.net/FILE/True.4K.Movie.2022.4K.HDR.mkv'
                })
            },
            {
                match: u => u.startsWith('http://ftp6.circleftp.net/'),
                handler: () => probeResponse(206)
            }
        ]);
        const streams = await getStreams('900113', 'movie');
        assert(streams.length === 1 && streams[0].quality === '2160p', 'real 4K label still normalizes to 2160p');
    }

    // ------------------------------------------------------------------
    section('7. All-dead links return empty; probe errors keep streams; post errors skip');
    {
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900108'),
                handler: () => jsonResponse(200, { title: 'Dead Host Movie', release_date: '2020-01-01' })
            },
            {
                match: u => u.includes('searchTerm=Dead%20Host%20Movie'),
                handler: () => jsonResponse(200, {
                    posts: [{ id: 8009, name: 'Dead Host Movie', title: 'Dead Host Movie (2020)', year: '2020', type: 'singleVideo' }]
                })
            },
            {
                match: u => u.includes('/api/posts/8009'),
                handler: () => jsonResponse(200, {
                    id: 8009, name: 'Dead Host Movie', title: 'Dead Host Movie (2020)', year: '2020', type: 'singleVideo',
                    content: 'http://dead7.circleftp.net/FILE/Dead.Host.Movie.2020.mkv'
                })
            },
            {
                match: u => u.startsWith('http://dead7.circleftp.net/'),
                handler: () => probeResponse(404)
            }
        ]);
        const streams = await getStreams('900108', 'movie');
        assert(streams.length === 0, 'movie whose only stream is 404 returns empty array');
    }

    // ------------------------------------------------------------------
    section('8. Missing TV parameters and invalid inputs');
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
    {
        const calls = makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900109'),
                handler: () => jsonResponse(200, { name: 'No Episode Show', first_air_date: '2020-01-01' })
            }
        ]);
        const missing = await getStreams('900109', 'tv');
        const missingEmpty = await getStreams('900109', 'tv', '', '');
        assert(missing.length === 0 && missingEmpty.length === 0, 'missing season/episode returns empty array');
        assert(calls.length === 0, 'no network request when TV season/episode is missing');
    }

    // ------------------------------------------------------------------
    section('9. Caching and concurrent request dedupe');
    {
        let tmdbCalls = 0;
        let searchCalls = 0;
        let postCalls = 0;
        let probeCalls = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/tv/900110'),
                handler: async () => {
                    tmdbCalls++;
                    await new Promise(resolve => setTimeout(resolve, 30));
                    return jsonResponse(200, { name: 'Cached Show', first_air_date: '2018-01-01' });
                }
            },
            {
                match: u => u.includes('searchTerm=Cached%20Show'),
                handler: async () => {
                    searchCalls++;
                    return jsonResponse(200, {
                        posts: [{ id: 8010, name: 'Cached Show', title: 'Cached Show (TV Series 2018-)', year: '2018', type: 'series' }]
                    });
                }
            },
            {
                match: u => u.includes('/api/posts/8010'),
                handler: async () => {
                    postCalls++;
                    await new Promise(resolve => setTimeout(resolve, 30));
                    return jsonResponse(200, {
                        id: 8010, name: 'Cached Show', title: 'Cached Show (TV Series 2018-)', year: '2018', type: 'series',
                        content: [
                            {
                                seasonName: 'Season 1',
                                episodes: [
                                    { title: 'Cached Show S1E1', link: 'http://ftp8.circleftp.net/FILE/Cached.Show.S01E01.mkv' },
                                    { title: 'Cached Show S1E2', link: 'http://ftp8.circleftp.net/FILE/Cached.Show.S01E02.mkv' }
                                ]
                            }
                        ]
                    });
                }
            },
            {
                match: u => u.startsWith('http://ftp8.circleftp.net/'),
                handler: () => {
                    probeCalls++;
                    return probeResponse(206);
                }
            }
        ]);

        const first = await Promise.all([getStreams('900110', 'tv', 1, 1), getStreams('900110', 'tv', 1, 1)]);
        assert(tmdbCalls === 1, `concurrent calls share the TMDB lookup (${tmdbCalls} call)`);
        assert(searchCalls === 1, `concurrent calls share the Circle search (${searchCalls} call)`);
        assert(postCalls === 1, `concurrent calls share the post payload (${postCalls} call)`);
        assert(probeCalls === 1, `concurrent calls share the stream probe (${probeCalls} call)`);
        assert(first[0].length === 1 && first[1].length === 1, 'both concurrent callers got streams');

        const second = await getStreams('900110', 'tv', 1, 2);
        assert(second.length === 1 && second[0].url.endsWith('Cached.Show.S01E02.mkv'), 'next episode resolved from cached post payload');
        assert(tmdbCalls === 1 && searchCalls === 1 && postCalls === 1, 'no metadata/search/post calls repeated for cached show/episode');

        const third = await getStreams('900110', 'tv', 1, 1);
        assert(third.length === 1 && probeCalls <= 3, 'cached episode reuses probe result');
    }

    // ------------------------------------------------------------------
    section('10. Non-retryable invalid JSON does not retry');
    {
        let attempts = 0;
        makeMockRouter([
            {
                match: u => u.includes('api.themoviedb.org/3/movie/900111'),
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
        const streams = await getStreams('900111', 'movie');
        assert(attempts === 1, 'invalid JSON is not retried');
        assert(streams.length === 0, 'returns empty array on invalid JSON');
    }
}

async function liveTests() {
    global.fetch = realFetch;

    section('11. Live: Fight Club (movie 550)');
    {
        const streams = await getStreams('550', 'movie');
        assert(streams.length > 0, `found ${streams.length} stream(s)`);
        assert(streams.every(s => s.name === 'Circle Network' && /^http:\/\//.test(s.url)), 'stream URLs are Circle HTTP file links');
        console.log('   ', JSON.stringify(streams.map(s => ({ title: s.title, quality: s.quality, url: s.url }))));
    }

    section('12. Live: Panchayat S1E1 (tv 101352)');
    {
        const streams = await getStreams('101352', 'tv', 1, 1);
        assert(streams.length > 0, `found ${streams.length} stream(s)`);
        assert(streams[0].quality === '1080p', `top quality is 1080p (got ${streams[0] && streams[0].quality})`);
        assert(/Panchayat/i.test(decodeURIComponent(streams[0].url)), 'stream URL is a Panchayat episode file');
        console.log('   ', JSON.stringify(streams.map(s => ({ title: s.title, quality: s.quality, url: s.url }))));
    }

    section('13. Live: Game of Thrones S8E6 (tv 1399)');
    {
        const streams = await getStreams('1399', 'tv', 8, 6);
        assert(streams.length > 0, `found ${streams.length} stream(s)`);
        assert(streams.every(s => s.quality === '1080p'), 'all returned streams are 1080p');
        console.log('   ', JSON.stringify(streams.map(s => ({ title: s.title, quality: s.quality, url: s.url }))));
    }

    section('14. Live: missing episode (Game of Thrones S9E1)');
    {
        const streams = await getStreams('1399', 'tv', 9, 1);
        assert(streams.length === 0, 'returns no streams for an episode that does not exist');
    }

    section('15. Live: unknown TMDB ID');
    {
        const streams = await getStreams('99999999', 'movie');
        assert(streams.length === 0, 'returns no streams for an unknown TMDB ID');
    }
}

async function main() {
    const offline = process.argv.includes('--offline');

    console.log(`Circle Network provider tests (${offline ? 'offline' : 'offline + live'})`);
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
