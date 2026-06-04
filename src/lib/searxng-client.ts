import type { AppConfig } from './config.js';

export interface SearxngSearchResult {
  title: string;
  url: string;
  snippet: string;
  source_engine: string;
  score?: number;
  [key: string]: unknown;
}

export interface SearxngSearchResponse {
  results: SearxngSearchResult[];
  suggestions: string[];
  total_results: number;
  search_time_ms: number;
}

export class SearxngError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'SearxngError';
  }
}

/** Determine if an error code is eligible for retry */
function isRetryableErrorCode(code: string): boolean {
  return code === 'ERR_SEARXNG_DOWN' || code === 'ERR_SEARXNG_UNAVAILABLE' || code === 'ERR_SEARCH_TIMEOUT';
}

/** Sleep for a given number of milliseconds */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SearxngClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;

  constructor(config: AppConfig) {
    this.baseUrl = config.searxngUrl;
    this.timeoutMs = config.searxngTimeoutMs;
    this.maxRetries = config.searxngMaxRetries;
    this.retryDelayMs = config.searxngRetryDelayMs;
  }

  /**
   * Check whether SearxNG is reachable.
   * Returns ok=true with status code on success, ok=false with error message on failure.
   */
  async checkHealth(): Promise<{ ok: boolean; status?: number; error?: string }> {
    const url = `${this.baseUrl}/healthz`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (response.ok) {
        return { ok: true, status: response.status };
      }
      return { ok: false, status: response.status, error: `SearxNG returned HTTP ${response.status}` };
    } catch (error) {
      clearTimeout(timeoutId);
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `Unable to reach SearxNG: ${message}` };
    }
  }

  /** Execute an operation with exponential backoff retry */
  private async withRetry<T>(operation: () => Promise<T>, operationName: string): Promise<T> {
    let lastError: SearxngError | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (error instanceof SearxngError && isRetryableErrorCode(error.code)) {
          lastError = error;
          if (attempt < this.maxRetries) {
            const delay = this.retryDelayMs * Math.pow(2, attempt);
            console.error(`[SearxNG] ${operationName} failed (${error.code}), retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries})...`);
            await sleep(delay);
            continue;
          }
        }
        // Non-retryable error: propagate immediately
        throw error;
      }
    }

    // Exhausted all retries
    throw lastError ?? new SearxngError('ERR_SEARXNG_DOWN', `${operationName} failed after ${this.maxRetries} retries`);
  }

  async search(
    query: string,
    options?: {
      category?: string;
      maxResults?: number;
      language?: string;
      page?: number;
    }
  ): Promise<SearxngSearchResponse> {
    return this.withRetry(async () => this.doSearch(query, options), 'search');
  }

  private async doSearch(
    query: string,
    options?: {
      category?: string;
      maxResults?: number;
      language?: string;
      page?: number;
    }
  ): Promise<SearxngSearchResponse> {
    const params = new URLSearchParams();
    params.set('q', query);
    params.set('format', 'json');
    if (options?.category) params.set('categories', options.category);
    if (options?.language) params.set('language', options.language);
    if (options?.page) params.set('pageno', String(options.page));

    const url = `${this.baseUrl}/search?${params.toString()}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        if (response.status === 500) {
          throw new SearxngError('ERR_SEARXNG_ERROR', `SearxNG returned HTTP ${response.status}: Internal Server Error`);
        }
        if (response.status === 503) {
          throw new SearxngError('ERR_SEARXNG_UNAVAILABLE', `SearxNG returned HTTP ${response.status}: Service Unavailable`);
        }
        if (response.status === 429) {
          throw new SearxngError('ERR_SEARXNG_RATE_LIMITED', `SearxNG returned HTTP ${response.status}: Rate Limited`);
        }
        throw new SearxngError('ERR_SEARXNG_ERROR', `SearxNG returned HTTP ${response.status}: ${response.statusText}`);
      }

      const data = (await response.json()) as {
        results?: Array<{
          title?: string;
          url?: string;
          content?: string;
          engine?: string;
          score?: number;
        }>;
        suggestions?: string[];
      };

      const results: SearxngSearchResult[] =
        data.results?.map((r) => ({
          title: r.title ?? '',
          url: r.url ?? '',
          snippet: r.content ?? '',
          source_engine: r.engine ?? 'unknown',
          score: r.score
        })) ?? [];

      return {
        results,
        suggestions: data.suggestions ?? [],
        total_results: results.length,
        search_time_ms: 0
      };
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof SearxngError) {
        throw error;
      }

      // Handle timeout
      if (error instanceof Error && error.name === 'AbortError') {
        throw new SearxngError('ERR_SEARCH_TIMEOUT', `Search request timed out after ${this.timeoutMs}ms`);
      }

      // Handle connection refused / network errors
      if (error instanceof Error) {
        const msg = error.message.toLowerCase();
        if (
          msg.includes('econnrefused') ||
          msg.includes('connection refused') ||
          msg.includes('fetch failed') ||
          msg.includes('unable to connect')
        ) {
          throw new SearxngError('ERR_SEARXNG_DOWN', 'SearxNG is unavailable. Please check that the SearxNG service is running.');
        }
      }

      throw new SearxngError('ERR_SEARCH_FAILED', `Search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async autocomplete(query: string): Promise<string[]> {
    try {
      return await this.withRetry(async () => this.doAutocomplete(query), 'autocomplete');
    } catch {
      // After all retries exhausted, return empty array so caller can use fallback
      return [];
    }
  }

  private async doAutocomplete(query: string): Promise<string[]> {
    const url = `${this.baseUrl}/autocompleter`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ q: query }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        // Treat non-ok responses as retryable / empty result so caller can fall back
        throw new SearxngError('ERR_SEARXNG_UNAVAILABLE', `Autocomplete returned HTTP ${response.status}`);
      }

      const data = (await response.json()) as unknown;
      // SearxNG autocompleter returns [query, [suggestion1, suggestion2, ...]]
      if (Array.isArray(data) && data.length >= 2 && Array.isArray(data[1])) {
        return data[1] as string[];
      }
      return [];
    } catch (error) {
      clearTimeout(timeoutId);
      if (error instanceof SearxngError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new SearxngError('ERR_SEARCH_TIMEOUT', `Autocomplete request timed out after ${this.timeoutMs}ms`);
      }
      throw new SearxngError('ERR_SEARXNG_DOWN', `Autocomplete failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
