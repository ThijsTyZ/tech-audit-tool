import { describe, expect, it, vi } from 'vitest';

import {
  fixSuggester,
  generateFixSuggestions,
  formatFixSuggestionsAsMarkdown,
} from './FixSuggester';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditResult } from '../types';

function createMockAiService(responses: ReadonlyArray<string>): AiService {
  let callIndex = 0;
  return {
    generate: vi.fn(async (): Promise<string> => {
      const response = responses[callIndex] ?? '{}';
      callIndex += 1;
      return response;
    }),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn(async () => []),
  };
}

const sampleAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-15T10:30:00.000Z',
  overallScore: 65,
  aspects: [
    {
      aspectId: 'code-quality' as AspectId,
      aspectName: 'Code Quality',
      score: 70,
      summary: 'Code quality needs improvement.',
      details: 'Several issues found.',
      issues: [
        {
          severity: 'high',
          message: 'Function complexity exceeds threshold',
          filePath: 'src/utils/parser.ts',
          line: 42,
          recommendation: 'Break down into smaller functions',
        },
        {
          severity: 'medium',
          message: 'Missing error handling in async function',
          filePath: 'src/utils/parser.ts',
          line: 55,
          recommendation: 'Add try-catch block',
        },
      ],
    },
    {
      aspectId: 'security' as AspectId,
      aspectName: 'Security',
      score: 80,
      summary: 'Some security concerns.',
      details: '',
      issues: [
        {
          severity: 'critical',
          message: 'SQL injection vulnerability',
          filePath: 'src/api/query.ts',
          line: 10,
          recommendation: 'Use parameterized queries',
        },
        {
          severity: 'low',
          message: 'Generic issue without file',
        },
      ],
    },
  ],
};

const mockReadFile = vi.fn(async (filePath: string): Promise<string> => {
  if (filePath === 'src/utils/parser.ts') {
    return 'function parse(input) {\n  // complex logic\n  return input;\n}\n';
  }
  if (filePath === 'src/api/query.ts') {
    return 'function query(userInput) {\n  return db.exec("SELECT * FROM users WHERE name = " + userInput);\n}\n';
  }
  return '';
});

