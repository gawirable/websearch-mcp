import type { AppConfig } from '../lib/config.js';
import { createBrowserPool } from '../lib/browser-pool.js';

export interface FetchPageInput {
  url: string;
  extract_mode?: string;
  timeout?: number;
  wait_for?: string;
}

export interface FetchPageOutput {
  title: string;
  content: string;
  word_count: number;
  url: string;
  extracted_at: string;
}

export class FetchValidationError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'FetchValidationError';
    this.code = code;
  }
}

function isValidUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function extractMetaDescription(html: string): string | undefined {
  // Find the meta tag with name="description" (case-insensitive, any attribute order)
  const metaTagMatch = html.match(/<meta\s+[^>]*?name=["']description["'][^>]*?>/i);
  if (!metaTagMatch) {
    // Try reversed attribute order
    const reversedMatch = html.match(/<meta\s+[^>]*?content=["'][^"']+["'][^>]*?name=["']description["'][^>]*?>/i);
    if (!reversedMatch) return undefined;
    const contentMatch = reversedMatch[0].match(/content=["']([^"']+)["']/i);
    return contentMatch?.[1]?.trim();
  }
  const contentMatch = metaTagMatch[0].match(/content=["']([^"']+)["']/i);
  return contentMatch?.[1]?.trim();
}

export function createFetchTool(_config: AppConfig) {
  const browserPool = createBrowserPool();

  return async (input: FetchPageInput): Promise<FetchPageOutput> => {
    if (!isValidUrl(input.url)) {
      throw new FetchValidationError(`Invalid URL: ${input.url}`, 'ERR_INVALID_URL');
    }

    const page = await browserPool.fetchPage(input.url, {
      timeout: input.timeout,
      waitFor: input.wait_for
    });

    let content = '';
    const mode = input.extract_mode ?? 'readable';

    if (mode === 'snippet') {
      // Prefer meta description or first 200 chars of content
      const metaDescription = extractMetaDescription(page.html);
      if (metaDescription && metaDescription.length > 0) {
        content = metaDescription;
      } else {
        const textContent = page.content.trim();
        content = textContent.slice(0, 200);
      }
    } else if (mode === 'readable') {
      content = page.content;
    } else if (mode === 'full') {
      content = page.html;
    }

    // Truncate to max content length
    const maxLength = _config.fetchMaxContentLength;
    if (content.length > maxLength) {
      content = content.slice(0, maxLength);
    }

    return {
      title: page.title,
      content,
      word_count: content.split(/\s+/).filter(Boolean).length,
      url: input.url,
      extracted_at: new Date().toISOString()
    };
  };
}
