// Runs Stryker mutation testing against the project mounted (read-only) at /project.
// Everything Stryker needs to write (a fresh node_modules install, its own temp
// sandbox, the mutation report) happens in /workspace instead, which is copied
// from /project so the host's checkout is never modified.
//
// Always prints exactly one line of JSON to stdout as the last thing it does:
//   { status: 'skipped', reason }                                   — unsupported project
//   { status: 'error', message }                                    — install/run failure
//   { status: 'success', mutationScore, killed, survived, timeout,
//     noCoverage, ignored, total, files: [{ filePath, survived, total, examples }] }
//
// Every other diagnostic goes to stderr so it never corrupts that final line.

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const PROJECT_DIR = '/project';
const WORKSPACE_DIR = '/workspace';
const REPORT_PATH = path.join(WORKSPACE_DIR, 'reports', 'mutation', 'mutation.json');

const strykerConfigNames = [
  'stryker.conf.json',
  'stryker.config.json',
  'stryker.conf.js',
  'stryker.config.js',
  'stryker.conf.mjs',
  'stryker.config.mjs',
  '.stryker.conf.js',
];

const sourceDirCandidates = ['src', 'lib', 'app', 'components', 'pages'];
const maxExamplesPerFile = 5;

function log(message) {
  process.stderr.write(`[stryker-runner] ${message}\n`);
}

function emit(result) {
  process.stdout.write(JSON.stringify(result));
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return undefined;
  }
}

function detectTestRunner(packageJson) {
  const dependencies = {
    ...(packageJson.dependencies ?? {}),
    ...(packageJson.devDependencies ?? {}),
  };
  if (dependencies['vitest']) return 'vitest';
  if (dependencies['jest'] || dependencies['@jest/core'] || dependencies['ts-jest']) return 'jest';
  return undefined;
}

function run(command, cwd) {
  return execSync(command, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 20 * 1024 * 1024,
  });
}

function copyProjectToWorkspace() {
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  const excludes = ['node_modules', '.git', 'dist', 'build', 'coverage', '.stryker-tmp']
    .map((name) => `--exclude=${name}`)
    .join(' ');
  execSync(`tar -C ${PROJECT_DIR} ${excludes} -cf - . | tar -C ${WORKSPACE_DIR} -xf -`, {
    stdio: ['ignore', 'ignore', 'pipe'],
    shell: '/bin/sh',
  });
}

function buildMutatePatterns(workspaceDir) {
  const existingDirs = sourceDirCandidates.filter((dir) =>
    fs.existsSync(path.join(workspaceDir, dir)),
  );
  const roots = existingDirs.length > 0 ? existingDirs : ['.'];
  const patterns = roots.map((dir) =>
    dir === '.' ? '**/*.{js,jsx,ts,tsx,mjs,cjs,vue}' : `${dir}/**/*.{js,jsx,ts,tsx,mjs,cjs,vue}`,
  );
  return [
    ...patterns,
    '!**/*.test.*',
    '!**/*.spec.*',
    '!**/*.d.ts',
    '!**/*.stories.*',
    '!**/node_modules/**',
    '!**/dist/**',
    '!**/build/**',
    '!**/coverage/**',
  ];
}

function writeStrykerConfig(workspaceDir, testRunner) {
  const config = {
    $schema: './node_modules/@stryker-mutator/core/schema/stryker-schema.json',
    packageManager: 'npm',
    testRunner,
    reporters: ['json'],
    mutate: buildMutatePatterns(workspaceDir),
    concurrency: 2,
    timeoutMS: 60_000,
    ignoreStatic: true,
  };
  fs.writeFileSync(path.join(workspaceDir, 'stryker.config.json'), JSON.stringify(config, null, 2));
}

