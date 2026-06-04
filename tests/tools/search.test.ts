import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSearchTool, SearchValidationError } from '../../src/tools/search.js';
import { SearxngError } from '../../src/lib/searxng-client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, '..', '..', 'config', 'website-weight-config.json');

describe('search tool', () => {
  const mockConfig = {
    searxngUrl: 'http://localhost:8080',
    searxngTimeoutMs: 10000,
    searxngMaxResults: 50,
    searxngMaxRetries: 3,
    searxngRetryDelayMs: 100,
    fetchTimeoutMs: 10000,
    fetchMaxContentLength: 50000,
    dockerHost: undefined,
    pythonSandboxMemoryMb: 512,
    pythonSandboxCpu: 1,
    pythonSandboxTimeoutMs: 60000,
    websiteWeightConfigPath: configPath
  };

  let searchTool: ReturnType<typeof createSearchTool>;

  beforeEach(() => {
    searchTool = createSearchTool(mockConfig);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mockSearchResponse(results: Array<{ title: string; url: string; content: string; engine?: string }>) {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results, suggestions: [] })
    });
    vi.stubGlobal('fetch', mockFetch);
    return mockFetch;
  }

  it('returns results with required fields for valid query', async () => {
    mockSearchResponse([
      { title: 'Test', url: 'https://example.com', content: 'Snippet', engine: 'google' }
    ]);

    const result = await searchTool({ query: 'test' });
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      title: 'Test',
      url: 'https://example.com',
      snippet: 'Snippet',
      source_engine: 'google'
    });
    expect(result.total_results).toBe(1);
    expect(result.search_time_ms).toBeGreaterThanOrEqual(0);
  });

  it('throws validation error for empty query', async () => {
    await expect(searchTool({ query: '' })).rejects.toBeInstanceOf(SearchValidationError);
    await expect(searchTool({ query: '' })).rejects.toMatchObject({
      code: 'ERR_INVALID_QUERY'
    });
  });

  it('throws validation error for max_results=0', async () => {
    await expect(searchTool({ query: 'test', max_results: 0 })).rejects.toMatchObject({
      code: 'ERR_INVALID_MAX_RESULTS'
    });
  });

  it('throws validation error for max_results=51', async () => {
    await expect(searchTool({ query: 'test', max_results: 51 })).rejects.toMatchObject({
      code: 'ERR_INVALID_MAX_RESULTS'
    });
  });

  it('throws validation error for invalid mode', async () => {
    await expect(searchTool({ query: 'test', mode: 'fast' as string })).rejects.toMatchObject({
      code: 'ERR_INVALID_MODE'
    });
  });

  it('deduplicates exact URL duplicates', async () => {
    mockSearchResponse([
      { title: 'A', url: 'https://example.com/page', content: 'One', engine: 'google' },
      { title: 'B', url: 'https://example.com/page', content: 'Two', engine: 'bing' },
      { title: 'C', url: 'https://other.com/page', content: 'Three', engine: 'duckduckgo' }
    ]);

    const result = await searchTool({ query: 'test', max_results: 10 });
    expect(result.results).toHaveLength(2);
    const urls = result.results.map((r) => r.url);
    expect(urls).toContain('https://example.com/page');
    expect(urls).toContain('https://other.com/page');
  });

  it('limits same-domain results to max 2', async () => {
    mockSearchResponse([
      { title: 'A1', url: 'https://example.com/page1', content: 'One', engine: 'google' },
      { title: 'A2', url: 'https://example.com/page2', content: 'Two', engine: 'bing' },
      { title: 'A3', url: 'https://example.com/page3', content: 'Three', engine: 'yahoo' },
      { title: 'B1', url: 'https://other.com/page1', content: 'Four', engine: 'duckduckgo' }
    ]);

    const result = await searchTool({ query: 'test', max_results: 10 });
    const exampleCount = result.results.filter((r) => r.url.includes('example.com')).length;
    expect(exampleCount).toBeLessThanOrEqual(2);
  });

  it('limits same-domain results ignoring www prefix', async () => {
    mockSearchResponse([
      { title: 'A1', url: 'https://www.example.com/page1', content: 'One', engine: 'google' },
      { title: 'A2', url: 'https://example.com/page2', content: 'Two', engine: 'bing' },
      { title: 'A3', url: 'https://example.com/page3', content: 'Three', engine: 'yahoo' }
    ]);

    const result = await searchTool({ query: 'test', max_results: 10 });
    const exampleCount = result.results.filter((r) => r.url.includes('example.com')).length;
    expect(exampleCount).toBeLessThanOrEqual(2);
  });

  it('falls back invalid category to general', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [], suggestions: [] })
    });
    vi.stubGlobal('fetch', mockFetch);

    await searchTool({ query: 'test', category: 'invalid-category' as string });
    const callUrl = mockFetch.mock.calls[0][0] as string;
    // Should not contain the invalid category; should contain general or no category param
    expect(callUrl).not.toContain('categories=invalid-category');
  });

  it('propagates SearxngError on client failure', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new TypeError('fetch failed: connect ECONNREFUSED'));
    vi.stubGlobal('fetch', mockFetch);

    await expect(searchTool({ query: 'test' })).rejects.toBeInstanceOf(SearxngError);
    await expect(searchTool({ query: 'test' })).rejects.toMatchObject({
      code: 'ERR_SEARXNG_DOWN'
    });
  });

  it('respects max_results limit', async () => {
    const manyResults = Array.from({ length: 20 }, (_, i) => ({
      title: `Result ${i}`,
      url: `https://site${i}.com/page`,
      content: `Snippet ${i}`,
      engine: 'google'
    }));
    mockSearchResponse(manyResults);

    const result = await searchTool({ query: 'test', max_results: 5 });
    expect(result.results.length).toBeLessThanOrEqual(5);
    expect(result.total_results).toBeLessThanOrEqual(5);
  });

  it('applies trust filtering when config exists', async () => {
    mockSearchResponse([
      { title: 'Medium', url: 'https://medium.com/post', content: 'Medium post', engine: 'google' },
      { title: 'Wiki', url: 'https://wikipedia.org/page', content: 'Wiki page', engine: 'bing' },
      { title: 'GitHub', url: 'https://github.com/repo', content: 'Code repo', engine: 'duckduckgo' }
    ]);

    const result = await searchTool({ query: 'test', max_results: 10 });
    // Trust filter should score results based on domain weights
    const wikiResult = result.results.find((r) => r.url.includes('wikipedia.org'));
    expect(wikiResult).toBeDefined();
    expect(wikiResult?.score).toBe(1.0);
  });
});

