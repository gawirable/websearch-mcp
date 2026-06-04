import { describe, it, expect } from 'vitest';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadWebsiteWeightConfig } from '../src/lib/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('Project Scaffold', () => {
  it('loadConfig returns default configuration', () => {
    const config = loadConfig();
    expect(config.searxngUrl).toBe('http://localhost:8080');
    expect(config.searxngTimeoutMs).toBe(10000);
    expect(config.searxngMaxRetries).toBe(3);
    expect(config.searxngRetryDelayMs).toBe(1000);
    expect(config.fetchMaxContentLength).toBe(50000);
    expect(config.pythonSandboxMemoryMb).toBe(512);
    expect(config.pythonSandboxCpu).toBe(1);
  });

  it('loadWebsiteWeightConfig returns undefined for missing file', () => {
    const weights = loadWebsiteWeightConfig('/nonexistent/path.json');
    expect(weights).toBeUndefined();
  });

  it('loads website-weight-config.json when present', () => {
    const configPath = resolve(__dirname, '..', 'config', 'website-weight-config.json');
    const weights = loadWebsiteWeightConfig(configPath);
    expect(weights).toBeDefined();
    expect(weights?.['wikipedia.org']).toBe(1.0);
    expect(weights?.['github.com']).toBe(0.9);
  });
});