function summarizeReport(report) {
  const fileEntries = Object.entries(report.files ?? {});
  const counts = {
    killed: 0,
    survived: 0,
    timeout: 0,
    noCoverage: 0,
    ignored: 0,
    compileError: 0,
    runtimeError: 0,
  };
  const files = [];

  for (const [filePath, fileData] of fileEntries) {
    const mutants = fileData.mutants ?? [];
    const survivedMutants = [];

    for (const mutant of mutants) {
      switch (mutant.status) {
        case 'Killed':
          counts.killed += 1;
          break;
        case 'Survived':
          counts.survived += 1;
          survivedMutants.push(mutant);
          break;
        case 'Timeout':
          counts.timeout += 1;
          break;
        case 'NoCoverage':
          counts.noCoverage += 1;
          break;
        case 'Ignored':
          counts.ignored += 1;
          break;
        case 'CompileError':
          counts.compileError += 1;
          break;
        case 'RuntimeError':
          counts.runtimeError += 1;
          break;
        default:
          break;
      }
    }

    if (survivedMutants.length > 0) {
      files.push({
        filePath,
        survived: survivedMutants.length,
        total: mutants.length,
        examples: survivedMutants.slice(0, maxExamplesPerFile).map((mutant) => ({
          mutatorName: mutant.mutatorName,
          line: mutant.location?.start?.line ?? 0,
          description: mutant.description ?? mutant.mutatorName,
        })),
      });
    }
  }

  const total = fileEntries.reduce((sum, [, fileData]) => sum + (fileData.mutants?.length ?? 0), 0);
  const scoredTotal = counts.killed + counts.survived + counts.timeout + counts.noCoverage;
  const mutationScore =
    scoredTotal > 0 ? ((counts.killed + counts.timeout) / scoredTotal) * 100 : 0;

  files.sort((a, b) => b.survived - a.survived);

  return {
    status: 'success',
    mutationScore,
    killed: counts.killed,
    survived: counts.survived,
    timeout: counts.timeout,
    noCoverage: counts.noCoverage,
    ignored: counts.ignored,
    total,
    files,
  };
}

function main() {
  const packageJson = readJson(path.join(PROJECT_DIR, 'package.json'));
  if (!packageJson) {
    emit({ status: 'skipped', reason: 'No package.json found at the project root.' });
    return;
  }

  const testRunner = detectTestRunner(packageJson);
  if (!testRunner) {
    emit({
      status: 'skipped',
      reason: 'No supported test runner detected (Stryker support here covers Jest and Vitest).',
    });
    return;
  }

  log('Copying project into a writable workspace...');
  copyProjectToWorkspace();

  try {
    log('Installing project dependencies...');
    run('npm install --no-audit --no-fund', WORKSPACE_DIR);

    const runnerPackage =
      testRunner === 'vitest' ? '@stryker-mutator/vitest-runner' : '@stryker-mutator/jest-runner';
    log(`Installing Stryker (${testRunner} runner)...`);
    run(
      `npm install --no-audit --no-fund --no-save @stryker-mutator/core ${runnerPackage}`,
      WORKSPACE_DIR,
    );
  } catch (error) {
    emit({
      status: 'error',
      message: `Failed to install dependencies: ${error.message}\n${error.stderr ?? ''}`,
    });
    return;
  }

  const hasExistingConfig = strykerConfigNames.some((name) =>
    fs.existsSync(path.join(WORKSPACE_DIR, name)),
  );
  if (!hasExistingConfig) {
    log('No Stryker config found — generating one from the project layout.');
    writeStrykerConfig(WORKSPACE_DIR, testRunner);
  }

  log('Running Stryker (this can take a while)...');
  try {
    run('npx stryker run --reporters json', WORKSPACE_DIR);
  } catch (error) {
    // Stryker exits non-zero when the mutation score is below a configured break
    // threshold even though the report was written successfully, so a thrown
    // error here does not necessarily mean the run failed — fall through and
    // check for the report file before giving up.
    log(`Stryker exited with an error, checking for a report anyway: ${error.message}`);
  }

  const report = readJson(REPORT_PATH);
  if (!report) {
    emit({ status: 'error', message: 'Stryker did not produce a mutation report.' });
    return;
  }

  emit(summarizeReport(report));
}

try {
  main();
} catch (error) {
  emit({ status: 'error', message: error.message });
}
