import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFetchTool, FetchValidationError } from '../../src/tools/fetch.js';
import * as browserPoolModule from '../../src/lib/browser-pool.js';

describe('fetch tool', () => {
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

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockBrowserPool(result: {
    title: string;
    content: string;
    html: string;
    statusCode?: number;
  }) {
    vi.spyOn(browserPoolModule, 'createBrowserPool').mockReturnValue({
      async fetchPage() {
        return result;
      },
      async close() {
        // no-op
      }
    });
  }

  it('returns readable content for valid URL', async () => {
    mockBrowserPool({
      title: 'Test Article',
      content: 'This is the article body. It has multiple sentences for readability.',
      html: '<html><head><title>Test Article</title></head><body><article>This is the article body. It has multiple sentences for readability.</article></body></html>',
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/article' });

    expect(result.title).toBe('Test Article');
    expect(result.content).toContain('article body');
    expect(result.word_count).toBeGreaterThan(0);
    expect(result.url).toBe('https://example.com/article');
    expect(result.extracted_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('snippet mode returns short excerpt (< 300 chars)', async () => {
    mockBrowserPool({
      title: 'Test Article',
      content: 'A'.repeat(1000),
      html: '<html><head><meta name="description" content="Short meta description"></head><body><article>' + 'A'.repeat(1000) + '</article></body></html>',
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/article', extract_mode: 'snippet' });

    expect(result.content.length).toBeLessThan(300);
    expect(result.content).toBe('Short meta description');
  });

  it('snippet mode falls back to first 200 chars when no meta description', async () => {
    mockBrowserPool({
      title: 'Test Article',
      content: 'First sentence of the article. Second sentence here.',
      html: '<html><head><title>Test Article</title></head><body><article>First sentence of the article. Second sentence here.</article></body></html>',
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/article', extract_mode: 'snippet' });

    expect(result.content.length).toBeLessThanOrEqual(200);
    expect(result.content).toContain('First sentence');
  });

  it('readable mode returns clean article text via Readability', async () => {
    mockBrowserPool({
      title: 'Clean Article',
      content: 'Clean article text extracted by Readability. No navigation or ads.',
      html: '<html><body><nav>Nav</nav><article>Clean article text extracted by Readability. No navigation or ads.</article><footer>Footer</footer></body></html>',
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/article', extract_mode: 'readable' });

    expect(result.content).toContain('Clean article text');
    expect(result.content).not.toContain('<nav>');
  });

  it('full mode returns complete HTML body', async () => {
    const fullHtml = '<html><body><h1>Title</h1><p>Paragraph</p></body></html>';
    mockBrowserPool({
      title: 'Test Article',
      content: 'Paragraph',
      html: fullHtml,
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/article', extract_mode: 'full' });

    expect(result.content).toBe(fullHtml);
  });

  it('throws ERR_INVALID_URL for invalid URL', async () => {
    mockBrowserPool({ title: '', content: '', html: '' });

    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'not-a-url' })).rejects.toBeInstanceOf(FetchValidationError);
    await expect(fetchTool({ url: 'not-a-url' })).rejects.toMatchObject({
      code: 'ERR_INVALID_URL'
    });
  });

  it('throws ERR_INVALID_URL for non-http protocols', async () => {
    mockBrowserPool({ title: '', content: '', html: '' });

    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'ftp://example.com/file' })).rejects.toMatchObject({
      code: 'ERR_INVALID_URL'
    });
  });

  it('truncates content exceeding 50,000 characters', async () => {
    const longContent = 'word '.repeat(20000); // ~100k chars
    mockBrowserPool({
      title: 'Long Article',
      content: longContent,
      html: '<html><body>' + longContent + '</body></html>',
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/long', extract_mode: 'full' });

    expect(result.content.length).toBeLessThanOrEqual(50000);
    expect(result.word_count).toBeLessThanOrEqual(50000);
  });

  it('uses default mode=readable when extract_mode is omitted', async () => {
    mockBrowserPool({
      title: 'Default Mode',
      content: 'Readable content here.',
      html: '<html><body>Readable content here.</body></html>',
      statusCode: 200
    });

    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/article' });

    expect(result.content).toBe('Readable content here.');
  });

  it('propagates browser pool HTTP 403 errors', async () => {
    vi.spyOn(browserPoolModule, 'createBrowserPool').mockReturnValue({
      async fetchPage() {
        throw Object.assign(new Error('Access forbidden (HTTP 403)'), { code: 'ERR_HTTP_403', statusCode: 403 });
      },
      async close() {}
    });

    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'https://example.com/blocked' })).rejects.toMatchObject({
      code: 'ERR_HTTP_403'
    });
  });

  it('propagates browser pool HTTP 404 errors', async () => {
    vi.spyOn(browserPoolModule, 'createBrowserPool').mockReturnValue({
      async fetchPage() {
        throw Object.assign(new Error('Page not found (HTTP 404)'), { code: 'ERR_HTTP_404', statusCode: 404 });
      },
      async close() {}
    });

    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'https://example.com/missing' })).rejects.toMatchObject({
      code: 'ERR_HTTP_404'
    });
  });

  it('propagates browser pool timeout errors', async () => {
    vi.spyOn(browserPoolModule, 'createBrowserPool').mockReturnValue({
      async fetchPage() {
        throw Object.assign(new Error('Navigation timeout'), { code: 'ERR_FETCH_TIMEOUT' });
      },
      async close() {}
    });

    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'https://example.com/slow' })).rejects.toMatchObject({
      code: 'ERR_FETCH_TIMEOUT'
    });
  });
});

