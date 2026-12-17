/**
 * DFLIX Provider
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
        if (!tmdbId) {
            log('warn', 'Missing TMDB ID');
            return [];
        }

        if (mediaType === 'movie') {
            log(`Request: ${mediaType} ${tmdbId}`);
        } else {
            log(`Request: ${mediaType} ${tmdbId}: S${season}E${episode}`);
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
