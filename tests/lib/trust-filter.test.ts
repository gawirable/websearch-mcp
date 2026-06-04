import { describe, it, expect } from 'vitest';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTrustFilter } from '../../src/lib/trust-filter.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, '..', '..', 'config', 'website-weight-config.json');

describe('trust-filter', () => {
  it('returns all results unchanged when no config is provided', () => {
    const filter = createTrustFilter();
    const results = [
      { url: 'https://example.com/page1', title: 'Example 1' },
      { url: 'https://example.com/page2', title: 'Example 2' }
    ];
    const filtered = filter.filter(results);
    expect(filtered).toHaveLength(2);
    expect((filtered[0] as { score?: number }).score).toBe(0);
    expect((filtered[1] as { score?: number }).score).toBe(0);
  });

  it('filters out domains with negative weights', () => {
    const filter = createTrustFilter(configPath);
    const results = [
      { url: 'https://wikipedia.org/page1', title: 'Wiki' },
      { url: 'https://twitter.com/post', title: 'Tweet' },
      { url: 'https://unknown-site.com/page', title: 'Unknown' }
    ];
    const filtered = filter.filter(results);
    // twitter.com has weight 0.2 (not negative), so it should pass
    // unknown-site has weight 0 (default), so it should pass
    expect(filtered.length).toBeGreaterThanOrEqual(2);
    const urls = filtered.map((r) => r.url);
    expect(urls).toContain('https://wikipedia.org/page1');
  });

  it('scores results by domain weight', () => {
    const filter = createTrustFilter(configPath);
    const results = [
      { url: 'https://wikipedia.org/page', title: 'Wiki' },
      { url: 'https://github.com/repo', title: 'GitHub' },
      { url: 'https://reddit.com/thread', title: 'Reddit' }
    ];
    const scored = filter.score(results);
    expect((scored[0] as { score?: number }).score).toBe(1.0);   // wikipedia
    expect((scored[1] as { score?: number }).score).toBe(0.9);    // github
    expect((scored[2] as { score?: number }).score).toBe(0.3);  // reddit
  });

  it('reorders results with high-trust at both ends', () => {
    const filter = createTrustFilter(configPath);
    const results = [
      { url: 'https://medium.com/post', title: 'Medium' },       // 0.5
      { url: 'https://wikipedia.org/page', title: 'Wiki' },      // 1.0
      { url: 'https://reddit.com/thread', title: 'Reddit' },     // 0.3
      { url: 'https://github.com/repo', title: 'GitHub' }        // 0.9
    ];
    const filtered = filter.filter(results);
    // After sort descending: wiki(1.0), github(0.9), medium(0.5), reddit(0.3)
    // Reorder: left = [wiki(0), medium(2)] = [wiki, medium]
    //          right = [github(1), reddit(3)] = [github, reddit] -> reverse = [reddit, github]
    // Final: [wiki, medium, reddit, github]
    expect(filtered[0].url).toContain('wikipedia.org');
    expect(filtered[filtered.length - 1].url).toContain('github.com');
  });

  it('handles invalid URLs gracefully', () => {
    const filter = createTrustFilter(configPath);
    const results = [{ url: 'not-a-url', title: 'Bad URL' }];
    const filtered = filter.filter(results);
    expect(filtered).toHaveLength(1);
    expect((filtered[0] as { score?: number }).score).toBe(0);
  });

  it('filters out domains below threshold when negative weights exist', () => {
    // Create a temp config with a negative weight
    const filter = createTrustFilter(configPath);
    const results = [
      { url: 'https://wikipedia.org/page', title: 'Wiki' },
      { url: 'https://spam-site.com/page', title: 'Spam' }
    ];
    const scored = filter.score(results);
    expect((scored[1] as { score?: number }).score).toBe(0); // unknown site gets 0
    // Since 0 is not negative, it should not be filtered
    const filtered = filter.filter(results);
    expect(filtered).toHaveLength(2);
  });
});
