import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPythonTool, PythonValidationError } from '../../src/tools/python.js';
import * as dockerSandboxModule from '../../src/lib/docker-sandbox.js';

describe('python tool', () => {
  const mockConfig = {
    searxngUrl: 'http://localhost:8080',
    searxngTimeoutMs: 10000,
    searxngMaxResults: 50,
    searxngMaxRetries: 3,
    searxngRetryDelayMs: 100,
    fetchTimeoutMs: 10000,
    fetchMaxContentLength: 50000,
    dockerHost: undefined,
    pythonSandboxMemoryMb: 512,
    pythonSandboxCpu: 1,
    pythonSandboxTimeoutMs: 60000,
    websiteWeightConfigPath: undefined
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns stdout, exit_code=0, and execution_time_ms for simple code', async () => {
    vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockResolvedValue({
      stdout: 'hello',
      stderr: '',
      exit_code: 0,
      execution_time_ms: 123,
      artifacts: []
    });

    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({ code: "print('hello')" });

    expect(result.stdout).toBe('hello');
    expect(result.stderr).toBe('');
    expect(result.exit_code).toBe(0);
    expect(result.execution_time_ms).toBe(123);
    expect(result.artifacts).toEqual([]);
  });

  it('returns stderr and exit_code=1 for code that raises exception', async () => {
    vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockResolvedValue({
      stdout: '',
      stderr: 'Traceback (most recent call last):\nZeroDivisionError: division by zero',
      exit_code: 1,
      execution_time_ms: 45,
      artifacts: []
    });

    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({ code: '1/0' });

    expect(result.stderr).toContain('ZeroDivisionError');
    expect(result.exit_code).toBe(1);
    expect(result.execution_time_ms).toBe(45);
  });

  it('throws PythonValidationError for empty code', async () => {
    const pythonTool = createPythonTool(mockConfig);
    await expect(pythonTool({ code: '' })).rejects.toBeInstanceOf(PythonValidationError);
    await expect(pythonTool({ code: '' })).rejects.toMatchObject({
      code: 'ERR_INVALID_CODE'
    });
  });

  it('throws PythonValidationError for code exceeding max length', async () => {
    const pythonTool = createPythonTool(mockConfig);
    await expect(pythonTool({ code: 'x'.repeat(100001) })).rejects.toMatchObject({
      code: 'ERR_INVALID_CODE'
    });
  });

  it('passes correct options to executeInSandbox', async () => {
    const sandboxSpy = vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockResolvedValue({
      stdout: 'ok',
      stderr: '',
      exit_code: 0,
      execution_time_ms: 100,
      artifacts: []
    });

    const pythonTool = createPythonTool(mockConfig);
    await pythonTool({
      code: "print('test')",
      timeout: 30000,
      memory_limit_mb: 256,
      save_artifacts: true
    });

    expect(sandboxSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "print('test')",
        timeoutMs: 30000,
        memoryLimitMb: 256,
        cpuLimit: 1,
        saveArtifacts: true
      })
    );
  });

  it('uses defaults from config when options are omitted', async () => {
    const sandboxSpy = vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockResolvedValue({
      stdout: 'ok',
      stderr: '',
      exit_code: 0,
      execution_time_ms: 100,
      artifacts: []
    });

    const pythonTool = createPythonTool(mockConfig);
    await pythonTool({ code: "print('test')" });

    expect(sandboxSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutMs: 60000,
        memoryLimitMb: 512,
        cpuLimit: 1,
        saveArtifacts: false
      })
    );
  });

  it('propagates DockerSandboxError as structured error', async () => {
    vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockRejectedValue(
      new dockerSandboxModule.DockerSandboxError('Docker is not available', 'ERR_DOCKER_UNAVAILABLE')
    );

    const pythonTool = createPythonTool(mockConfig);
    await expect(pythonTool({ code: "print('test')" })).rejects.toMatchObject({
      code: 'ERR_DOCKER_UNAVAILABLE'
    });
  });

  it('propagates ERR_SANDBOX_TIMEOUT', async () => {
    vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockRejectedValue(
      new dockerSandboxModule.DockerSandboxError('Sandbox execution timed out', 'ERR_SANDBOX_TIMEOUT')
    );

    const pythonTool = createPythonTool(mockConfig);
    await expect(pythonTool({ code: 'while True: pass' })).rejects.toMatchObject({
      code: 'ERR_SANDBOX_TIMEOUT'
    });
  });

  it('returns artifacts when save_artifacts is true', async () => {
    vi.spyOn(dockerSandboxModule, 'executeInSandbox').mockResolvedValue({
      stdout: '',
      stderr: '',
      exit_code: 0,
      execution_time_ms: 200,
      artifacts: [
        { name: 'output.txt', content: 'artifact content', mimeType: 'text/plain' }
      ]
    });

    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({ code: "open('output.txt','w').write('test')", save_artifacts: true });

    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0]).toMatchObject({
      name: 'output.txt',
      content: 'artifact content',
      mimeType: 'text/plain'
    });
  });
});

