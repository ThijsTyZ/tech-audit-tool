import { describe, it, expect, vi } from 'vitest';

import { AiReadinessAspect } from './AiReadinessAspect';
import { type AiService } from '../../services/AiService';
import { type AuditContext } from '../../types';

const goodClaudeMd = `# Project Instructions

## Architecture
This project uses a layered architecture with clean boundaries.

## Conventions
- Always use \`const\` over \`let\`
- Never use \`any\` types
- Prefer named exports

## Patterns
\`\`\`typescript
// Good: use branded types
type UserId = Brand<string, 'UserId'>;
\`\`\`

## Rules
- Run tests before committing
- Follow the established patterns
`;

const goodReadme = `# My Project

A comprehensive web application for managing widgets.

## Getting Started

### Installation
\`\`\`bash
npm install
\`\`\`

### Setup
1. Clone the repo
2. Install dependencies
3. Run the dev server

## Architecture
The project is organized into modules.

## Contributing
See CONTRIBUTING.md for details.
`;

const goodContributing = `# Contributing

## How to contribute
1. Fork the repo
2. Create a branch
3. Make changes
4. Submit a PR

## Code style
Follow the existing patterns in the codebase.
`;

const goodAiDocument = `# AI Usage Guide

## Overview
This document describes how AI tools are used in this project.

## Architecture
The codebase follows a modular architecture pattern.

## Conventions
- Always run lint before committing
- Use the setup script for initial configuration
`;

const goodAiExclude = `# Files and directories that AI tools should not access
# This file is used by AI coding assistants to respect project boundaries

# Environment and secrets
.env
.env.local
.env.production
.env.staging
credentials/
secrets/

# Private keys and certificates
*.pem
*.key
*.cert

# Database files
*.sqlite
*.db
`;

const stubContent = 'TODO: add rules';

function mockContext(
  files: ReadonlyArray<string>,
  fileContentMap: Readonly<Record<string, string>> = {},
): AuditContext {
  return {
    projectRoot: '/test',
    files,
    readFile: async (path: string): Promise<string> => fileContentMap[path] ?? '',
    fileExists: async (path: string): Promise<boolean> =>
      path in fileContentMap || files.includes(path),
    config: {},
    isPullRequestMode: false,
    getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
    getDiff: async (): Promise<string> => '',
    execCommand: async (): Promise<string> => '',
    execCommandWithArgs: async (): Promise<string> => '',
  } as unknown as AuditContext;
}

function mockContextWithAi(
  files: ReadonlyArray<string>,
  fileContentMap: Readonly<Record<string, string>>,
  aiService: AiService,
): AuditContext {
  return {
    projectRoot: '/test',
    files,
    readFile: async (path: string): Promise<string> => fileContentMap[path] ?? '',
    fileExists: async (path: string): Promise<boolean> => path in fileContentMap,
    config: {},
    isPullRequestMode: false,
    aiService,
    getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
    getDiff: async (): Promise<string> => '',
    execCommand: async (): Promise<string> => '',
    execCommandWithArgs: async (): Promise<string> => '',
  } as unknown as AuditContext;
}

