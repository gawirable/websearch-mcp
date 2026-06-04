import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(__dirname, '..', 'dist', 'index.js');

describe('MCP server build artifact', () => {
  it('produces a runnable server entry point', () => {
    expect(existsSync(serverPath)).toBe(true);
  });

  it('has 4 tool handler modules', () => {
    const toolsDir = resolve(__dirname, '..', 'dist', 'tools');
    expect(existsSync(resolve(toolsDir, 'search.js'))).toBe(true);
    expect(existsSync(resolve(toolsDir, 'fetch.js'))).toBe(true);
    expect(existsSync(resolve(toolsDir, 'python.js'))).toBe(true);
    expect(existsSync(resolve(toolsDir, 'suggestions.js'))).toBe(true);
  });
});
