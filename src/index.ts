import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadConfig } from './lib/config.js';
import { createSearchTool, SearchValidationError } from './tools/search.js';
import { SearxngClient, SearxngError } from './lib/searxng-client.js';

// Load configuration
const config = loadConfig();

// Verify SearxNG connectivity on startup (non-blocking: logs warning but does not crash)
async function verifySearxngOnStartup(): Promise<void> {
  const client = new SearxngClient(config);
  const health = await client.checkHealth();
  if (health.ok) {
    console.error(`[DeepResearch] SearxNG connection verified on startup (HTTP ${health.status})`);
  } else {
    console.error(`[DeepResearch] Warning: SearxNG is not available on startup — ${health.error}. Tools will retry connection when called.`);
  }
}

// Create MCP server
const server = new McpServer(
  {
    name: 'deepresearch-mcp-server',
    version: '1.0.0'
  },
  {
    instructions:
      'DeepResearch MCP Server provides internet research capabilities through 4 tools: search_internet, fetch_page, execute_python, and get_search_suggestions. Use search_internet to find information on the web, fetch_page to scrape and extract content from URLs, execute_python to run Python code in a sandboxed Docker container, and get_search_suggestions to expand search queries.'
  }
);

// Register search_internet tool
const searchTool = createSearchTool(config);
server.registerTool(
  'search_internet',
  {
    title: 'Search Internet',
    description:
      'Search the internet using SearxNG meta-search engine. Returns search results with title, URL, snippet, source engine, and score. Supports speed, balanced, and quality modes. Deduplicates by URL and limits same-domain results to 2. Filters low-trust domains when website-weight-config.json is present.',
    inputSchema: z.object({
      query: z.string().min(1).max(500).describe('The search query string'),
      category: z
        .enum(['general', 'news', 'science', 'images'])
        .optional()
        .default('general')
        .describe('Search category'),
      max_results: z.number().int().min(1).max(50).optional().default(10).describe('Maximum number of results to return'),
      mode: z.enum(['speed', 'balanced', 'quality']).optional().default('balanced').describe('Search mode'),
      language: z.string().optional().default('').describe('Language code filter (e.g., en, es, fr)')
    })
  },
  async ({ query, category, max_results, mode, language }) => {
    try {
      const result = await searchTool({
        query,
        category,
        max_results,
        mode,
        language
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      if (error instanceof SearchValidationError || error instanceof SearxngError) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: true,
                code: error.code,
                message: error.message
              })
            }
          ],
          isError: true
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: true,
              code: 'ERR_UNKNOWN',
              message: error instanceof Error ? error.message : String(error)
            })
          }
        ],
        isError: true
      };
    }
  }
);

import { createFetchTool, FetchValidationError } from './tools/fetch.js';

// Register fetch_page tool
const fetchTool = createFetchTool(config);
server.registerTool(
  'fetch_page',
  {
    title: 'Fetch Page',
    description:
      'Fetch and extract content from a web page using Playwright with stealth mode. Supports snippet, readable, and full extraction modes. Content is truncated to 50,000 characters.',
    inputSchema: z.object({
      url: z.string().url().describe('The URL to fetch'),
      extract_mode: z
        .enum(['snippet', 'readable', 'full'])
        .optional()
        .default('readable')
        .describe('Content extraction mode'),
      timeout: z.number().int().min(1000).max(30000).optional().default(10000).describe('Page load timeout in milliseconds'),
      wait_for: z.string().optional().describe('Optional CSS selector to wait for before extracting')
    })
  },
  async ({ url, extract_mode, timeout, wait_for }) => {
    try {
      const result = await fetchTool({
        url,
        extract_mode,
        timeout,
        wait_for
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      if (error instanceof FetchValidationError) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: true,
                code: error.code,
                message: error.message
              })
            }
          ],
          isError: true
        };
      }
      if (error && typeof error === 'object' && 'code' in error) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: true,
                code: (error as { code: string }).code,
                message: error instanceof Error ? error.message : String(error)
              })
            }
          ],
          isError: true
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: true,
              code: 'ERR_UNKNOWN',
              message: error instanceof Error ? error.message : String(error)
            })
          }
        ],
        isError: true
      };
    }
  }
);

import { createPythonTool, PythonValidationError } from './tools/python.js';
import { DockerSandboxError } from './lib/docker-sandbox.js';

// Register execute_python tool
const pythonTool = createPythonTool(config);
server.registerTool(
  'execute_python',
  {
    title: 'Execute Python',
    description:
      'Execute Python code in an isolated Docker sandbox with network disabled, capability dropping, and resource limits (512MB RAM, 1 CPU, 60s timeout). Auto-detects and installs missing packages.',
    inputSchema: z.object({
      code: z.string().min(1).max(100000).describe('Python code to execute'),
      timeout: z.number().int().min(1000).max(300000).optional().default(60000).describe('Execution timeout in milliseconds'),
      memory_limit_mb: z.number().int().min(128).max(4096).optional().default(512).describe('Memory limit in MB'),
      save_artifacts: z.boolean().optional().default(false).describe('Whether to save output files as artifacts')
    })
  },
  async ({ code, timeout, memory_limit_mb, save_artifacts }) => {
    try {
      const result = await pythonTool({
        code,
        timeout,
        memory_limit_mb,
        save_artifacts
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      if (error instanceof PythonValidationError || error instanceof DockerSandboxError) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: true,
                code: error.code,
                message: error.message
              })
            }
          ],
          isError: true
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: true,
              code: 'ERR_UNKNOWN',
              message: error instanceof Error ? error.message : String(error)
            })
          }
        ],
        isError: true
      };
    }
  }
);

import { createSuggestionsTool, SuggestionsValidationError } from './tools/suggestions.js';

// Register get_search_suggestions tool
const suggestionsTool = createSuggestionsTool(config);
server.registerTool(
  'get_search_suggestions',
  {
    title: 'Get Search Suggestions',
    description:
      'Get autocomplete suggestions for a partial search query from SearxNG. Returns up to max_suggestions suggestion strings. Falls back to simple query expansion when SearxNG autocomplete is unavailable.',
    inputSchema: z.object({
      query: z.string().min(1).max(500).describe('Partial search query'),
      max_suggestions: z.number().int().min(1).max(10).optional().default(5).describe('Maximum number of suggestions')
    })
  },
  async ({ query, max_suggestions }) => {
    try {
      const result = await suggestionsTool({
        query,
        max_suggestions
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      if (error instanceof SuggestionsValidationError) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: true,
                code: error.code,
                message: error.message
              })
            }
          ],
          isError: true
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: true,
              code: 'ERR_UNKNOWN',
              message: error instanceof Error ? error.message : String(error)
            })
          }
        ],
        isError: true
      };
    }
  }
);

async function main() {
  await verifySearxngOnStartup();

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('DeepResearch MCP Server started on stdio');
}

main().catch((error) => {
  console.error('Fatal error starting MCP server:', error);
  process.exit(1);
});
