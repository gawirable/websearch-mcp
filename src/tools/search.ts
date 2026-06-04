import type { AppConfig } from '../lib/config.js';
import { SearxngClient, SearxngError } from '../lib/searxng-client.js';
import { createTrustFilter } from '../lib/trust-filter.js';

export interface SearchInternetInput {
  query: string;
  category?: string;
  max_results?: number;
  mode?: string;
  language?: string;
}

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source_engine: string;
  score?: number;
  [key: string]: unknown;
}

export interface SearchInternetOutput {
  results: SearchResultItem[];
  total_results: number;
  search_time_ms: number;
}

export class SearchValidationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'SearchValidationError';
  }
}

const VALID_CATEGORIES = ['general', 'news', 'science', 'images'];
const VALID_MODES = ['speed', 'balanced', 'quality'];

export function createSearchTool(config: AppConfig) {
  const client = new SearxngClient(config);
  const trustFilter = createTrustFilter(config.websiteWeightConfigPath);

  return async (input: SearchInternetInput): Promise<SearchInternetOutput> => {
    const startTime = Date.now();

    // Validate query
    if (!input.query || input.query.trim().length === 0) {
      throw new SearchValidationError('ERR_INVALID_QUERY', 'Query must be a non-empty string');
    }

    // Validate max_results
    const maxResults = input.max_results ?? 10;
    if (maxResults < 1 || maxResults > 50) {
      throw new SearchValidationError('ERR_INVALID_MAX_RESULTS', 'max_results must be between 1 and 50');
    }

    // Validate mode
    const mode = input.mode ?? 'balanced';
    if (!VALID_MODES.includes(mode)) {
      throw new SearchValidationError('ERR_INVALID_MODE', `mode must be one of: ${VALID_MODES.join(', ')}`);
    }

    // Category fallback to 'general' if invalid
    let category = input.category ?? 'general';
    if (!VALID_CATEGORIES.includes(category)) {
      category = 'general';
    }

    // Mode determines depth:
    // - speed: 1 page, fewer results per page
    // - balanced: 1 page, standard results
    // - quality: 3 pages, more results with dedup across pages
    const pageCount = mode === 'speed' ? 1 : mode === 'quality' ? 3 : 1;
    const perPage = mode === 'speed' ? Math.min(maxResults, 5) : maxResults;

    const allResults: SearchResultItem[] = [];

    for (let page = 1; page <= pageCount; page++) {
      // Small delay between pages to avoid SearxNG rate limiting
      if (page > 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      try {
        const response = await client.search(input.query, {
          category,
          maxResults: perPage,
          language: input.language,
          page
        });
        allResults.push(...response.results);
      } catch (err) {
        if (err instanceof SearxngError) {
          throw err;
        }
        throw new SearxngError('ERR_SEARCH_FAILED', `Search failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Deduplicate by exact URL
    const seenUrls = new Set<string>();
    const deduplicated = allResults.filter((r) => {
      const normalizedUrl = r.url.trim();
      if (seenUrls.has(normalizedUrl)) return false;
      seenUrls.add(normalizedUrl);
      return true;
    });

    // Same-domain limit (max 2 per hostname, ignoring www prefix)
    const domainCounts = new Map<string, number>();
    const limited = deduplicated.filter((r) => {
      try {
        const hostname = new URL(r.url).hostname.replace(/^www\./, '');
        const count = domainCounts.get(hostname) ?? 0;
        if (count >= 2) return false;
        domainCounts.set(hostname, count + 1);
        return true;
      } catch {
        // Invalid URL: keep the result (shouldn't happen from SearxNG)
        return true;
      }
    });

    // Apply trust filtering (score + filter/reorder by domain trust weights)
    const filtered = trustFilter.filter(limited) as SearchResultItem[];

    // Limit to max_results
    const finalResults = filtered.slice(0, maxResults);

    return {
      results: finalResults,
      total_results: finalResults.length,
      search_time_ms: Date.now() - startTime
    };
  };
}