describe('AiReadinessAspect', () => {
  const aspect = new AiReadinessAspect();

  describe('scoring', () => {
    it('should return high score when multiple tools, safety, docs, and good structure exist', async () => {
      const context = mockContext(
        [
          'CLAUDE.md',
          '.claude/settings.json',
          '.cursorrules',
          '.aiexclude',
          'AI.md',
          'src/index.ts',
          'tsconfig.json',
          'README.md',
          'CONTRIBUTING.md',
          'package.json',
        ],
        {
          'CLAUDE.md': goodClaudeMd,
          '.claude/settings.json': '{"model": "claude-3"}',
          '.cursorrules': goodClaudeMd,
          '.aiexclude': goodAiExclude,
          'AI.md': goodAiDocument,
          'README.md': goodReadme,
          'CONTRIBUTING.md': goodContributing,
          'package.json': JSON.stringify({
            name: 'my-project',
            description: 'A great project for testing',
          }),
        },
      );

      const result = await aspect.run(context);
      expect(result.score).toBeGreaterThanOrEqual(65);
      expect(result.issues.length).toBeLessThanOrEqual(2);
      expect(result.details).toContain('## AI Tools Detected');
      expect(result.details).toContain('Claude Code');
      expect(result.details).toContain('Cursor');
    });

    it('should return 0 score when no AI files, no README, and no structure', async () => {
      const context = mockContext([], {});

      const result = await aspect.run(context);
      // Small structure points possible from clean root directory check
      expect(result.score).toBeLessThanOrEqual(5);
      expect(result.issues.some((issue) => issue.severity === 'high')).toBe(true);
      expect(result.summary).toContain('no AI coding assistant configuration');
    });

    it('should give base points for a single well-configured tool', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'A testing project' }),
        },
      );

      const result = await aspect.run(context);
      // Should have base tool points (30) + content quality + structure
      expect(result.score).toBeGreaterThanOrEqual(40);
      expect(result.score).toBeLessThan(90);
    });

    it('should give bonus points for multiple tools', async () => {
      const singleToolContext = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const multiToolContext = mockContext(
        [
          'CLAUDE.md',
          '.cursorrules',
          '.github/copilot-instructions.md',
          'src/index.ts',
          'tsconfig.json',
          'README.md',
          'package.json',
        ],
        {
          'CLAUDE.md': goodClaudeMd,
          '.cursorrules': goodClaudeMd,
          '.github/copilot-instructions.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const singleResult = await aspect.run(singleToolContext);
      const multiResult = await aspect.run(multiToolContext);

      expect(multiResult.score).toBeGreaterThan(singleResult.score);
    });
  });

  describe('stub detection', () => {
    it('should detect stub files and create medium severity issues', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': stubContent,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      const stubIssue = result.issues.find((issue) => issue.message.includes('stub'));
      expect(stubIssue).toBeDefined();
      expect(stubIssue?.severity).toBe('medium');
    });

    it('should give lower content quality score for stub files', async () => {
      const goodContext = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const stubContext = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': stubContent,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const goodResult = await aspect.run(goodContext);
      const stubResult = await aspect.run(stubContext);

      expect(goodResult.score).toBeGreaterThan(stubResult.score);
    });
  });

  describe('directory-based detection', () => {
    it('should detect tools with directory-based config', async () => {
      const context = mockContext(
        [
          '.cursor/rules/typescript.md',
          '.cursor/rules/react.md',
          'src/index.ts',
          'tsconfig.json',
          'README.md',
          'package.json',
        ],
        {
          '.cursor/rules/typescript.md': goodClaudeMd,
          '.cursor/rules/react.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      expect(result.details).toContain('Cursor');
      expect(result.details).toContain('.cursor/rules/');
    });
  });

  describe('safety checks', () => {
    it('should issue low severity when .aiexclude is missing', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      const safetyIssue = result.issues.find((issue) => issue.message.includes('safety'));
      expect(safetyIssue).toBeDefined();
      expect(safetyIssue?.severity).toBe('low');
    });

    it('should award safety points when .aiexclude exists', async () => {
      const withoutSafety = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const withSafety = mockContext(
        ['CLAUDE.md', '.aiexclude', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          '.aiexclude': goodAiExclude,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const withoutResult = await aspect.run(withoutSafety);
      const withResult = await aspect.run(withSafety);

      expect(withResult.score).toBeGreaterThan(withoutResult.score);
    });
  });

  describe('project structure', () => {
    it('should award structure points for well-structured project', async () => {
      const goodStructure = mockContext(
        [
          'CLAUDE.md',
          'src/index.ts',
          'tsconfig.json',
          'README.md',
          'CONTRIBUTING.md',
          'package.json',
        ],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'CONTRIBUTING.md': goodContributing,
          'package.json': JSON.stringify({
            name: 'test',
            description: 'A comprehensive test project',
          }),
        },
      );

      const badStructure = mockContext(
        ['CLAUDE.md', 'index.ts', 'app.ts', 'utils.ts', 'helpers.ts', 'config.ts'],
        {
          'CLAUDE.md': goodClaudeMd,
        },
      );

      const goodResult = await aspect.run(goodStructure);
      const badResult = await aspect.run(badStructure);

      expect(goodResult.score).toBeGreaterThan(badResult.score);
    });

    it('should issue info severity for weak project structure', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'index.ts', 'app.ts', 'utils.ts', 'helpers.ts', 'config.ts'],
        {
          'CLAUDE.md': goodClaudeMd,
        },
      );

      const result = await aspect.run(context);
      const structureIssue = result.issues.find((issue) => issue.message.includes('structure'));
      expect(structureIssue).toBeDefined();
      expect(structureIssue?.severity).toBe('info');
    });
  });

  describe('details output', () => {
    it('should include all sections in details', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      expect(result.details).toContain('## AI Tools Detected');
      expect(result.details).toContain('## AI Safety');
      expect(result.details).toContain('## AI Documentation');
      expect(result.details).toContain('## Project AI-Friendliness');
      expect(result.details).toContain('## Scoring Breakdown');
      expect(result.details).toContain('Tool Coverage:');
      expect(result.details).toContain('Content Quality:');
      expect(result.details).toContain('Safety:');
      expect(result.details).toContain('Project Structure:');
    });

    it('should show quality labels for detected tools', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      expect(result.details).toMatch(/quality: (good|needs-improvement|stub)/);
    });
  });

  describe('documentation category', () => {
    it('should detect AI documentation files', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'AI.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'AI.md': goodAiDocument,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      expect(result.details).toContain('AI Documentation');
      expect(
        result.issues.find((issue) => issue.message.includes('AI-specific documentation')),
      ).toBeUndefined();
    });

    it('should issue low severity when AI docs are missing', async () => {
      const context = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      const documentIssue = result.issues.find((issue) =>
        issue.message.includes('AI-specific documentation'),
      );
      expect(documentIssue).toBeDefined();
      expect(documentIssue?.severity).toBe('low');
    });
  });

  describe('AI-powered quality check', () => {
    const goodAiResponse = JSON.stringify({
      relevanceScore: 0.9,
      completenessScore: 0.8,
      specificityScore: 0.85,
      feedback: 'Well-structured with clear conventions and specific examples.',
    });

    function createMockAiService(generateResponse: string | Error = goodAiResponse): AiService {
      return {
        generate: vi.fn().mockImplementation(async () => {
          if (generateResponse instanceof Error) {
            throw generateResponse;
          }
          return generateResponse;
        }),
        setModel: vi.fn(),
        setEffort: vi.fn(),
        getAvailableModels: vi.fn().mockResolvedValue([]),
      };
    }

    it('should include AI feedback in details when aiService is available', async () => {
      const aiService = createMockAiService();
      const context = mockContextWithAi(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
        aiService,
      );

      const result = await aspect.run(context);
      expect(result.details).toContain('AI feedback:');
      expect(result.details).toContain('Well-structured');
      expect(aiService.generate).toHaveBeenCalled();
    });

    it('should blend AI scores with deterministic scores', async () => {
      const aiService = createMockAiService();
      const withoutAi = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const withAi = mockContextWithAi(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
        aiService,
      );

      const withoutResult = await aspect.run(withoutAi);
      const withResult = await aspect.run(withAi);

      // Both should produce valid scores, AI blending may adjust slightly
      expect(withResult.score).toBeGreaterThanOrEqual(0);
      expect(withResult.score).toBeLessThanOrEqual(100);
      // With high AI scores (0.85 avg), the blended score should not be dramatically different
      expect(Math.abs(withResult.score - withoutResult.score)).toBeLessThanOrEqual(10);
    });

    it('should gracefully degrade when AI service throws an error', async () => {
      const aiService = createMockAiService(new Error('API rate limit exceeded'));
      const context = mockContextWithAi(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
        aiService,
      );

      const contextWithoutAi = mockContext(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
      );

      const result = await aspect.run(context);
      const resultWithoutAi = await aspect.run(contextWithoutAi);

      // Should not crash, should produce same score as without AI
      expect(result.score).toBe(resultWithoutAi.score);
      expect(result.details).not.toContain('AI feedback:');
    });

    it('should not call AI for stub files', async () => {
      const aiService = createMockAiService();
      const context = mockContextWithAi(
        ['CLAUDE.md', 'src/index.ts', 'tsconfig.json', 'README.md', 'package.json'],
        {
          'CLAUDE.md': stubContent,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
        aiService,
      );

      await aspect.run(context);
      // AI should not be called for stub content (qualityLabel === 'stub' is excluded)
      expect(aiService.generate).not.toHaveBeenCalled();
    });

    it('should limit AI checks to maximum 3 tools', async () => {
      const aiService = createMockAiService();
      const context = mockContextWithAi(
        [
          'CLAUDE.md',
          '.cursorrules',
          '.github/copilot-instructions.md',
          '.windsurfrules',
          '.clinerules',
          'src/index.ts',
          'tsconfig.json',
          'README.md',
          'package.json',
        ],
        {
          'CLAUDE.md': goodClaudeMd,
          '.cursorrules': goodClaudeMd,
          '.github/copilot-instructions.md': goodClaudeMd,
          '.windsurfrules': goodClaudeMd,
          '.clinerules': goodClaudeMd,
          'README.md': goodReadme,
          'package.json': JSON.stringify({ name: 'test', description: 'Test project' }),
        },
        aiService,
      );

      await aspect.run(context);
      // Should only call AI for max 3 tools despite 5 being detected
      expect(aiService.generate).toHaveBeenCalledTimes(3);
    });
  });
});
