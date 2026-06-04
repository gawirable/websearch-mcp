import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import Docker from 'dockerode';

// List of common Python standard-library modules to exclude from auto-install
const STDLIB_MODULES = new Set([
  'abc', 'aifc', 'argparse', 'array', 'ast', 'asynchat', 'asyncio', 'atexit',
  'audioop', 'base64', 'bdb', 'binascii', 'binhex', 'bisect', 'builtins',
  'bz2', 'calendar', 'cgi', 'cgitb', 'chunk', 'cmath', 'cmd', 'code',
  'codecs', 'codeop', 'collections', 'colorsys', 'compileall', 'concurrent',
  'configparser', 'contextlib', 'contextvars', 'copy', 'copyreg', 'cProfile',
  'crypt', 'csv', 'ctypes', 'curses', 'dataclasses', 'datetime', 'dbm',
  'decimal', 'difflib', 'dis', 'distutils', 'doctest', 'email', 'encodings',
  'enum', 'errno', 'faulthandler', 'fcntl', 'filecmp', 'fileinput',
  'fnmatch', 'fractions', 'ftplib', 'functools', 'gc', 'getopt', 'getpass',
  'gettext', 'glob', 'graphlib', 'grp', 'gzip', 'hashlib', 'heapq',
  'hmac', 'html', 'http', 'idlelib', 'imaplib', 'imghdr', 'imp', 'importlib',
  'inspect', 'io', 'ipaddress', 'itertools', 'json', 'keyword', 'lib2to3',
  'linecache', 'locale', 'logging', 'lzma', 'mailbox', 'mailcap', 'marshal',
  'math', 'mimetypes', 'mmap', 'modulefinder', 'multiprocessing', 'netrc',
  'nis', 'nntplib', 'numbers', 'operator', 'optparse', 'os', 'ossaudiodev',
  'pathlib', 'pdb', 'pickle', 'pickletools', 'pipes', 'pkgutil', 'platform',
  'plistlib', 'poplib', 'posix', 'posixpath', 'pprint', 'profile', 'pstats',
  'pty', 'pwd', 'py_compile', 'pyclbr', 'pydoc', 'queue', 'quopri', 'random',
  're', 'readline', 'reprlib', 'resource', 'rlcompleter', 'runpy', 'sched',
  'secrets', 'select', 'selectors', 'shelve', 'shlex', 'shutil', 'signal',
  'site', 'smtpd', 'smtplib', 'sndhdr', 'socket', 'socketserver', 'spwd',
  'sqlite3', 'ssl', 'stat', 'statistics', 'string', 'stringprep', 'struct',
  'subprocess', 'sunau', 'symtable', 'sys', 'sysconfig', 'syslog', 'tabnanny',
  'tarfile', 'telnetlib', 'tempfile', 'termios', 'test', 'textwrap', 'threading',
  'time', 'timeit', 'tkinter', 'token', 'tokenize', 'trace', 'traceback',
  'tracemalloc', 'tty', 'turtle', 'turtledemo', 'types', 'typing', 'unicodedata',
  'unittest', 'urllib', 'uu', 'uuid', 'venv', 'warnings', 'wave', 'weakref',
  'webbrowser', 'winreg', 'winsound', 'wsgiref', 'xdrlib', 'xml', 'xmlrpc',
  'zipapp', 'zipfile', 'zipimport', 'zlib', '__future__', 'zoneinfo'
]);

export interface SandboxResult {
  stdout: string;
  stderr: string;
  exit_code: number;
  execution_time_ms: number;
  artifacts: Array<{ name: string; content: string; mimeType: string }>;
}

export interface SandboxOptions {
  code: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
  cpuLimit?: number;
  saveArtifacts?: boolean;
}

export class DockerSandboxError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = 'DockerSandboxError';
  }
}

/**
 * Extract top-level package names from Python import statements.
 * e.g. "import pandas" -> ["pandas"]
 * e.g. "from numpy import array" -> ["numpy"]
 * e.g. "import matplotlib.pyplot as plt" -> ["matplotlib"]
 */
function extractImports(code: string): string[] {
  const packages: string[] = [];
  const seen = new Set<string>();

  const importRegex = /^\s*import\s+([a-zA-Z_][a-zA-Z0-9_]*(?:\s*,\s*[a-zA-Z_][a-zA-Z0-9_]*)*)/gm;
  const fromRegex = /^\s*from\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+import/gm;

  let match: RegExpExecArray | null;

  // Match "import X, Y, Z"
  while ((match = importRegex.exec(code)) !== null) {
    const names = match[1].split(/\s*,\s*/);
    for (const name of names) {
      const pkg = name.trim().split('.')[0];
      if (pkg && !STDLIB_MODULES.has(pkg) && !seen.has(pkg)) {
        seen.add(pkg);
        packages.push(pkg);
      }
    }
  }

  // Match "from X import ..."
  while ((match = fromRegex.exec(code)) !== null) {
    const pkg = match[1].trim().split('.')[0];
    if (pkg && !STDLIB_MODULES.has(pkg) && !seen.has(pkg)) {
      seen.add(pkg);
      packages.push(pkg);
    }
  }

  return packages;
}

function guessMimeType(filename: string): string {
  const ext = extname(filename).toLowerCase();
  switch (ext) {
    case '.txt': return 'text/plain';
    case '.json': return 'application/json';
    case '.csv': return 'text/csv';
    case '.html': return 'text/html';
    case '.htm': return 'text/html';
    case '.xml': return 'application/xml';
    case '.py': return 'text/x-python';
    case '.png': return 'image/png';
    case '.jpg': return 'image/jpeg';
    case '.jpeg': return 'image/jpeg';
    case '.gif': return 'image/gif';
    case '.svg': return 'image/svg+xml';
    case '.pdf': return 'application/pdf';
    case '.md': return 'text/markdown';
    default: return 'application/octet-stream';
  }
}

