import { execSync } from 'node:child_process';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  isDockerAvailable,
  isDockerRunning,
  buildDockerImage,
  imageExists,
  runDockerContainer,
  ensureDockerImage,
  getDockerUnavailableReason,
  resetDockerStatusCache,
} from './docker';

vi.mock('node:child_process');

describe('docker utils', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(execSync).mockReturnValue('');
  });

  describe('isDockerAvailable', () => {
    it('should return true when docker --version succeeds', () => {
      vi.mocked(execSync).mockReturnValue('Docker version 20.10.7, build f0df350');
      expect(isDockerAvailable()).toBe(true);
      expect(execSync).toHaveBeenCalledWith('docker --version', { stdio: 'ignore' });
    });

    it('should return false when docker --version fails', () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('Command failed');
      });
      expect(isDockerAvailable()).toBe(false);
    });
  });

  describe('getDockerUnavailableReason', () => {
    beforeEach(() => {
      resetDockerStatusCache();
    });

    it('returns undefined when Docker is installed and running', () => {
      expect(getDockerUnavailableReason()).toBeUndefined();
    });

    it('explains that Docker is not installed', () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('command not found');
      });
      expect(getDockerUnavailableReason()).toContain('not installed');
    });

    it('explains that the Docker daemon is not running', () => {
      vi.mocked(execSync).mockImplementation((command) => {
        if (command === 'docker info') throw new Error('Cannot connect to the Docker daemon');
        return '';
      });
      expect(getDockerUnavailableReason()).toContain('daemon is not running');
    });

    it('detects Docker once and reuses the result', () => {
      getDockerUnavailableReason();
      getDockerUnavailableReason();
      expect(execSync).toHaveBeenCalledTimes(2); // docker --version + docker info, once
    });
  });

  describe('isDockerRunning', () => {
    it('should return true when docker info succeeds', () => {
      vi.mocked(execSync).mockReturnValue('');
      expect(isDockerRunning()).toBe(true);
      expect(execSync).toHaveBeenCalledWith('docker info', { stdio: 'ignore' });
    });

    it('should return false when docker info fails', () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('Command failed');
      });
      expect(isDockerRunning()).toBe(false);
    });
  });

  describe('imageExists', () => {
    it('should return true when docker image inspect succeeds', () => {
      vi.mocked(execSync).mockReturnValue('');
      expect(imageExists('test-image')).toBe(true);
      expect(execSync).toHaveBeenCalledWith('docker image inspect test-image', {
        stdio: 'ignore',
      });
    });

    it('should return false when docker image inspect fails', () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('Command failed');
      });
      expect(imageExists('test-image')).toBe(false);
    });
  });

  describe('buildDockerImage', () => {
    it('should build docker image with correct arguments', () => {
      const dockerfilePath = '/path/to/Dockerfile';
      const imageName = 'test-image';

      buildDockerImage(dockerfilePath, imageName);

      expect(execSync).toHaveBeenCalledWith(
        'docker build -t test-image -f /path/to/Dockerfile /path/to',
        { stdio: 'inherit' },
      );
    });

    it('should throw error when build fails', () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('Build failed');
      });

      expect(() => {
        buildDockerImage('/path/to/Dockerfile', 'test-image');
      }).toThrow('Failed to build Docker image: Build failed');
    });
  });

  describe('runDockerContainer', () => {
    it('should run docker container with correct arguments', () => {
      const imageName = 'test-image';
      const projectPath = '/project/path';
      const environment = { KEY: 'value', ESCAPE: "val'ue" };

      runDockerContainer(imageName, projectPath, environment);

      const expectedCommand = String.raw`docker run --rm -e KEY='value' -e ESCAPE='val'\''ue' -v "/project/path:/project:ro" test-image`;

      expect(execSync).toHaveBeenCalledWith(expectedCommand, expect.any(Object));
    });

    it('should throw error when run fails', () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('Run failed');
      });

      expect(() => {
        runDockerContainer('test-image', '/project/path');
      }).toThrowErrorMatchingSnapshot();
    });

    it('should default to a 10-minute timeout', () => {
      runDockerContainer('test-image', '/project/path');

      expect(execSync).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ timeout: 10 * 60 * 1000 }),
      );
    });

    it('should honor a custom timeout when provided', () => {
      runDockerContainer('test-image', '/project/path', {}, { timeoutMs: 30 * 60 * 1000 });

      expect(execSync).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ timeout: 30 * 60 * 1000 }),
      );
    });

    it('should pass stdin input with -i and pipe stdio, without embedding it in the command', () => {
      runDockerContainer('test-image', '/project/path', {}, { stdinInput: '{"large":"payload"}' });

      const expectedCommand = 'docker run --rm -i -v "/project/path:/project:ro" test-image';

      expect(execSync).toHaveBeenCalledWith(
        expectedCommand,
        expect.objectContaining({
          stdio: ['pipe', 'pipe', 'pipe'],
          input: '{"large":"payload"}',
        }),
      );
    });

    it('should not add -i or pipe stdin when no stdin input is given', () => {
      runDockerContainer('test-image', '/project/path');

      const [command, options] = vi.mocked(execSync).mock.calls[0] ?? [];
      expect((command ?? '').split(' ')).not.toContain('-i');
      expect(options).toMatchObject({ stdio: ['ignore', 'pipe', 'pipe'] });
    });
  });

  describe('ensureDockerImage', () => {
    it('should throw if docker is not available', () => {
      vi.mocked(execSync).mockImplementation((cmd) => {
        if (typeof cmd === 'string' && cmd.includes('version')) {
          throw new Error('No docker');
        }
        return '';
      });

      expect(() => {
        ensureDockerImage('Dockerfile');
      }).toThrow('Docker is not installed');
    });

    it('should throw if docker is not running', () => {
      vi.mocked(execSync).mockImplementation((cmd) => {
        if (typeof cmd === 'string' && cmd.includes('info')) {
          throw new Error('No daemon');
        }
        return '';
      });

      expect(() => {
        ensureDockerImage('Dockerfile');
      }).toThrow('Docker daemon is not running');
    });

    it('should build image if it does not exist', () => {
      // isDockerAvailable -> true
      // isDockerRunning -> true
      // imageExists -> false
      vi.mocked(execSync).mockImplementation((cmd) => {
        if (typeof cmd === 'string' && cmd.includes('inspect')) {
          throw new Error('Image not found');
        }
        return '';
      });

      ensureDockerImage('/path/to/Dockerfile', 'test-image');

      expect(execSync).toHaveBeenCalledWith(
        expect.stringContaining('docker build'),
        expect.any(Object),
      );
    });

    it('should not build image if it exists and force is false', () => {
      // isDockerAvailable -> true
      // isDockerRunning -> true
      // imageExists -> true
      vi.mocked(execSync).mockReturnValue('');

      ensureDockerImage('/path/to/Dockerfile', 'test-image');

      expect(execSync).not.toHaveBeenCalledWith(
        expect.stringContaining('docker build'),
        expect.any(Object),
      );
    });

    it('should build image if force is true even if it exists', () => {
      // isDockerAvailable -> true
      // isDockerRunning -> true
      // imageExists -> true
      vi.mocked(execSync).mockReturnValue('');

      ensureDockerImage('/path/to/Dockerfile', 'test-image', true);

      expect(execSync).toHaveBeenCalledWith(
        expect.stringContaining('docker build'),
        expect.any(Object),
      );
    });
  });
});