describe('fixSuggester', () => {
  describe('collectIssuesWithFiles', () => {
    it('should collect only issues with file paths', () => {
      const issues = fixSuggester.collectIssuesWithFiles(sampleAuditResult);

      expect(issues).toHaveLength(3);
      // Issue without filePath should be excluded
      const filePaths = issues.map((item) => item.filePath);
      expect(filePaths).not.toContain(undefined);
    });

    it('should sort issues by severity (critical first)', () => {
      const issues = fixSuggester.collectIssuesWithFiles(sampleAuditResult);

      expect(issues[0]?.issue.severity).toBe('critical');
      expect(issues[1]?.issue.severity).toBe('high');
      expect(issues[2]?.issue.severity).toBe('medium');
    });
  });

  describe('groupByFile', () => {
    it('should group issues by file path', () => {
      const issues = fixSuggester.collectIssuesWithFiles(sampleAuditResult);
      const grouped = fixSuggester.groupByFile(issues);

      expect(grouped.size).toBe(2);
      expect(grouped.get('src/utils/parser.ts')).toHaveLength(2);
      expect(grouped.get('src/api/query.ts')).toHaveLength(1);
    });
  });

  describe('readFileContext', () => {
    it('should center context window symmetrically around target line', async () => {
      const fileLines = Array.from({ length: 100 }, (_, index) => `line ${(index + 1).toString()}`);
      const fileContent = fileLines.join('\n');
      const readFile = vi.fn(async () => fileContent);

      const result = await fixSuggester.readFileContext('test.ts', readFile, [50]);
      const outputLines = result.split('\n');

      // Single issue at line 50: span=1, remaining=49, halfPadding=24
      // start = max(0, 50-1-24) = 25, end = min(100, 50+24) = 74 → lines 26..74 (1-indexed)
      expect(outputLines).toHaveLength(49);
      expect(outputLines[0]).toContain('26:');
      expect(result).toContain('50:');
      expect(outputLines.at(-1)).toContain('74:');
    });

    it('should clamp window to file boundaries', async () => {
      const fileLines = Array.from({ length: 10 }, (_, index) => `line ${(index + 1).toString()}`);
      const fileContent = fileLines.join('\n');
      const readFile = vi.fn(async () => fileContent);

      const result = await fixSuggester.readFileContext('test.ts', readFile, [3]);
      const outputLines = result.split('\n');

      // File is only 10 lines, so window should be clamped
      expect(outputLines.length).toBeLessThanOrEqual(10);
      expect(outputLines[0]).toContain('1:');
    });

    it('should return empty string for empty file', async () => {
      const readFile = vi.fn(async () => '');
      const result = await fixSuggester.readFileContext('test.ts', readFile);
      expect(result).toBe('');
    });

    it('should span context window across multiple issue lines', async () => {
      const fileLines = Array.from({ length: 200 }, (_, index) => `line ${(index + 1).toString()}`);
      const fileContent = fileLines.join('\n');
      const readFile = vi.fn(async () => fileContent);

      const result = await fixSuggester.readFileContext('test.ts', readFile, [20, 60]);
      const outputLines = result.split('\n');

      // Issues at lines 20 and 60: span = 60-20+1 = 41, remaining = 50-41 = 9, halfPadding = 4
      // start = max(0, 20-1-4) = 15, end = min(200, 60+4) = 64 → lines 16..64 (1-indexed)
      expect(outputLines).toHaveLength(49);
      expect(outputLines[0]).toContain('16:');
      expect(result).toContain('20:');
      expect(result).toContain('60:');
      expect(outputLines.at(-1)).toContain('64:');
    });

    it('should generate per-issue context blocks when span exceeds maxCodeContextLines', async () => {
      const fileLines = Array.from({ length: 300 }, (_, index) => `line ${(index + 1).toString()}`);
      const fileContent = fileLines.join('\n');
      const readFile = vi.fn(async () => fileContent);

      // Issues at lines 10 and 200: span = 191, which exceeds maxCodeContextLines (50)
      const result = await fixSuggester.readFileContext('test.ts', readFile, [10, 200]);

      // Both issue lines should be present in the output
      expect(result).toContain('10:');
      expect(result).toContain('200:');

      // Blocks should be separated by '...'
      expect(result).toContain('...');

      // Total non-separator lines should not exceed maxCodeContextLines (50)
      const contentLines = result.split('\n').filter((line) => line !== '...');
      expect(contentLines.length).toBeLessThanOrEqual(50);
    });
  });

  describe('buildBatchPrompt', () => {
    it('should include file path, code context, and issueIndex in prompt', () => {
      const issues = fixSuggester.collectIssuesWithFiles(sampleAuditResult);
      const prompt = fixSuggester.buildBatchPrompt(
        'src/utils/parser.ts',
        issues.filter((item) => item.filePath === 'src/utils/parser.ts'),
        'function parse() {}',
      );

      expect(prompt).toContain('src/utils/parser.ts');
      expect(prompt).toContain('function parse() {}');
      expect(prompt).toContain('suggestions');
      expect(prompt).toContain('"issueIndex"');
    });
  });

  describe('generateFixSuggestionsForIssues', () => {
    it('should generate suggestions for an explicit subset of issues', async () => {
      const aiResponse = JSON.stringify({
        suggestions: [
          {
            issueIndex: 0,
            filePath: 'src/api/query.ts',
            originalCode: 'db.exec("SELECT * FROM users WHERE name = " + userInput)',
            suggestedCode: 'db.exec("SELECT * FROM users WHERE name = ?", [userInput])',
            explanation: 'Use parameterized queries to prevent SQL injection.',
          },
        ],
      });
      const aiService = createMockAiService([aiResponse]);
      const singleIssue = sampleAuditResult.aspects[1]?.issues[0];
      expect(singleIssue).toBeDefined();

      const result = await fixSuggester.generateFixSuggestionsForIssues(
        singleIssue ? [singleIssue] : [],
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
        'test-project',
      );

      expect(result.projectName).toBe('test-project');
      expect(result.totalIssuesProcessed).toBe(1);
      expect(result.suggestions).toHaveLength(1);
      expect(result.suggestions[0]?.issue.message).toBe('SQL injection vulnerability');
      expect(aiService.generate).toHaveBeenCalledTimes(1);
    });

    it('should skip issues without a file path', async () => {
      const aiService = createMockAiService([]);

      const result = await fixSuggester.generateFixSuggestionsForIssues(
        [{ severity: 'low', message: 'Generic issue without file' }],
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
        'test-project',
      );

      expect(result.totalIssuesProcessed).toBe(0);
      expect(result.suggestions).toHaveLength(0);
      expect(aiService.generate).not.toHaveBeenCalled();
    });
  });

  describe('generateFixSuggestions', () => {
    it('should return fix suggestions for issues with file paths', async () => {
      const aiResponse = JSON.stringify({
        suggestions: [
          {
            issueIndex: 0,
            filePath: 'src/api/query.ts',
            originalCode: 'db.exec("SELECT * FROM users WHERE name = " + userInput)',
            suggestedCode: 'db.exec("SELECT * FROM users WHERE name = ?", [userInput])',
            explanation: 'Use parameterized queries to prevent SQL injection.',
          },
        ],
      });

      const parserResponse = JSON.stringify({
        suggestions: [
          {
            issueIndex: 0,
            filePath: 'src/utils/parser.ts',
            originalCode: 'function parse(input) { /* complex */ }',
            suggestedCode:
              'function parse(input) {\n  const result = parseStep1(input);\n  return parseStep2(result);\n}',
            explanation: 'Break down complex function into smaller steps.',
          },
          {
            issueIndex: 1,
            filePath: 'src/utils/parser.ts',
            originalCode: 'return input;',
            suggestedCode:
              'try {\n  return input;\n} catch (error) {\n  throw new Error("Parse failed");\n}',
            explanation: 'Add error handling to async function.',
          },
        ],
      });

      const aiService = createMockAiService([aiResponse, parserResponse]);

      const result = await generateFixSuggestions(
        sampleAuditResult,
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
      );

      expect(result.projectName).toBe('test-project');
      expect(result.totalIssuesProcessed).toBe(3);
      expect(result.totalSuggestionsGenerated).toBeGreaterThan(0);
      expect(result.suggestions.length).toBeGreaterThan(0);
    });

    it('should handle AI failure gracefully', async () => {
      const aiService: AiService = {
        generate: vi.fn(async (): Promise<string> => {
          throw new Error('AI service unavailable');
        }),
        setModel: vi.fn(),
        setEffort: vi.fn(),
        getAvailableModels: vi.fn(async () => []),
      };

      const result = await generateFixSuggestions(
        sampleAuditResult,
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
      );

      expect(result.projectName).toBe('test-project');
      expect(result.totalIssuesProcessed).toBe(3);
      expect(result.totalSuggestionsGenerated).toBe(0);
      expect(result.suggestions).toHaveLength(0);
    });

    it('should delegate rate-limit retries to AiService and handle failure gracefully', async () => {
      const singleFileResult: AuditResult = {
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        overallScore: 70,
        aspects: [
          {
            aspectId: 'quality' as AspectId,
            aspectName: 'Quality',
            score: 70,
            summary: 'Issues found.',
            details: '',
            issues: [
              {
                severity: 'high',
                message: 'Some issue',
                filePath: 'src/utils/parser.ts',
                line: 5,
              },
            ],
          },
        ],
      };

      const aiService: AiService = {
        generate: vi.fn(async (): Promise<string> => {
          throw new Error('Rate limit exceeded (429)');
        }),
        setModel: vi.fn(),
        setEffort: vi.fn(),
        getAvailableModels: vi.fn(async () => []),
      };

      const result = await generateFixSuggestions(
        singleFileResult,
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
      );

      // Rate-limit retries are delegated to AiService.generate(); outer code handles failure
      expect(aiService.generate).toHaveBeenCalledTimes(1);
      expect(result.totalSuggestionsGenerated).toBe(0);
    });

    it('should skip issues without file paths', async () => {
      const resultWithOnlyGenericIssues: AuditResult = {
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        overallScore: 90,
        aspects: [
          {
            aspectId: 'quality' as AspectId,
            aspectName: 'Quality',
            score: 90,
            summary: 'Good.',
            details: '',
            issues: [
              {
                severity: 'low',
                message: 'Generic issue without file path',
              },
            ],
          },
        ],
      };

      const aiService = createMockAiService([]);

      const result = await generateFixSuggestions(
        resultWithOnlyGenericIssues,
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
      );

      expect(result.totalIssuesProcessed).toBe(0);
      expect(result.totalSuggestionsGenerated).toBe(0);
      expect(aiService.generate).not.toHaveBeenCalled();
    });

    it('should handle empty code context gracefully', async () => {
      const emptyReadFile = vi.fn(async (): Promise<string> => '');
      const aiService = createMockAiService([]);

      const result = await generateFixSuggestions(
        sampleAuditResult,
        aiService,
        emptyReadFile,
        '/home/user/projects/test-root',
      );

      expect(result.totalSuggestionsGenerated).toBe(0);
      expect(aiService.generate).not.toHaveBeenCalled();
    });

    it('should match suggestions by issueIndex when AI reorders or omits', async () => {
      const singleFileResult: AuditResult = {
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        overallScore: 60,
        aspects: [
          {
            aspectId: 'quality' as AspectId,
            aspectName: 'Quality',
            score: 60,
            summary: 'Issues found.',
            details: '',
            issues: [
              {
                severity: 'high',
                message: 'Unused variable',
                filePath: 'src/utils/parser.ts',
                line: 10,
              },
              {
                severity: 'medium',
                message: 'Missing return type',
                filePath: 'src/utils/parser.ts',
                line: 20,
              },
              {
                severity: 'low',
                message: 'Console log left in code',
                filePath: 'src/utils/parser.ts',
                line: 30,
              },
            ],
          },
        ],
      };

      // AI returns suggestions in reverse order and omits issue index 1
      const aiResponse = JSON.stringify({
        suggestions: [
          {
            issueIndex: 2,
            filePath: 'src/utils/parser.ts',
            originalCode: 'console.log(data)',
            suggestedCode: '// removed console.log',
            explanation: 'Remove debug console.log.',
          },
          {
            issueIndex: 0,
            filePath: 'src/utils/parser.ts',
            originalCode: 'const unused = 42;',
            suggestedCode: '// removed unused variable',
            explanation: 'Remove unused variable.',
          },
        ],
      });

      const aiService = createMockAiService([aiResponse]);
      const result = await generateFixSuggestions(
        singleFileResult,
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
      );

      expect(result.totalSuggestionsGenerated).toBe(2);
      // Verify correct issue was matched despite reordering
      const consoleLogFix = result.suggestions.find((suggestion) =>
        suggestion.explanation.includes('console.log'),
      );
      expect(consoleLogFix?.issue.message).toBe('Console log left in code');
      expect(consoleLogFix?.issue.severity).toBe('low');

      const unusedVariableFix = result.suggestions.find((suggestion) =>
        suggestion.explanation.includes('unused variable'),
      );
      expect(unusedVariableFix?.issue.message).toBe('Unused variable');
      expect(unusedVariableFix?.issue.severity).toBe('high');
    });

    it('should discard suggestions without issueIndex', async () => {
      const singleFileResult: AuditResult = {
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        overallScore: 70,
        aspects: [
          {
            aspectId: 'quality' as AspectId,
            aspectName: 'Quality',
            score: 70,
            summary: 'Issues found.',
            details: '',
            issues: [
              {
                severity: 'high',
                message: 'Some issue',
                filePath: 'src/utils/parser.ts',
                line: 5,
              },
            ],
          },
        ],
      };

      // AI returns suggestion without issueIndex
      const aiResponse = JSON.stringify({
        suggestions: [
          {
            filePath: 'src/utils/parser.ts',
            originalCode: 'old code',
            suggestedCode: 'new code',
            explanation: 'Fix the issue.',
          },
        ],
      });

      const aiService = createMockAiService([aiResponse]);
      const result = await generateFixSuggestions(
        singleFileResult,
        aiService,
        mockReadFile,
        '/home/user/projects/test-root',
      );

      expect(result.totalSuggestionsGenerated).toBe(0);
      expect(result.suggestions).toHaveLength(0);
    });
  });

  describe('formatFixSuggestionsAsMarkdown', () => {
    it('should format suggestions as markdown with before/after code blocks', () => {
      const markdown = formatFixSuggestionsAsMarkdown({
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        suggestions: [
          {
            filePath: 'src/api/query.ts',
            issue: {
              severity: 'critical',
              message: 'SQL injection vulnerability',
              filePath: 'src/api/query.ts',
              line: 10,
            },
            originalCode: 'db.exec("SELECT * WHERE name = " + input)',
            suggestedCode: 'db.exec("SELECT * WHERE name = ?", [input])',
            explanation: 'Use parameterized queries.',
          },
        ],
        totalIssuesProcessed: 1,
        totalSuggestionsGenerated: 1,
      });

      expect(markdown).toContain('# Fix Suggestions for test-project');
      expect(markdown).toContain('## src/api/query.ts');
      expect(markdown).toContain('CRITICAL');
      expect(markdown).toContain('SQL injection vulnerability');
      expect(markdown).toContain('**Before:**');
      expect(markdown).toContain('**After:**');
      expect(markdown).toContain('```typescript');
      expect(markdown).toContain('Use parameterized queries.');
    });

    it('should show message when no suggestions are available', () => {
      const markdown = formatFixSuggestionsAsMarkdown({
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        suggestions: [],
        totalIssuesProcessed: 0,
        totalSuggestionsGenerated: 0,
      });

      expect(markdown).toContain('No fix suggestions could be generated');
    });

    it('should group suggestions by file', () => {
      const markdown = formatFixSuggestionsAsMarkdown({
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        suggestions: [
          {
            filePath: 'src/a.ts',
            issue: { severity: 'high', message: 'Issue A' },
            originalCode: 'old',
            suggestedCode: 'new',
            explanation: 'Fix A.',
          },
          {
            filePath: 'src/a.ts',
            issue: { severity: 'medium', message: 'Issue B' },
            originalCode: 'old2',
            suggestedCode: 'new2',
            explanation: 'Fix B.',
          },
          {
            filePath: 'src/b.ts',
            issue: { severity: 'low', message: 'Issue C' },
            originalCode: 'old3',
            suggestedCode: 'new3',
            explanation: 'Fix C.',
          },
        ],
        totalIssuesProcessed: 3,
        totalSuggestionsGenerated: 3,
      });

      expect(markdown).toContain('## src/a.ts');
      expect(markdown).toContain('## src/b.ts');
      // File header should appear only once per file
      const fileHeaderCount = (markdown.match(/## src\/a\.ts/g) ?? []).length;
      expect(fileHeaderCount).toBe(1);
    });

    it('should sort interleaved suggestions by file then severity', () => {
      const markdown = formatFixSuggestionsAsMarkdown({
        projectName: 'test-project',
        timestamp: '2024-01-15T10:30:00.000Z',
        suggestions: [
          {
            filePath: 'src/b.ts',
            issue: { severity: 'low', message: 'Low issue in B' },
            originalCode: 'old-b-low',
            suggestedCode: 'new-b-low',
            explanation: 'Fix B low.',
          },
          {
            filePath: 'src/a.ts',
            issue: { severity: 'medium', message: 'Medium issue in A' },
            originalCode: 'old-a-med',
            suggestedCode: 'new-a-med',
            explanation: 'Fix A medium.',
          },
          {
            filePath: 'src/b.ts',
            issue: { severity: 'critical', message: 'Critical issue in B' },
            originalCode: 'old-b-crit',
            suggestedCode: 'new-b-crit',
            explanation: 'Fix B critical.',
          },
          {
            filePath: 'src/a.ts',
            issue: { severity: 'high', message: 'High issue in A' },
            originalCode: 'old-a-high',
            suggestedCode: 'new-a-high',
            explanation: 'Fix A high.',
          },
        ],
        totalIssuesProcessed: 4,
        totalSuggestionsGenerated: 4,
      });

      // Each file header should appear exactly once despite interleaved input
      const aHeaderCount = (markdown.match(/## src\/a\.ts/g) ?? []).length;
      const bHeaderCount = (markdown.match(/## src\/b\.ts/g) ?? []).length;
      expect(aHeaderCount).toBe(1);
      expect(bHeaderCount).toBe(1);

      // Within each file group, issues should be sorted by severity
      const aSection = markdown.slice(
        markdown.indexOf('## src/a.ts'),
        markdown.indexOf('## src/b.ts'),
      );
      const highIndex = aSection.indexOf('HIGH');
      const mediumIndex = aSection.indexOf('MEDIUM');
      expect(highIndex).toBeLessThan(mediumIndex);

      const bSection = markdown.slice(markdown.indexOf('## src/b.ts'));
      const criticalIndex = bSection.indexOf('CRITICAL');
      const lowIndex = bSection.indexOf('LOW');
      expect(criticalIndex).toBeLessThan(lowIndex);
    });

    it('should normalize absolute file paths to repo-relative POSIX paths', () => {
      const markdown = formatFixSuggestionsAsMarkdown(
        {
          projectName: 'test-project',
          timestamp: '2024-01-15T10:30:00.000Z',
          suggestions: [
            {
              filePath: '/home/user/projects/my-app/src/api/query.ts',
              issue: {
                severity: 'critical',
                message: 'SQL injection vulnerability',
                filePath: '/home/user/projects/my-app/src/api/query.ts',
                line: 10,
              },
              originalCode: 'db.exec("SELECT * WHERE name = " + input)',
              suggestedCode: 'db.exec("SELECT * WHERE name = ?", [input])',
              explanation: 'Use parameterized queries.',
            },
          ],
          totalIssuesProcessed: 1,
          totalSuggestionsGenerated: 1,
        },
        '/home/user/projects/my-app',
      );

      expect(markdown).toContain('## src/api/query.ts');
      expect(markdown).not.toContain('/home/user/projects/my-app');
    });
  });
});
