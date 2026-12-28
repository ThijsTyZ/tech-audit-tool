import fs from 'node:fs/promises';
import path from 'node:path';

export interface ProjectProfile {
  readonly hasReact: boolean;
  readonly hasVue: boolean;
  readonly hasAngular: boolean;
  readonly hasSvelte: boolean;
  readonly hasNextJs: boolean;
  readonly hasNuxt: boolean;
  readonly hasTypeScript: boolean;
  readonly hasUi: boolean;
  readonly hasServer: boolean;
  readonly hasDocker: boolean;
  readonly hasLodash: boolean;
  readonly hasTestingSetup: boolean;
  readonly hasCiPipeline: boolean;
  readonly hasEslint: boolean;
  readonly hasPrettier: boolean;
  readonly hasAiSdk: boolean;
}

interface PackageJsonDependencies {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

function normalizeDependencyMap(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }

  return value as Readonly<Record<string, string>>;
}

function hasDependency(
  packageJson: PackageJsonDependencies,
  ...names: ReadonlyArray<string>
): boolean {
  const allDependencies = {
    ...normalizeDependencyMap(packageJson.dependencies),
    ...normalizeDependencyMap(packageJson.devDependencies),
  };
  return names.some((name) => name in allDependencies);
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function hasAnyFile(directory: string, patterns: ReadonlyArray<string>): Promise<boolean> {
  for (const pattern of patterns) {
    if (await pathExists(path.join(directory, pattern))) {
      return true;
    }
  }
  return false;
}

async function hasCiFiles(directory: string): Promise<boolean> {
  const ciPaths = [
    '.github/workflows',
    '.gitlab-ci.yml',
    'Jenkinsfile',
    '.circleci/config.yml',
    'azure-pipelines.yml',
    'bitbucket-pipelines.yml',
  ];

  for (const ciPath of ciPaths) {
    const fullPath = path.join(directory, ciPath);
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isFile() || stat.isDirectory()) {
        return true;
      }
    } catch {
      // Path doesn't exist, continue
    }
  }
  return false;
}

export async function detectProjectProfile(projectDirectory: string): Promise<ProjectProfile> {
  let packageJson: PackageJsonDependencies = {};

  try {
    const content = await fs.readFile(path.join(projectDirectory, 'package.json'));
    packageJson = JSON.parse(content.toString('utf8')) as PackageJsonDependencies;
  } catch {
    // No package.json or invalid JSON — profile will be mostly false
  }

  const hasReact = hasDependency(packageJson, 'react', 'react-dom');
  const hasVue = hasDependency(packageJson, 'vue');
  const hasAngular = hasDependency(packageJson, '@angular/core');
  const hasNextJs = hasDependency(packageJson, 'next');
  const hasNuxt = hasDependency(packageJson, 'nuxt');
  const hasSvelte = hasDependency(packageJson, 'svelte');

  const hasTypeScript =
    hasDependency(packageJson, 'typescript') ||
    (await pathExists(path.join(projectDirectory, 'tsconfig.json')));

  const hasServer = hasDependency(
    packageJson,
    'express',
    'fastify',
    '@nestjs/core',
    'koa',
    'hono',
    '@hono/node-server',
    '@apollo/server',
    'apollo-server',
    'apollo-server-express',
    'apollo-server-fastify',
    'graphql-yoga',
    'mercurius',
    'express-graphql',
  );

  const hasDocker = await hasAnyFile(projectDirectory, [
    'Dockerfile',
    'docker-compose.yml',
    'docker-compose.yaml',
  ]);

  const hasLodash = hasDependency(packageJson, 'lodash', 'lodash-es');

  const hasTestingSetup = hasDependency(
    packageJson,
    'vitest',
    'jest',
    '@testing-library/react',
    '@testing-library/vue',
    'cypress',
    'playwright',
    'mocha',
  );

  const hasCiPipeline = await hasCiFiles(projectDirectory);

  const hasEslint =
    hasDependency(packageJson, 'eslint') ||
    (await hasAnyFile(projectDirectory, [
      '.eslintrc',
      '.eslintrc.js',
      '.eslintrc.cjs',
      '.eslintrc.json',
      '.eslintrc.yml',
      '.eslintrc.yaml',
      'eslint.config.js',
      'eslint.config.mjs',
      'eslint.config.cjs',
      'eslint.config.ts',
    ]));

  const hasPrettier =
    hasDependency(packageJson, 'prettier') ||
    (await hasAnyFile(projectDirectory, [
      '.prettierrc',
      '.prettierrc.js',
      '.prettierrc.cjs',
      '.prettierrc.json',
      '.prettierrc.yml',
      '.prettierrc.yaml',
      'prettier.config.js',
      'prettier.config.cjs',
      'prettier.config.mjs',
    ]));

  const hasAiSdk = hasDependency(
    packageJson,
    '@anthropic-ai/sdk',
    'openai',
    '@google/generative-ai',
    'ai',
    '@ai-sdk/openai',
    '@ai-sdk/anthropic',
  );

  const hasUi = hasReact || hasVue || hasAngular || hasSvelte || hasNextJs || hasNuxt;

  return {
    hasReact,
    hasVue,
    hasAngular,
    hasSvelte,
    hasNextJs,
    hasNuxt,
    hasTypeScript,
    hasUi,
    hasServer,
    hasDocker,
    hasLodash,
    hasTestingSetup,
    hasCiPipeline,
    hasEslint,
    hasPrettier,
    hasAiSdk,
  };
}

export function formatProfileSummary(profile: ProjectProfile): string {
  const parts: Array<string> = [];

  if (profile.hasReact && profile.hasNextJs) {
    parts.push('Next.js');
  } else if (profile.hasReact) {
    parts.push('React');
  }

  if (profile.hasVue && profile.hasNuxt) {
    parts.push('Nuxt');
  } else if (profile.hasVue) {
    parts.push('Vue');
  }

  if (profile.hasAngular) {
    parts.push('Angular');
  }

  if (profile.hasSvelte) {
    parts.push('Svelte');
  }

  if (profile.hasTypeScript) {
    parts.push('TypeScript');
  } else {
    parts.push('JavaScript');
  }

  if (profile.hasServer) {
    parts.push('Server');
  }

  const extras: Array<string> = [];
  if (profile.hasEslint) extras.push('ESLint');
  if (profile.hasPrettier) extras.push('Prettier');
  if (profile.hasDocker) extras.push('Docker');
  if (profile.hasTestingSetup) extras.push('Tests');
  if (profile.hasCiPipeline) extras.push('CI/CD');
  if (profile.hasAiSdk) extras.push('AI SDK');

  const mainStack = parts.join(' + ');
  if (extras.length > 0) {
    return `${mainStack} (${extras.join(', ')})`;
  }
  return mainStack;
}
