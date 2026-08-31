// Runs Stryker mutation testing against the project mounted (read-only) at /project.
// Everything Stryker needs to write (a fresh node_modules install, its own temp
// sandbox, the mutation report) happens in /workspace instead, which is copied
// from /project so the host's checkout is never modified.
//
// MUTATION_SUBPROJECT_PATH (relative to /project, defaults to '.') selects the
// package to test inside a monorepo — mirroring the ESLINT_SUBPROJECT_PATH
// convention used by the other Docker-based aspects.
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
const REPORT_RELATIVE_PATH = 'reports/mutation/mutation.json';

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
const mutableExtensions = ['.jsx', '.tsx', '.js', '.ts', '.mjs', '.cjs', '.vue'];
const excludedBaseSuffixes = ['.test', '.spec', '.d', '.stories'];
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

function detectSourceDirs(dir) {
  return sourceDirCandidates.filter((candidate) => fs.existsSync(path.join(dir, candidate)));
}

function isMutableCandidateFile(fileName) {
  const extension = mutableExtensions.find((candidate) => fileName.endsWith(candidate));
  if (!extension) return false;
  const base = fileName.slice(0, fileName.length - extension.length);
  return !excludedBaseSuffixes.some((suffix) => base.endsWith(suffix));
}

function walkForMutableFile(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (walkForMutableFile(entryPath)) return true;
    } else if (entry.isFile() && isMutableCandidateFile(entry.name)) {
      return true;
    }
  }
  return false;
}

function hasMutableFiles(projectDir, sourceDirs) {
  const searchRoots =
    sourceDirs.length > 0 ? sourceDirs.map((dir) => path.join(projectDir, dir)) : [projectDir];
  return searchRoots.some((searchRoot) => walkForMutableFile(searchRoot));
}

function buildMutatePatterns(projectDir) {
  const existingDirs = detectSourceDirs(projectDir);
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

function writeStrykerConfig(projectDir, testRunner) {
  const config = {
    $schema: './node_modules/@stryker-mutator/core/schema/stryker-schema.json',
    packageManager: 'npm',
    testRunner,
    reporters: ['json'],
    mutate: buildMutatePatterns(projectDir),
    concurrency: 2,
    timeoutMS: 60_000,
    ignoreStatic: true,
  };
  fs.writeFileSync(path.join(projectDir, 'stryker.config.json'), JSON.stringify(config, null, 2));
}

function packageManagerNameFrom(packageJson) {
  const declared = packageJson && packageJson.packageManager;
  if (typeof declared !== 'string') return undefined;
  const name = declared.split('@')[0];
  return name === 'pnpm' || name === 'yarn' || name === 'npm' ? name : undefined;
}

function detectPackageManager(installRoot, installRootPackageJson, subProjectPackageJson) {
  const declared =
    packageManagerNameFrom(installRootPackageJson) ?? packageManagerNameFrom(subProjectPackageJson);
  if (declared) return declared;
  if (fs.existsSync(path.join(installRoot, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(installRoot, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

function installCommandFor(packageManager) {
  switch (packageManager) {
    case 'pnpm':
      return 'corepack pnpm install --no-frozen-lockfile';
    case 'yarn':
      return 'corepack yarn install';
    default:
      return 'npm install --no-audit --no-fund';
  }
}

function hasWorkspacesField(packageJson) {
  const workspaces = packageJson && packageJson.workspaces;
  return Array.isArray(workspaces) || (typeof workspaces === 'object' && workspaces !== null);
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
  const subProjectPath = process.env.MUTATION_SUBPROJECT_PATH || '.';
  const projectSubDir = path.join(PROJECT_DIR, subProjectPath);

  const subProjectPackageJson = readJson(path.join(projectSubDir, 'package.json'));
  if (!subProjectPackageJson) {
    emit({ status: 'skipped', reason: 'No package.json found at the project root.' });
    return;
  }

  const testRunner = detectTestRunner(subProjectPackageJson);
  if (!testRunner) {
    emit({
      status: 'skipped',
      reason: 'No supported test runner detected (Stryker support here covers Jest and Vitest).',
    });
    return;
  }

  log('Copying project into a writable workspace...');
  copyProjectToWorkspace();

  const workspaceSubDir = path.join(WORKSPACE_DIR, subProjectPath);
  const sourceDirs = detectSourceDirs(workspaceSubDir);
  if (!hasMutableFiles(workspaceSubDir, sourceDirs)) {
    emit({ status: 'skipped', reason: 'No mutable source files found to mutation test.' });
    return;
  }

  const rootPackageJson = readJson(path.join(WORKSPACE_DIR, 'package.json'));
  const installRoot =
    subProjectPath !== '.' && hasWorkspacesField(rootPackageJson) ? WORKSPACE_DIR : workspaceSubDir;
  const packageManager = detectPackageManager(installRoot, rootPackageJson, subProjectPackageJson);

  try {
    log(`Installing project dependencies with ${packageManager}...`);
    run(installCommandFor(packageManager), installRoot);

    const runnerPackage =
      testRunner === 'vitest' ? '@stryker-mutator/vitest-runner' : '@stryker-mutator/jest-runner';
    log(`Installing Stryker (${testRunner} runner)...`);
    run(
      `npm install --no-audit --no-fund --no-save @stryker-mutator/core ${runnerPackage}`,
      workspaceSubDir,
    );
  } catch (error) {
    emit({
      status: 'error',
      message: `Failed to install dependencies: ${error.message}\n${error.stderr ?? ''}`,
    });
    return;
  }

  const hasExistingConfig = strykerConfigNames.some((name) =>
    fs.existsSync(path.join(workspaceSubDir, name)),
  );
  if (!hasExistingConfig) {
    log('No Stryker config found — generating one from the project layout.');
    writeStrykerConfig(workspaceSubDir, testRunner);
  }

  log('Running Stryker (this can take a while)...');
  try {
    run(
      `npx stryker run --reporters json --jsonReporter.fileName ${REPORT_RELATIVE_PATH}`,
      workspaceSubDir,
    );
  } catch (error) {
    // Stryker exits non-zero when the mutation score is below a configured break
    // threshold even though the report was written successfully, so a thrown
    // error here does not necessarily mean the run failed — fall through and
    // check for the report file before giving up.
    log(`Stryker exited with an error, checking for a report anyway: ${error.message}`);
  }

  const report = readJson(path.join(workspaceSubDir, REPORT_RELATIVE_PATH));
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