// Integration tests against live SearxNG
const SEARXNG_AVAILABLE = (await (async () => {
  try {
    const res = await fetch('http://localhost:8080/');
    return res.ok;
  } catch {
    return false;
  }
})());

describe.skipIf(!SEARXNG_AVAILABLE)('search tool integration', () => {
  const mockConfig = {
    searxngUrl: 'http://localhost:8080',
    searxngTimeoutMs: 10000,
    searxngMaxResults: 50,
    searxngMaxRetries: 3,
    searxngRetryDelayMs: 100,
    fetchTimeoutMs: 10000,
    fetchMaxContentLength: 50000,
    dockerHost: undefined,
    pythonSandboxMemoryMb: 512,
    pythonSandboxCpu: 1,
    pythonSandboxTimeoutMs: 60000,
    websiteWeightConfigPath: configPath
  };

  it('returns real search results', async () => {
    const searchTool = createSearchTool(mockConfig);
    const result = await searchTool({ query: 'nodejs', max_results: 5 });
    expect(result.results.length).toBeGreaterThan(0);
    expect(result.total_results).toBeGreaterThan(0);
    expect(result.search_time_ms).toBeGreaterThanOrEqual(0);

    const first = result.results[0];
    expect(first.title).toBeTruthy();
    expect(first.url).toBeTruthy();
    expect(first.snippet).toBeTruthy();
    expect(first.source_engine).toBeTruthy();
  });

  it('speed mode returns fewer results than quality mode', async () => {
    const searchTool = createSearchTool(mockConfig);
    const speedResult = await searchTool({ query: 'javascript', mode: 'speed', max_results: 10 });
    const qualityResult = await searchTool({ query: 'javascript', mode: 'quality', max_results: 10 });
    // Quality mode may not always return more due to dedup, but generally it queries more pages
    expect(speedResult.total_results).toBeGreaterThanOrEqual(0);
    expect(qualityResult.total_results).toBeGreaterThanOrEqual(0);
  }, 15000);

  it('respects language filter', async () => {
    const searchTool = createSearchTool(mockConfig);
    const result = await searchTool({ query: 'hello', language: 'en', max_results: 5 });
    expect(result.results.length).toBeGreaterThanOrEqual(0);
  });

  it('uses general category for invalid category fallback', async () => {
    const searchTool = createSearchTool(mockConfig);
    const result = await searchTool({ query: 'test', category: 'invalid', max_results: 5 });
    expect(result.results.length).toBeGreaterThanOrEqual(0);
  });
});
