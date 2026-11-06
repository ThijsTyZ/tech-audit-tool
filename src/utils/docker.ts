import { execSync } from 'node:child_process';
import path from 'node:path';

export interface DockerOptions {
  imageName?: string;
  containerName?: string;
}

/**
 * Check if Docker is available on the system
 */
export function isDockerAvailable(): boolean {
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    execSync('docker --version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if Docker daemon is running
 */
export function isDockerRunning(): boolean {
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    execSync('docker info', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let cachedDockerStatus: { readonly unavailableReason: string | undefined } | undefined;

/**
 * Why Docker cannot be used right now (not installed, or the daemon is not running), or
 * `undefined` when it can. Detected once per process; Docker-based aspects are skipped
 * instead of failing when this returns a reason.
 */
export function getDockerUnavailableReason(): string | undefined {
  if (cachedDockerStatus === undefined) {
    let unavailableReason: string | undefined;
    if (!isDockerAvailable()) {
      unavailableReason = 'Docker is not installed (https://www.docker.com/get-started)';
    } else if (!isDockerRunning()) {
      unavailableReason = 'Docker is installed but its daemon is not running';
    }
    cachedDockerStatus = { unavailableReason };
  }
  return cachedDockerStatus.unavailableReason;
}

/** Forgets the detected Docker status, so the next call detects it again (for tests). */
export function resetDockerStatusCache(): void {
  cachedDockerStatus = undefined;
}

/**
 * Build Docker image for ESLint audit
 */
export function buildDockerImage(dockerfilePath: string, imageName = 'eslint-audit:latest'): void {
  const dockerDirectory = path.dirname(dockerfilePath);

  try {
    // eslint-disable-next-line no-console
    console.log(`Building Docker image: ${imageName}...`);
    // eslint-disable-next-line sonarjs/os-command
    execSync(`docker build -t ${imageName} -f ${dockerfilePath} ${dockerDirectory}`, {
      stdio: 'inherit',
    });
    // eslint-disable-next-line no-console
    console.log(`Docker image built successfully: ${imageName}`);
  } catch (error) {
    throw new Error(`Failed to build Docker image: ${(error as Error).message}`);
  }
}

/**
 * Check if Docker image exists
 */
export function imageExists(imageName: string): boolean {
  try {
    // eslint-disable-next-line sonarjs/os-command
    execSync(`docker image inspect ${imageName}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Run Docker container and return output. When `stdinInput` is provided, it is
 * streamed to the container's stdin (with `-i`) instead of being embedded in
 * the command line — large payloads passed as `-e` values or CLI arguments
 * risk exceeding the OS's single-argument/command-line length limit (e.g.
 * Linux's 128KiB `MAX_ARG_STRLEN`), which stdin isn't subject to.
 */
const defaultDockerTimeoutMs = 10 * 60 * 1000;

export interface RunDockerContainerOptions {
  readonly timeoutMs?: number;
  readonly stdinInput?: string;
}

export function runDockerContainer(
  imageName: string,
  projectPath: string,
  environmentVariables: Readonly<Record<string, string>> = {},
  options: RunDockerContainerOptions = {},
): string {
  const { timeoutMs: dockerTimeoutMs = defaultDockerTimeoutMs, stdinInput } = options;
  try {
    // Build environment variable flags
    const environmentFlags = Object.entries(environmentVariables)
      .map(([key, value]) => {
        // Escape value for shell by wrapping in single quotes and escaping any single quotes
        const escapedValue = value.replaceAll("'", String.raw`'\''`);
        return `-e ${key}='${escapedValue}'`;
      })
      .join(' ');

    const command: ReadonlyArray<string> = [
      'docker run --rm',
      stdinInput === undefined ? '' : '-i',
      environmentFlags,
      `-v "${projectPath}:/project:ro"`,
      imageName,
    ];

    const finalCommand = command.filter(Boolean).join(' ');

    // eslint-disable-next-line sonarjs/os-command
    return execSync(finalCommand, {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024, // 50MB buffer
      timeout: dockerTimeoutMs,
      stdio: stdinInput === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      input: stdinInput,
    });
  } catch (error) {
    const execError = error as {
      stdout?: string;
      stderr?: string;
      message: string;
      signal?: string;
    };
    const dockerTimeoutMinutes = dockerTimeoutMs / 60 / 1000;
    const isTimeout = execError.signal === 'SIGTERM';
    const prefix = isTimeout
      ? `Docker container timed out after ${dockerTimeoutMinutes} minutes`
      : 'Docker container failed';
    throw new Error(
      `${prefix}: ${execError.message}\nStdout: ${execError.stdout ?? ''}\nStderr: ${execError.stderr ?? ''}`,
    );
  }
}

/**
 * Ensure Docker image is built and ready
 */
export function ensureDockerImage(
  dockerfilePath: string,
  imageName = 'eslint-audit:latest',
  force = false,
): void {
  if (!isDockerAvailable()) {
    throw new Error(
      'Docker is not installed. Please install Docker from https://www.docker.com/get-started',
    );
  }

  if (!isDockerRunning()) {
    throw new Error('Docker daemon is not running. Please start Docker and try again.');
  }

  if (force || !imageExists(imageName)) {
    buildDockerImage(dockerfilePath, imageName);
  }
}
