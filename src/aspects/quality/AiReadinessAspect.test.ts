import { describe, it, expect } from 'vitest';

import { AiReadinessAspect } from './AiReadinessAspect';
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
      expect(result.details).toContain('## AI Tools Not Configured');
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
});
