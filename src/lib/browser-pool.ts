import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { Mutex } from 'async-mutex';

export interface FetchPageResult {
  title: string;
  content: string;
  html: string;
  statusCode?: number;
}

export interface BrowserPool {
  fetchPage(url: string, options?: { timeout?: number; waitFor?: string }): Promise<FetchPageResult>;
  close(): Promise<void>;
}

class BrowserPoolImpl implements BrowserPool {
  private browser: any | undefined;
  private readonly IDLE_KILL_TIMEOUT = 30000;
  private browserMutex = new Mutex();
  private userCount = 0;
  private idleTimeout: NodeJS.Timeout | undefined;

  private async initBrowser() {
    await this.browserMutex.runExclusive(async () => {
      if (!this.browser) {
        const { chromium } = await import('playwright');
        this.browser = await chromium.launch({
          headless: true,
          channel: 'chromium-headless-shell',
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-blink-features=AutomationControlled',
          ],
        });
      }

      if (this.idleTimeout) {
        clearTimeout(this.idleTimeout);
        this.idleTimeout = undefined;
      }
    });
  }

  private scheduleIdleKill() {
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
    }

    this.idleTimeout = setTimeout(async () => {
      await this.browserMutex.runExclusive(async () => {
        if (this.browser && this.userCount === 0) {
          try {
            await this.browser.close();
          } catch {
            // ignore close errors
          }
          this.browser = undefined;
        }
      });
    }, this.IDLE_KILL_TIMEOUT);
  }

  async fetchPage(
    url: string,
    options?: { timeout?: number; waitFor?: string }
  ): Promise<FetchPageResult> {
    await this.initBrowser();

    if (!this.browser) {
      throw new Error('Browser not initialized');
    }

    const context = await this.browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });

    const page = await context.newPage();
    this.userCount++;

    const navigationTimeout = options?.timeout ?? 10000;

    try {
      const response = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: navigationTimeout,
      });

      const statusCode = response?.status();

      if (statusCode === 403) {
        throw Object.assign(new Error('Access forbidden (HTTP 403)'), { code: 'ERR_HTTP_403', statusCode });
      }

      if (statusCode === 404) {
        throw Object.assign(new Error('Page not found (HTTP 404)'), { code: 'ERR_HTTP_404', statusCode });
      }

      if (statusCode && statusCode >= 400) {
        throw Object.assign(new Error(`HTTP error ${statusCode}`), { code: `ERR_HTTP_${statusCode}`, statusCode });
      }

      await page
        .waitForLoadState('load', { timeout: 5000 })
        .catch(() => undefined);

      if (options?.waitFor) {
        await page.waitForSelector(options.waitFor, { timeout: 5000 }).catch(() => undefined);
      }

      await page.waitForTimeout(500);

      const html = await page.content();
      const title = await page.title();

      const dom = new JSDOM(html, { url });
      const readabilityResult = new Readability(dom.window.document).parse();

      const content = readabilityResult?.textContent?.trim() ?? '';

      return {
        title: title || readabilityResult?.title || 'No title',
        content,
        html,
        statusCode,
      };
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err) {
        throw err;
      }

      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('timeout') || message.includes('Timeout')) {
        throw Object.assign(new Error(message), { code: 'ERR_FETCH_TIMEOUT' });
      }

      throw Object.assign(new Error(message), { code: 'ERR_FETCH_FAILED' });
    } finally {
      this.userCount--;
      await context.close().catch(() => undefined);
      if (this.userCount === 0) {
        this.scheduleIdleKill();
      }
    }
  }

  async close(): Promise<void> {
    await this.browserMutex.runExclusive(async () => {
      if (this.browser) {
        try {
          await this.browser.close();
        } catch {
          // ignore close errors
        }
        this.browser = undefined;
      }
      if (this.idleTimeout) {
        clearTimeout(this.idleTimeout);
        this.idleTimeout = undefined;
      }
    });
  }
}

export function createBrowserPool(): BrowserPool {
  return new BrowserPoolImpl();
}