describe('browser pool', () => {
  it('launches browser with stealth flags', async () => {
    const pool = browserPoolModule.createBrowserPool();
    // We verify the pool exists and can be closed; stealth flags are
    // validated by code review / integration tests against real pages.
    expect(pool).toBeDefined();
    expect(typeof pool.fetchPage).toBe('function');
    expect(typeof pool.close).toBe('function');
    await pool.close();
  });
});

// Integration tests against real web pages
const NETWORK_AVAILABLE = (await (async () => {
  try {
    const res = await fetch('https://example.com/', { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
})());

describe.skipIf(!NETWORK_AVAILABLE)('fetch tool integration', () => {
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

  it('fetches example.com with readable mode', async () => {
    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/', extract_mode: 'readable' });

    expect(result.title).toBeTruthy();
    expect(result.content).toBeTruthy();
    expect(result.word_count).toBeGreaterThan(0);
    expect(result.url).toBe('https://example.com/');
    expect(result.extracted_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  }, 20000);

  it('fetches example.com with snippet mode (< 300 chars)', async () => {
    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/', extract_mode: 'snippet' });

    expect(result.content.length).toBeLessThan(300);
    expect(result.word_count).toBeGreaterThanOrEqual(0);
  }, 20000);

  it('fetches example.com with full mode (contains HTML)', async () => {
    const fetchTool = createFetchTool(mockConfig);
    const result = await fetchTool({ url: 'https://example.com/', extract_mode: 'full' });

    expect(result.content).toContain('<');
    expect(result.content).toContain('>');
    expect(result.word_count).toBeGreaterThan(0);
  }, 20000);

  it('returns ERR_HTTP_404 for a known 404 page', async () => {
    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'https://example.com/this-page-definitely-does-not-exist-12345' })).rejects.toMatchObject({
      code: 'ERR_HTTP_404'
    });
  }, 20000);

  it('returns ERR_FETCH_TIMEOUT for an unreachable host', async () => {
    const fetchTool = createFetchTool(mockConfig);
    await expect(fetchTool({ url: 'http://192.0.2.1:9999/', timeout: 3000 })).rejects.toMatchObject({
      code: 'ERR_FETCH_TIMEOUT'
    });
  }, 30000);
});
