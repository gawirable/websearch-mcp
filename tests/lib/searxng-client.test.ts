import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SearxngClient, SearxngError } from '../../src/lib/searxng-client.js';

describe('searxng-client', () => {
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
    websiteWeightConfigPath: undefined
  };

  let client: SearxngClient;

  beforeEach(() => {
    client = new SearxngClient(mockConfig);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns parsed search results', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        results: [
          { title: 'Test Title', url: 'https://example.com', content: 'Test snippet', engine: 'google' }
        ],
        suggestions: ['test query']
      })
    });
    vi.stubGlobal('fetch', mockFetch);

    const response = await client.search('test query');
    expect(response.results).toHaveLength(1);
    expect(response.results[0]).toMatchObject({
      title: 'Test Title',
      url: 'https://example.com',
      snippet: 'Test snippet',
      source_engine: 'google'
    });
    expect(response.total_results).toBe(1);
  });

  it('throws ERR_SEARCH_TIMEOUT on AbortError', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new DOMException('Timeout', 'AbortError'));
    vi.stubGlobal('fetch', mockFetch);

    await expect(client.search('test')).rejects.toBeInstanceOf(SearxngError);
    await expect(client.search('test')).rejects.toMatchObject({
      code: 'ERR_SEARCH_TIMEOUT',
      message: expect.stringContaining('timed out')
    });
  });

  it('throws ERR_SEARXNG_DOWN on connection refused', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new TypeError('fetch failed: connect ECONNREFUSED 127.0.0.1:8080'));
    vi.stubGlobal('fetch', mockFetch);

    await expect(client.search('test')).rejects.toBeInstanceOf(SearxngError);
    await expect(client.search('test')).rejects.toMatchObject({
      code: 'ERR_SEARXNG_DOWN',
      message: expect.stringContaining('unavailable')
    });
  });

  it('throws ERR_SEARXNG_ERROR on HTTP 500', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error'
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(client.search('test')).rejects.toMatchObject({
      code: 'ERR_SEARXNG_ERROR',
      message: expect.stringContaining('500')
    });
  });

  it('throws ERR_SEARXNG_UNAVAILABLE on HTTP 503', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable'
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(client.search('test')).rejects.toMatchObject({
      code: 'ERR_SEARXNG_UNAVAILABLE',
      message: expect.stringContaining('503')
    });
  });

  it('throws ERR_SEARXNG_RATE_LIMITED on HTTP 429', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests'
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(client.search('test')).rejects.toMatchObject({
      code: 'ERR_SEARXNG_RATE_LIMITED',
      message: expect.stringContaining('429')
    });
  });

  it('passes category and language parameters', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [], suggestions: [] })
    });
    vi.stubGlobal('fetch', mockFetch);

    await client.search('test', { category: 'news', language: 'en', page: 2 });

    const callUrl = mockFetch.mock.calls[0][0] as string;
    expect(callUrl).toContain('categories=news');
    expect(callUrl).toContain('language=en');
    expect(callUrl).toContain('pageno=2');
  });

  it('returns empty array for autocomplete on error', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new Error('Network error'));
    vi.stubGlobal('fetch', mockFetch);

    const suggestions = await client.autocomplete('test');
    expect(suggestions).toEqual([]);
  });

  it('parses autocomplete /autocompleter response format', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ['test', ['test tutorial', 'test examples']]
    });
    vi.stubGlobal('fetch', mockFetch);

    const suggestions = await client.autocomplete('test');
    expect(suggestions).toEqual(['test tutorial', 'test examples']);
  });

  it('returns empty array for malformed autocomplete response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: ['suggestion 1'] })
    });
    vi.stubGlobal('fetch', mockFetch);

    const suggestions = await client.autocomplete('test');
    expect(suggestions).toEqual([]);
  });

  it('uses POST to /autocompleter endpoint', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ['test', []]
    });
    vi.stubGlobal('fetch', mockFetch);

    await client.autocomplete('test');
    const callArgs = mockFetch.mock.calls[0];
    expect(callArgs[0]).toBe('http://localhost:8080/autocompleter');
    expect(callArgs[1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
  });

  it('returns empty array for autocomplete HTTP error', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500
    });
    vi.stubGlobal('fetch', mockFetch);

    const suggestions = await client.autocomplete('test');
    expect(suggestions).toEqual([]);
  });

  describe('checkHealth', () => {
    it('returns ok=true on HTTP 200', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', mockFetch);

      const health = await client.checkHealth();
      expect(health.ok).toBe(true);
      expect(health.status).toBe(200);
    });

    it('returns ok=false on HTTP error', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
      vi.stubGlobal('fetch', mockFetch);

      const health = await client.checkHealth();
      expect(health.ok).toBe(false);
      expect(health.status).toBe(503);
      expect(health.error).toContain('503');
    });

    it('returns ok=false on network error', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
      vi.stubGlobal('fetch', mockFetch);

      const health = await client.checkHealth();
      expect(health.ok).toBe(false);
      expect(health.error).toContain('Unable to reach');
    });
  });

  describe('retry logic', () => {
    it('retries search on ERR_SEARXNG_DOWN and succeeds on second attempt', async () => {
      const mockFetch = vi.fn()
        .mockRejectedValueOnce(new TypeError('fetch failed: connect ECONNREFUSED'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            results: [{ title: 'Retry', url: 'https://retry.com', content: 'ok', engine: 'google' }],
            suggestions: []
          })
        });
      vi.stubGlobal('fetch', mockFetch);

      const response = await client.search('test');
      expect(response.results).toHaveLength(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('retries search on ERR_SEARXNG_UNAVAILABLE and succeeds on third attempt', async () => {
      const mockFetch = vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable' })
        .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable' })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            results: [{ title: 'Retry', url: 'https://retry.com', content: 'ok', engine: 'google' }],
            suggestions: []
          })
        });
      vi.stubGlobal('fetch', mockFetch);

      const response = await client.search('test');
      expect(response.results).toHaveLength(1);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('retries search on ERR_SEARCH_TIMEOUT and succeeds on second attempt', async () => {
      const mockFetch = vi.fn()
        .mockRejectedValueOnce(new DOMException('Timeout', 'AbortError'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            results: [{ title: 'Retry', url: 'https://retry.com', content: 'ok', engine: 'google' }],
            suggestions: []
          })
        });
      vi.stubGlobal('fetch', mockFetch);

      const response = await client.search('test');
      expect(response.results).toHaveLength(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('does NOT retry on ERR_SEARXNG_RATE_LIMITED', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests'
      });
      vi.stubGlobal('fetch', mockFetch);

      await expect(client.search('test')).rejects.toMatchObject({
        code: 'ERR_SEARXNG_RATE_LIMITED'
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('does NOT retry on ERR_SEARXNG_ERROR (HTTP 500)', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error'
      });
      vi.stubGlobal('fetch', mockFetch);

      await expect(client.search('test')).rejects.toMatchObject({
        code: 'ERR_SEARXNG_ERROR'
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('exhausts retries and throws final error', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new TypeError('fetch failed: connect ECONNREFUSED'));
      vi.stubGlobal('fetch', mockFetch);
      const shortRetryConfig = { ...mockConfig, searxngMaxRetries: 2, searxngRetryDelayMs: 10 };
      const shortClient = new SearxngClient(shortRetryConfig);

      await expect(shortClient.search('test')).rejects.toBeInstanceOf(SearxngError);
      await expect(shortClient.search('test')).rejects.toMatchObject({
        code: 'ERR_SEARXNG_DOWN'
      });
      // 1 initial + 2 retries = 3 calls per invocation; 2 invocations = 6
      expect(mockFetch).toHaveBeenCalledTimes(6);
    });

    it('retries autocomplete on network error and succeeds', async () => {
      const mockFetch = vi.fn()
        .mockRejectedValueOnce(new Error('Network error'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ['test', ['tutorial']]
        });
      vi.stubGlobal('fetch', mockFetch);

      const result = await client.autocomplete('test');
      expect(result).toEqual(['tutorial']);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });
});
