import { describe, it, expect } from 'vitest';
import { DockerSandboxError } from '../../src/lib/docker-sandbox.js';

describe('docker-sandbox error class', () => {
  it('has code and message properties', () => {
    const err = new DockerSandboxError('test', 'ERR_TEST');
    expect(err.code).toBe('ERR_TEST');
    expect(err.message).toBe('test');
    expect(err.name).toBe('DockerSandboxError');
  });
});

// Integration tests against live Docker are in tests/tools/python.test.ts