const RUNNER_SCRIPT = `#!/bin/sh
cd /workspace
PYTHONPATH=/workspace/lib python script.py > stdout.txt 2> stderr.txt
echo $? > exitcode.txt
`;

const EXCLUDED_FILES = new Set([
  'script.py',
  'requirements.txt',
  'run.sh',
  'stdout.txt',
  'stderr.txt',
  'exitcode.txt',
  'pip.log'
]);

/**
 * Run a Docker container with polling-based wait and timeout support.
 * Returns true if the container completed normally, false if it was killed due to timeout.
 */
async function runContainerWithTimeout(
  docker: Docker,
  image: string,
  cmd: string[],
  binds: string[],
  timeoutMs: number,
  extraHostConfig?: Record<string, unknown>
): Promise<{ completed: boolean; container: import('dockerode').Container }> {
  const container = await docker.createContainer({
    Image: image,
    Cmd: cmd,
    WorkingDir: '/workspace',
    HostConfig: {
      Binds: binds,
      AutoRemove: true,
      ...extraHostConfig
    }
  });

  let timedOut = false;

  await container.start();

  const timeoutId = setTimeout(async () => {
    timedOut = true;
    try {
      await container.kill();
    } catch {
      // Container may have already exited
    }
  }, timeoutMs);

  // Poll container state instead of using container.wait() for better compatibility
  while (true) {
    try {
      const info = await container.inspect();
      if (!info.State.Running) {
        break;
      }
    } catch {
      // Container may have been removed by AutoRemove
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  clearTimeout(timeoutId);

  return { completed: !timedOut, container };
}

export async function executeInSandbox(options: SandboxOptions): Promise<SandboxResult> {
  const {
    code,
    timeoutMs = 60000,
    memoryLimitMb = 512,
    cpuLimit = 1,
    saveArtifacts = false
  } = options;

  // Verify Docker is reachable
  const docker = new Docker();
  try {
    await docker.ping();
  } catch {
    throw new DockerSandboxError(
      'Docker is not available. Please ensure Docker Engine is running.',
      'ERR_DOCKER_UNAVAILABLE'
    );
  }

  // Create temporary workspace directory
  const tempDir = mkdtempSync(join(tmpdir(), 'python-sandbox-'));

  try {
    // Write the user's Python script
    writeFileSync(join(tempDir, 'script.py'), code, 'utf-8');

    // Auto-detect imports and write requirements.txt
    const packages = extractImports(code);
    const requirements = packages.length > 0 ? packages.join('\n') + '\n' : '';
    writeFileSync(join(tempDir, 'requirements.txt'), requirements, 'utf-8');

    // Write the runner shell script
    writeFileSync(join(tempDir, 'run.sh'), RUNNER_SCRIPT, 'utf-8');

    const bind = [`${tempDir}:/workspace:rw`];

    // Stage 1: Install packages with network access if needed
    if (packages.length > 0) {
      const pipResult = await runContainerWithTimeout(
        docker,
        'python:3.11-slim',
        ['pip', 'install', '-r', '/workspace/requirements.txt', '-t', '/workspace/lib', '--no-cache-dir'],
        bind,
        timeoutMs
      );

      if (!pipResult.completed) {
        throw new DockerSandboxError(
          'Sandbox execution timed out during package installation.',
          'ERR_SANDBOX_TIMEOUT'
        );
      }
    }

    // Stage 2: Execute code with network disabled and resource limits
    const startTime = Date.now();
    const execResult = await runContainerWithTimeout(
      docker,
      'python:3.11-slim',
      ['sh', '/workspace/run.sh'],
      bind,
      timeoutMs,
      {
        NetworkMode: 'none',
        CapDrop: ['ALL'],
        Memory: memoryLimitMb * 1024 * 1024,
        NanoCpus: Math.round(cpuLimit * 1e9)
      }
    );

    if (!execResult.completed) {
      throw new DockerSandboxError(
        'Sandbox execution timed out.',
        'ERR_SANDBOX_TIMEOUT'
      );
    }

    const executionTimeMs = Date.now() - startTime;

    // Read stdout, stderr, and exit code from files
    let stdout = '';
    let stderr = '';
    let exitCodeRaw = '0';
    try { stdout = readFileSync(join(tempDir, 'stdout.txt'), 'utf-8'); } catch {}
    try { stderr = readFileSync(join(tempDir, 'stderr.txt'), 'utf-8'); } catch {}
    try { exitCodeRaw = readFileSync(join(tempDir, 'exitcode.txt'), 'utf-8'); } catch {}
    const exitCode = Number(exitCodeRaw.toString().trim()) || 0;

    // Collect artifacts if requested
    let artifacts: Array<{ name: string; content: string; mimeType: string }> = [];
    if (saveArtifacts) {
      const entries = readdirSync(tempDir);
      for (const entry of entries) {
        if (EXCLUDED_FILES.has(entry)) continue;
        const filePath = join(tempDir, entry);
        const stat = statSync(filePath);
        if (stat.isFile()) {
          const content = readFileSync(filePath, 'utf-8');
          artifacts.push({
            name: entry,
            content,
            mimeType: guessMimeType(entry)
          });
        }
      }
    }

    return {
      stdout: stdout.toString(),
      stderr: stderr.toString(),
      exit_code: exitCode,
      execution_time_ms: executionTimeMs,
      artifacts
    };
  } finally {
    // Clean up the temporary directory
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}