// Integration tests against live Docker
const DOCKER_AVAILABLE = (await (async () => {
  try {
    const { default: Dockerode } = await import('dockerode');
    const docker = new Dockerode();
    await docker.ping();
    return true;
  } catch {
    return false;
  }
})());

describe.skipIf(!DOCKER_AVAILABLE)('python tool integration', () => {
  const mockConfig = {
    searxngUrl: 'http://localhost:8080',
    searxngTimeoutMs: 10000,
    searxngMaxResults: 50,
    searxngMaxRetries: 3,
    searxngRetryDelayMs: 100,
    fetchTimeoutMs: 10000,
    fetchMaxContentLength: 50000,
    dockerHost: undefined,
    pythonSandboxMemoryMb: 512,
    pythonSandboxCpu: 1,
    pythonSandboxTimeoutMs: 60000,
    websiteWeightConfigPath: undefined
  };

  it('executes simple Python code', async () => {
    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({ code: "print('hello world')" });

    expect(result.stdout.trim()).toBe('hello world');
    expect(result.exit_code).toBe(0);
    expect(result.execution_time_ms).toBeGreaterThanOrEqual(0);
  }, 30000);

  it('auto-installs missing packages', async () => {
    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({
      code: "import requests; print('requests version:', requests.__version__)"
    });

    expect(result.stdout).toContain('requests version');
    expect(result.exit_code).toBe(0);
  }, 60000);

  it('returns error for network-attempting code', async () => {
    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({
      code: 'import urllib.request; urllib.request.urlopen("http://example.com")'
    });

    expect(result.exit_code).not.toBe(0);
    expect(result.stderr).toContain('error') || expect(result.stderr).toContain('Error') || expect(result.stderr).toContain('failed');
  }, 30000);

  it('returns ERR_SANDBOX_TIMEOUT for infinite loop', async () => {
    const pythonTool = createPythonTool(mockConfig);
    await expect(pythonTool({
      code: 'while True: pass',
      timeout: 2000
    })).rejects.toMatchObject({
      code: 'ERR_SANDBOX_TIMEOUT'
    });
  }, 30000);

  it('returns traceback for exception code', async () => {
    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({ code: '1/0' });

    expect(result.exit_code).toBe(1);
    expect(result.stderr).toContain('ZeroDivisionError');
  }, 30000);

  it('returns artifacts when save_artifacts is specified', async () => {
    const pythonTool = createPythonTool(mockConfig);
    const result = await pythonTool({
      code: "with open('/workspace/output.txt','w') as f: f.write('test artifact')",
      save_artifacts: true
    });

    expect(result.exit_code).toBe(0);
    expect(result.artifacts.length).toBeGreaterThan(0);
    const artifact = result.artifacts.find((a) => a.name === 'output.txt');
    expect(artifact).toBeDefined();
    expect(artifact?.content).toBe('test artifact');
  }, 30000);
});
