import { readFileSync, existsSync } from 'node:fs';

export interface AppConfig {
  searxngUrl: string;
  searxngTimeoutMs: number;
  searxngMaxResults: number;
  searxngMaxRetries: number;
  searxngRetryDelayMs: number;
  fetchTimeoutMs: number;
  fetchMaxContentLength: number;
  dockerHost: string | undefined;
  pythonSandboxMemoryMb: number;
  pythonSandboxCpu: number;
  pythonSandboxTimeoutMs: number;
  websiteWeightConfigPath: string | undefined;
}

const DEFAULT_CONFIG: AppConfig = {
  searxngUrl: process.env.SEARXNG_URL ?? 'http://localhost:8080',
  searxngTimeoutMs: Number(process.env.SEARXNG_TIMEOUT_MS ?? '10000'),
  searxngMaxResults: Number(process.env.SEARXNG_MAX_RESULTS ?? '50'),
  searxngMaxRetries: Number(process.env.SEARXNG_MAX_RETRIES ?? '3'),
  searxngRetryDelayMs: Number(process.env.SEARXNG_RETRY_DELAY_MS ?? '1000'),
  fetchTimeoutMs: Number(process.env.FETCH_TIMEOUT_MS ?? '10000'),
  fetchMaxContentLength: Number(process.env.FETCH_MAX_CONTENT_LENGTH ?? '50000'),
  dockerHost: process.env.DOCKER_HOST,
  pythonSandboxMemoryMb: Number(process.env.PYTHON_SANDBOX_MEMORY_MB ?? '512'),
  pythonSandboxCpu: Number(process.env.PYTHON_SANDBOX_CPU ?? '1'),
  pythonSandboxTimeoutMs: Number(process.env.PYTHON_SANDBOX_TIMEOUT_MS ?? '60000'),
  websiteWeightConfigPath: process.env.WEBSITE_WEIGHT_CONFIG_PATH
};

export function loadConfig(): AppConfig {
  return { ...DEFAULT_CONFIG };
}

export function loadWebsiteWeightConfig(configPath?: string): Record<string, number> | undefined {
  const path = configPath ?? DEFAULT_CONFIG.websiteWeightConfigPath;
  if (!path || !existsSync(path)) {
    return undefined;
  }

  try {
    const raw = readFileSync(path, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, number>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
