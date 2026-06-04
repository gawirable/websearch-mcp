import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSuggestionsTool, SuggestionsValidationError } from '../../src/tools/suggestions.js';

describe('suggestions tool', () => {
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

  let suggestionsTool: ReturnType<typeof createSuggestionsTool>;

  beforeEach(() => {
    suggestionsTool = createSuggestionsTool(mockConfig);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mockAutocompleteResponse(suggestions: string[]) {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ['query', suggestions]
    });
    vi.stubGlobal('fetch', mockFetch);
    return mockFetch;
  }

  it('returns suggestions from searxng for valid query', async () => {
    mockAutocompleteResponse(['python tutorial', 'python examples', 'python documentation']);

    const result = await suggestionsTool({ query: 'python' });
    expect(result.suggestions).toHaveLength(3);
    expect(result.suggestions[0]).toBe('python tutorial');
    expect(result.query).toBe('python');
    expect(result.max_suggestions).toBe(5);
    expect(result.source).toBe('searxng');
  });

  it('returns max 5 suggestions by default', async () => {
    mockAutocompleteResponse([
      'python tutorial',
      'python examples',
      'python documentation',
      'python guide',
      'python best practices',
      'python advanced'
    ]);

    const result = await suggestionsTool({ query: 'python' });
    expect(result.suggestions).toHaveLength(5);
    expect(result.max_suggestions).toBe(5);
  });

  it('returns max_suggestions when explicitly set', async () => {
    mockAutocompleteResponse([
      'python tutorial',
      'python examples',
      'python documentation',
      'python guide',
      'python best practices'
    ]);

    const result = await suggestionsTool({ query: 'python', max_suggestions: 3 });
    expect(result.suggestions).toHaveLength(3);
    expect(result.max_suggestions).toBe(3);
  });

  it('throws validation error for empty query', async () => {
    await expect(suggestionsTool({ query: '' })).rejects.toBeInstanceOf(SuggestionsValidationError);
    await expect(suggestionsTool({ query: '' })).rejects.toMatchObject({
      code: 'ERR_QUERY_TOO_SHORT'
    });
  });

  it('throws validation error for single character query', async () => {
    await expect(suggestionsTool({ query: 'a' })).rejects.toBeInstanceOf(SuggestionsValidationError);
    await expect(suggestionsTool({ query: 'a' })).rejects.toMatchObject({
      code: 'ERR_QUERY_TOO_SHORT'
    });
  });

  it('works correctly with min 2 char query', async () => {
    mockAutocompleteResponse(['js tutorial', 'js examples']);

    const result = await suggestionsTool({ query: 'js' });
    expect(result.suggestions).toHaveLength(2);
    expect(result.query).toBe('js');
    expect(result.source).toBe('searxng');
  });

  it('trims whitespace from query', async () => {
    mockAutocompleteResponse(['python tutorial']);

    const result = await suggestionsTool({ query: '  python  ' });
    expect(result.query).toBe('python');
    expect(result.suggestions).toHaveLength(1);
  });

  it('falls back to simple query expansion when searxng autocomplete is empty', async () => {
    mockAutocompleteResponse([]);

    const result = await suggestionsTool({ query: 'machine learning' });
    expect(result.source).toBe('fallback');
    expect(result.suggestions).toContain('machine learning tutorial');
    expect(result.suggestions).toContain('machine learning examples');
    expect(result.suggestions).toContain('machine learning documentation');
    expect(result.suggestions).toContain('machine learning guide');
    expect(result.suggestions).toContain('machine learning best practices');
  });

  it('falls back when searxng autocomplete endpoint returns 404', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await suggestionsTool({ query: 'docker' });
    expect(result.source).toBe('fallback');
    expect(result.suggestions.length).toBeGreaterThan(0);
  });

  it('falls back when searxng autocomplete endpoint throws network error', async () => {
    const mockFetch = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', mockFetch);

    const result = await suggestionsTool({ query: 'kubernetes' });
    expect(result.source).toBe('fallback');
    expect(result.suggestions.length).toBeGreaterThan(0);
  });

  it('falls back when searxng autocomplete times out', async () => {
    const shortTimeoutConfig = { ...mockConfig, searxngTimeoutMs: 500 };
    const tool = createSuggestionsTool(shortTimeoutConfig);

    const mockFetch = vi.fn().mockImplementation((_url: unknown, options: { signal?: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        const onAbort = () => reject(new Error('AbortError'));
        if (options?.signal) {
          options.signal.addEventListener('abort', onAbort);
        }
        // Keep promise pending so it only rejects when aborted
      });
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await tool({ query: 'terraform' });
    expect(result.source).toBe('fallback');
    expect(result.suggestions.length).toBeGreaterThan(0);
  });

  it('limits fallback suggestions to max_suggestions', async () => {
    mockAutocompleteResponse([]);

    const result = await suggestionsTool({ query: 'rust', max_suggestions: 2 });
    expect(result.source).toBe('fallback');
    expect(result.suggestions).toHaveLength(2);
    expect(result.suggestions[0]).toBe('rust tutorial');
    expect(result.suggestions[1]).toBe('rust examples');
  });

  it('uses POST request to /autocompleter endpoint', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ['python', ['python tutorial']]
    });
    vi.stubGlobal('fetch', mockFetch);

    await suggestionsTool({ query: 'python' });
    const callArgs = mockFetch.mock.calls[0];
    expect(callArgs[0]).toBe('http://localhost:8080/autocompleter');
    expect(callArgs[1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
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

describe.skipIf(!SEARXNG_AVAILABLE)('suggestions tool integration', () => {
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

  it('returns suggestions or fallback for valid query', async () => {
    const tool = createSuggestionsTool(mockConfig);
    const result = await tool({ query: 'nodejs', max_suggestions: 5 });

    // Either searxng suggestions or fallback should be returned
    expect(result.query).toBe('nodejs');
    expect(result.max_suggestions).toBe(5);
    expect(result.suggestions.length).toBeGreaterThan(0);
    expect(result.suggestions.length).toBeLessThanOrEqual(5);
    expect(result.source).toBeOneOf(['searxng', 'fallback']);
  }, 15000);

  it('returns fallback for 2-char query', async () => {
    const tool = createSuggestionsTool(mockConfig);
    const result = await tool({ query: 'js', max_suggestions: 5 });

    expect(result.query).toBe('js');
    expect(result.suggestions.length).toBeGreaterThan(0);
    expect(result.suggestions.length).toBeLessThanOrEqual(5);
  }, 15000);
});
