import { loadWebsiteWeightConfig } from './config.js';

export interface TrustScoredResult {
  url: string;
  score?: number;
  [key: string]: unknown;
}

export interface TrustFilter {
  score(results: TrustScoredResult[]): TrustScoredResult[];
  filter(results: TrustScoredResult[]): TrustScoredResult[];
}

function extractDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function createTrustFilter(configPath?: string): TrustFilter {
  const weights = loadWebsiteWeightConfig(configPath);

  function getWeight(url: string): number {
    if (!weights) return 0;
    const domain = extractDomain(url);
    return weights[domain] ?? 0;
  }

  return {
    score(results) {
      return results.map((r) => ({
        ...r,
        score: getWeight(r.url)
      }));
    },

    filter(results) {
      const scored = this.score(results);

      // Filter out negative weights (blocked domains)
      const nonNegative = scored.filter((r) => (r.score ?? 0) >= 0);

      if (!weights || nonNegative.length === 0) {
        return nonNegative;
      }

      // Sort by weight descending (highest trust first)
      const sorted = [...nonNegative].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

      // Reorder: high-trust at both ends, low-trust toward center
      // Pattern from DeepResearch: even indices from front, odd indices reversed at back
      const left: TrustScoredResult[] = [];
      const right: TrustScoredResult[] = [];
      for (let i = 0; i < sorted.length; i++) {
        if (i % 2 === 0) {
          left.push(sorted[i]);
        } else {
          right.push(sorted[i]);
        }
      }
      right.reverse();
      return [...left, ...right];
    }
  };
}
