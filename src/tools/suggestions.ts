import type { AppConfig } from '../lib/config.js';
import { SearxngClient } from '../lib/searxng-client.js';

export interface GetSearchSuggestionsInput {
  query: string;
  max_suggestions?: number;
}

export interface GetSearchSuggestionsOutput {
  suggestions: string[];
  query: string;
  max_suggestions: number;
  source: 'searxng' | 'fallback';
}

export class SuggestionsValidationError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'SuggestionsValidationError';
  }
}

export function createSuggestionsTool(config: AppConfig) {
  const client = new SearxngClient(config);

  return async (input: GetSearchSuggestionsInput): Promise<GetSearchSuggestionsOutput> => {
    const maxSuggestions = input.max_suggestions ?? 5;

    // Validate query length: minimum 2 characters for meaningful suggestions
    if (!input.query || input.query.trim().length < 2) {
      throw new SuggestionsValidationError(
        'ERR_QUERY_TOO_SHORT',
        'Query must be at least 2 characters long for suggestions'
      );
    }

    const trimmedQuery = input.query.trim();

    try {
      const suggestions = await client.autocomplete(trimmedQuery);
      if (suggestions.length > 0) {
        return {
          suggestions: suggestions.slice(0, maxSuggestions),
          query: trimmedQuery,
          max_suggestions: maxSuggestions,
          source: 'searxng'
        };
      }
    } catch {
      // Fall through to fallback
    }

    // Fallback: simple query expansions
    const fallback = [
      `${trimmedQuery} tutorial`,
      `${trimmedQuery} examples`,
      `${trimmedQuery} documentation`,
      `${trimmedQuery} guide`,
      `${trimmedQuery} best practices`
    ];

    return {
      suggestions: fallback.slice(0, maxSuggestions),
      query: trimmedQuery,
      max_suggestions: maxSuggestions,
      source: 'fallback'
    };
  };
}
