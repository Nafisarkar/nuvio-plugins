/**
 * Circle Network Provider
 * Main entry point.
 */

import { extractStreams } from './extractor.js';
import log from './log.js';

/**
 * Main function called by Nuvio
 * @param {string} tmdbId - TMDB ID of the media
 * @param {string} mediaType - 'movie' or 'tv'
 * @param {number} season - Season number (for TV)
 * @param {number} episode - Episode number (for TV)
 * @returns {Promise<Array>} - List of streams
 */
async function getStreams(tmdbId, mediaType, season, episode) {
    try {
        if (tmdbId === null || tmdbId === undefined || String(tmdbId).trim() === '') {
            log('warn', 'Missing TMDB ID');
            return [];
        }

        const isTv = String(mediaType || '').toLowerCase() === 'tv';

        if (!isTv) {
            log(`Request: movie ${tmdbId}`);
        } else if (season !== undefined && season !== null && season !== '' && episode !== undefined && episode !== null && episode !== '') {
            log(`Request: tv ${tmdbId}: S${season}E${episode}`);
        } else {
            log(`Request: tv ${tmdbId} (missing season/episode)`);
        }

        const streams = await extractStreams(tmdbId, mediaType, season, episode);

        if (!Array.isArray(streams)) {
            return [];
        }

        log(`Returning ${streams.length} stream(s)`);
        return streams;
    } catch (error) {
        log('error', `Unexpected error: ${error && error.message ? error.message : error}`);
        return [];
    }
}

module.exports = { getStreams };
