import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  detectProjectProfile,
  formatProfileSummary,
  type ProjectProfile,
} from './ProjectProfileDetector';

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  access: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  default: {
    readFile: mocks.readFile,
    access: mocks.access,
    stat: mocks.stat,
  },
}));

function makePackageJson(
  dependencies: Record<string, string> = {},
  devDependencies: Record<string, string> = {},
): string {
  return JSON.stringify({ dependencies, devDependencies });
}

describe('ProjectProfileDetector', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: no files exist
    mocks.access.mockRejectedValue(new Error('ENOENT'));
    mocks.stat.mockRejectedValue(new Error('ENOENT'));
    mocks.readFile.mockRejectedValue(new Error('ENOENT'));
  });

  describe('detectProjectProfile', () => {
    it('should detect a React + TypeScript project', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(
            makePackageJson(
              { react: '^18.0.0', 'react-dom': '^18.0.0' },
              { typescript: '^5.0.0', eslint: '^8.0.0', prettier: '^3.0.0', vitest: '^1.0.0' },
            ),
          );
        }
        return Promise.reject(new Error('ENOENT'));
      });

      // tsconfig.json exists
      mocks.access.mockImplementation((filePath: string) => {
        if (filePath.endsWith('tsconfig.json')) return Promise.resolve();
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/project');

      expect(profile.hasReact).toBe(true);
      expect(profile.hasTypeScript).toBe(true);
      expect(profile.hasUi).toBe(true);
      expect(profile.hasEslint).toBe(true);
      expect(profile.hasPrettier).toBe(true);
      expect(profile.hasTestingSetup).toBe(true);
      expect(profile.hasVue).toBe(false);
      expect(profile.hasAngular).toBe(false);
      expect(profile.hasServer).toBe(false);
      expect(profile.hasDocker).toBe(false);
    });

    it('should detect a Vue project', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({ vue: '^3.0.0' }, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/vue-project');

      expect(profile.hasVue).toBe(true);
      expect(profile.hasUi).toBe(true);
      expect(profile.hasReact).toBe(false);
    });

    it('should detect a Next.js project', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(
            makePackageJson({ react: '^18.0.0', 'react-dom': '^18.0.0', next: '^14.0.0' }, {}),
          );
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/nextjs-project');

      expect(profile.hasReact).toBe(true);
      expect(profile.hasNextJs).toBe(true);
      expect(profile.hasUi).toBe(true);
    });

    it('should detect a server-side project with Docker', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({ express: '^4.0.0' }, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      mocks.access.mockImplementation((filePath: string) => {
        if (filePath.endsWith('Dockerfile')) return Promise.resolve();
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/server-project');

      expect(profile.hasServer).toBe(true);
      expect(profile.hasDocker).toBe(true);
      expect(profile.hasUi).toBe(false);
    });

    it.each([
      '@apollo/server',
      'apollo-server',
      'apollo-server-express',
      'apollo-server-fastify',
      'graphql-yoga',
      'mercurius',
      'express-graphql',
    ])('should detect hasServer for the GraphQL server dependency %s', async (dependencyName) => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({ [dependencyName]: '^1.0.0' }, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });
      mocks.access.mockImplementation(() => Promise.reject(new Error('ENOENT')));

      const profile = await detectProjectProfile('/test/graphql-server-project');

      expect(profile.hasServer).toBe(true);
    });

    it('should detect a CLI-only JavaScript project', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({}, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/cli-project');

      expect(profile.hasTypeScript).toBe(false);
      expect(profile.hasUi).toBe(false);
      expect(profile.hasServer).toBe(false);
      expect(profile.hasReact).toBe(false);
      expect(profile.hasVue).toBe(false);
      expect(profile.hasDocker).toBe(false);
    });

    it('should detect TypeScript via tsconfig.json even without the dependency', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({}, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      mocks.access.mockImplementation((filePath: string) => {
        if (filePath.endsWith('tsconfig.json')) return Promise.resolve();
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/ts-project');

      expect(profile.hasTypeScript).toBe(true);
    });

    it('should detect CI pipeline via .github/workflows directory', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({}, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      mocks.stat.mockImplementation((filePath: string) => {
        if (filePath.includes('.github/workflows')) {
          return Promise.resolve({ isFile: () => false, isDirectory: () => true });
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/ci-project');

      expect(profile.hasCiPipeline).toBe(true);
    });

    it('should detect Lodash dependency', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({ lodash: '^4.0.0' }, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/lodash-project');

      expect(profile.hasLodash).toBe(true);
    });

    it('should detect AI SDK dependencies', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({ openai: '^4.0.0' }, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/ai-project');

      expect(profile.hasAiSdk).toBe(true);
    });

    it('should handle missing package.json gracefully', async () => {
      const profile = await detectProjectProfile('/test/empty-project');

      expect(profile.hasReact).toBe(false);
      expect(profile.hasTypeScript).toBe(false);
      expect(profile.hasUi).toBe(false);
      expect(profile.hasServer).toBe(false);
    });

    it('should detect ESLint from config file when not in dependencies', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(makePackageJson({}, {}));
        }
        return Promise.reject(new Error('ENOENT'));
      });

      mocks.access.mockImplementation((filePath: string) => {
        if (filePath.endsWith('eslint.config.js')) return Promise.resolve();
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/eslint-config-project');

      expect(profile.hasEslint).toBe(true);
    });

    it('should detect Angular project', async () => {
      mocks.readFile.mockImplementation((filePath: string) => {
        if (filePath.endsWith('package.json')) {
          return Promise.resolve(
            makePackageJson({ '@angular/core': '^17.0.0' }, { typescript: '^5.0.0' }),
          );
        }
        return Promise.reject(new Error('ENOENT'));
      });

      const profile = await detectProjectProfile('/test/angular-project');

      expect(profile.hasAngular).toBe(true);
      expect(profile.hasUi).toBe(true);
      expect(profile.hasTypeScript).toBe(true);
    });
  });

  describe('formatProfileSummary', () => {
    it('should format React + TypeScript project', () => {
      const profile: ProjectProfile = {
        hasReact: true,
        hasVue: false,
        hasAngular: false,
        hasSvelte: false,
        hasNextJs: false,
        hasNuxt: false,
        hasTypeScript: true,
        hasUi: true,
        hasServer: false,
        hasDocker: false,
        hasLodash: false,
        hasTestingSetup: true,
        hasCiPipeline: false,
        hasEslint: true,
        hasPrettier: true,
        hasAiSdk: false,
      };

      expect(formatProfileSummary(profile)).toBe('React + TypeScript (ESLint, Prettier, Tests)');
    });

    it('should format Next.js project (shows Next.js instead of React)', () => {
      const profile: ProjectProfile = {
        hasReact: true,
        hasVue: false,
        hasAngular: false,
        hasSvelte: false,
        hasNextJs: true,
        hasNuxt: false,
        hasTypeScript: true,
        hasUi: true,
        hasServer: false,
        hasDocker: true,
        hasLodash: false,
        hasTestingSetup: false,
        hasCiPipeline: true,
        hasEslint: false,
        hasPrettier: false,
        hasAiSdk: false,
      };

      expect(formatProfileSummary(profile)).toBe('Next.js + TypeScript (Docker, CI/CD)');
    });

    it('should format plain JavaScript project', () => {
      const profile: ProjectProfile = {
        hasReact: false,
        hasVue: false,
        hasAngular: false,
        hasSvelte: false,
        hasNextJs: false,
        hasNuxt: false,
        hasTypeScript: false,
        hasUi: false,
        hasServer: false,
        hasDocker: false,
        hasLodash: false,
        hasTestingSetup: false,
        hasCiPipeline: false,
        hasEslint: false,
        hasPrettier: false,
        hasAiSdk: false,
      };

      expect(formatProfileSummary(profile)).toBe('JavaScript');
    });

    it('should format server project with Docker and AI SDK', () => {
      const profile: ProjectProfile = {
        hasReact: false,
        hasVue: false,
        hasAngular: false,
        hasSvelte: false,
        hasNextJs: false,
        hasNuxt: false,
        hasTypeScript: true,
        hasUi: false,
        hasServer: true,
        hasDocker: true,
        hasLodash: false,
        hasTestingSetup: true,
        hasCiPipeline: true,
        hasEslint: true,
        hasPrettier: false,
        hasAiSdk: true,
      };

      expect(formatProfileSummary(profile)).toBe(
        'TypeScript + Server (ESLint, Docker, Tests, CI/CD, AI SDK)',
      );
    });

    it('should format Nuxt project (shows Nuxt instead of Vue)', () => {
      const profile: ProjectProfile = {
        hasReact: false,
        hasVue: true,
        hasAngular: false,
        hasSvelte: false,
        hasNextJs: false,
        hasNuxt: true,
        hasTypeScript: true,
        hasUi: true,
        hasServer: false,
        hasDocker: false,
        hasLodash: false,
        hasTestingSetup: false,
        hasCiPipeline: false,
        hasEslint: false,
        hasPrettier: false,
        hasAiSdk: false,
      };

      expect(formatProfileSummary(profile)).toBe('Nuxt + TypeScript');
    });
  });
});
