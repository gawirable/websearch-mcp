import type { AppConfig } from '../lib/config.js';
import { executeInSandbox, DockerSandboxError } from '../lib/docker-sandbox.js';

export interface ExecutePythonInput {
  code: string;
  timeout?: number;
  memory_limit_mb?: number;
  save_artifacts?: boolean;
}

export interface ExecutePythonOutput {
  stdout: string;
  stderr: string;
  exit_code: number;
  execution_time_ms: number;
  artifacts: Array<{ name: string; content: string; mimeType: string }>;
}

export class PythonValidationError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = 'PythonValidationError';
  }
}

const MAX_CODE_LENGTH = 100_000;

export function createPythonTool(config: AppConfig) {
  return async (input: ExecutePythonInput): Promise<ExecutePythonOutput> => {
    // Validate input
    if (!input.code || input.code.trim().length === 0) {
      throw new PythonValidationError('Code must be a non-empty string.', 'ERR_INVALID_CODE');
    }
    if (input.code.length > MAX_CODE_LENGTH) {
      throw new PythonValidationError(
        `Code exceeds maximum length of ${MAX_CODE_LENGTH} characters.`,
        'ERR_INVALID_CODE'
      );
    }

    try {
      const result = await executeInSandbox({
        code: input.code,
        timeoutMs: input.timeout ?? config.pythonSandboxTimeoutMs,
        memoryLimitMb: input.memory_limit_mb ?? config.pythonSandboxMemoryMb,
        cpuLimit: config.pythonSandboxCpu,
        saveArtifacts: input.save_artifacts ?? false
      });

      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exit_code: result.exit_code,
        execution_time_ms: result.execution_time_ms,
        artifacts: result.artifacts
      };
    } catch (error) {
      if (error instanceof DockerSandboxError) {
        throw error;
      }
      throw new DockerSandboxError(
        error instanceof Error ? error.message : String(error),
        'ERR_UNKNOWN'
      );
    }
  };
}
