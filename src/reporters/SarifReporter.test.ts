import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditIssue, type AuditResult } from '../types';
import { sarifReporter } from './SarifReporter';
import { computeIssueFingerprint } from '../utils/issueFingerprint';

interface SarifResult {
  ruleId: string;
  level: 'error' | 'warning' | 'note';
  message: { text: string };
  locations: Array<{
    physicalLocation?: {
      artifactLocation: { uri: string };
      region?: { startLine: number };
    };
  }>;
  partialFingerprints: Record<string, string>;
  rank: number;
}

interface SarifLog {
  $schema: string;
  version: string;
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: Array<{
          id: string;
          name: string;
          shortDescription: { text: string };
          helpUri?: string;
        }>;
      };
    };
    results: Array<SarifResult>;
  }>;
}

const mockAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-01T00:00:00.000Z',
  overallScore: 75,
  isPullRequestMode: false,
  aspects: [
    {
      aspectId: 'code-quality' as AspectId,
      aspectName: 'Code Quality',
      score: 80,
      summary: 'Code quality is good.',
      details: 'No major issues found.',
      issues: [
        {
          severity: 'critical',
          message: 'Critical security flaw',
          filePath: 'src/auth/login.ts',
          line: 10,
          recommendation: 'Fix immediately',
        },
        {
          severity: 'high',
          message: 'High severity bug',
          filePath: 'src/utils/helper.ts',
          line: 42,
          recommendation: 'Fix soon',
        },
        {
          severity: 'medium',
          message: 'Medium complexity issue',
          filePath: 'src/components/App.ts',
        },
        {
          severity: 'low',
          message: 'Low priority style issue',
        },
        {
          severity: 'info',
          message: 'Informational note',
        },
      ],
    },
    {
      aspectId: 'security' as AspectId,
      aspectName: 'Security',
      score: 70,
      summary: 'Some security concerns found.',
      details: 'Dependency vulnerabilities detected.',
      issues: [],
    },
  ],
};

describe('sarifReporter', () => {
  describe('generateSarif with failed aspects', () => {
    it('reports failed aspects as tool execution notifications, not as results', () => {
      const output = JSON.parse(
        sarifReporter.generateSarif({
          ...mockAuditResult,
          failedAspects: [
            {
              aspectId: 'secrets' as AspectId,
              aspectName: 'Secrets',
              reason: 'Timed out after 180s',
              isTimeout: true,
            },
          ],
        }),
      ) as {
        runs: Array<{ invocations?: Array<unknown>; results: Array<{ ruleId: string }> }>;
      };
      const [run] = output.runs;

      expect(run?.invocations).toEqual([
        {
          executionSuccessful: true,
          toolExecutionNotifications: [
            {
              level: 'error',
              message: { text: 'Aspect "Secrets" did not run: Timed out after 180s' },
              descriptor: { id: 'secrets' },
            },
          ],
        },
      ]);
      expect(run?.results.some((result) => result.ruleId === 'secrets')).toBe(false);
    });

    it('has no invocations when every aspect ran', () => {
      const output = JSON.parse(sarifReporter.generateSarif(mockAuditResult)) as {
        runs: Array<Record<string, unknown>>;
      };

      expect(output.runs[0]).not.toHaveProperty('invocations');
    });
  });

  describe('generateSarif', () => {
    it('should produce valid JSON output', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      expect((): void => {
        JSON.parse(output);
      }).not.toThrow();
    });

    it('should set the SARIF schema URL', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      expect(parsed.$schema).toBe(
        'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
      );
    });

    it('should set version to 2.1.0', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      expect(parsed.version).toBe('2.1.0');
    });

    it('should contain exactly one run', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      expect(parsed.runs).toHaveLength(1);
    });

    it('should set tool driver name to tech-audit-tool', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const driver = parsed.runs[0]?.tool.driver;
      expect(driver?.name).toBe('tech-audit-tool');
    });

    it('should include one rule per aspect', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const rules = parsed.runs[0]?.tool.driver.rules;
      expect(rules).toHaveLength(2);
    });

    it('should map aspect to rule with correct fields', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const rule = parsed.runs[0]?.tool.driver.rules[0];
      expect(rule?.id).toBe('code-quality');
      expect(rule?.name).toBe('Code Quality');
      expect(rule?.shortDescription.text).toBe('Code quality is good.');
    });

    it('should map critical severity to error level', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const criticalResult = results.find(
        (resultEntry) => resultEntry.message.text === 'Critical security flaw',
      );
      expect(criticalResult?.level).toBe('error');
    });

    it('should map high severity to error level', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const highResult = results.find(
        (resultEntry) => resultEntry.message.text === 'High severity bug',
      );
      expect(highResult?.level).toBe('error');
    });

    it('should map medium severity to warning level', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const mediumResult = results.find(
        (resultEntry) => resultEntry.message.text === 'Medium complexity issue',
      );
      expect(mediumResult?.level).toBe('warning');
    });

    it('should map low severity to note level', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const lowResult = results.find(
        (resultEntry) => resultEntry.message.text === 'Low priority style issue',
      );
      expect(lowResult?.level).toBe('note');
    });

    it('should map info severity to note level', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const infoResult = results.find(
        (resultEntry) => resultEntry.message.text === 'Informational note',
      );
      expect(infoResult?.level).toBe('note');
    });

    it('should set ruleId from aspectId', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const firstResult = results[0];
      expect(firstResult?.ruleId).toBe('code-quality');
    });

    it('should include physicalLocation with file path and line number', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const resultWithLocation = results.find(
        (resultEntry) => resultEntry.message.text === 'Critical security flaw',
      );
      expect(resultWithLocation?.locations[0]?.physicalLocation?.artifactLocation.uri).toBe(
        'src/auth/login.ts',
      );
      expect(resultWithLocation?.locations[0]?.physicalLocation?.region?.startLine).toBe(10);
    });

    it('should include physicalLocation without region when line is absent', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const resultWithoutLine = results.find(
        (resultEntry) => resultEntry.message.text === 'Medium complexity issue',
      );
      expect(resultWithoutLine?.locations[0]?.physicalLocation?.artifactLocation.uri).toBe(
        'src/components/App.ts',
      );
      expect(resultWithoutLine?.locations[0]?.physicalLocation?.region).toBeUndefined();
    });

    it('should normalize absolute file paths to relative POSIX paths', () => {
      const absolutePathResult: AuditResult = {
        ...mockAuditResult,
        aspects: [
          {
            aspectId: 'code-quality' as AspectId,
            aspectName: 'Code Quality',
            score: 80,
            summary: 'Code quality is good.',
            details: '',
            issues: [
              {
                severity: 'high',
                message: 'Issue with absolute path',
                filePath: `${process.cwd()}/src/utils/helper.ts`,
              },
            ],
          },
        ],
      };
      const output = sarifReporter.generateSarif(absolutePathResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const uri = results[0]?.locations[0]?.physicalLocation?.artifactLocation.uri;
      expect(uri).toBe('src/utils/helper.ts');
      expect(uri).not.toContain(process.cwd());
    });

    it('should keep relative file paths unchanged', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const resultWithLocation = results.find(
        (resultEntry) => resultEntry.message.text === 'Critical security flaw',
      );
      expect(resultWithLocation?.locations[0]?.physicalLocation?.artifactLocation.uri).toBe(
        'src/auth/login.ts',
      );
    });

    it('should include empty location when no file path is given', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      const resultWithNoFile = results.find(
        (resultEntry) => resultEntry.message.text === 'Low priority style issue',
      );
      expect(resultWithNoFile?.locations).toHaveLength(1);
      expect(resultWithNoFile?.locations[0]?.physicalLocation).toBeUndefined();
    });

    it('should include all issues from all aspects', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      expect(results).toHaveLength(5);
    });

    it('should handle aspect with no issues', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      const parsed = JSON.parse(output) as SarifLog;
      const results = parsed.runs[0]?.results ?? [];
      // security aspect has no issues so only 5 results total from code-quality
      const securityResults = results.filter((resultEntry) => resultEntry.ruleId === 'security');
      expect(securityResults).toHaveLength(0);
    });

    it('should output pretty-printed JSON with 2-space indentation', () => {
      const output = sarifReporter.generateSarif(mockAuditResult);
      expect(output).toContain('\n  ');
    });

    it('should handle empty aspects array', () => {
      const emptyResult: AuditResult = {
        ...mockAuditResult,
        aspects: [],
      };
      const output = sarifReporter.generateSarif(emptyResult);
      const parsed = JSON.parse(output) as SarifLog;
      expect(parsed.runs[0]?.tool.driver.rules).toHaveLength(0);
      expect(parsed.runs[0]?.results).toHaveLength(0);
    });
  });

  describe('generateSarif identity and metadata', () => {
    function auditResultWith(issue: AuditIssue, aspectId = 'typescript'): AuditResult {
      return {
        ...mockAuditResult,
        aspects: [
          {
            aspectId: aspectId as AspectId,
            aspectName: 'TypeScript',
            score: 80,
            summary: 'Summary.',
            details: '',
            issues: [issue],
          },
        ],
      };
    }

    function firstResult(result: AuditResult): SarifResult | undefined {
      return (JSON.parse(sarifReporter.generateSarif(result)) as SarifLog).runs[0]?.results[0];
    }

    const shiftableIssue: AuditIssue = {
      severity: 'high',
      message: 'Unsafe cast to any',
      filePath: 'src/feature.ts',
      line: 12,
      snippet: 'const value = input as any;',
    };

    it('emits the baseline fingerprint as a partial fingerprint for every result', () => {
      const output = JSON.parse(sarifReporter.generateSarif(mockAuditResult)) as SarifLog;
      const results = output.runs[0]?.results ?? [];
      const issues = mockAuditResult.aspects[0]?.issues ?? [];

      expect(results).toHaveLength(issues.length);
      for (const [index, result] of results.entries()) {
        const issue = issues[index];
        expect(issue).toBeDefined();
        if (issue === undefined) continue;
        expect(result.partialFingerprints).toEqual({
          'techAudit/v1': computeIssueFingerprint('code-quality' as AspectId, issue),
        });
      }
    });

    it('keeps the fingerprint when lines are inserted above the issue', () => {
      const before = firstResult(auditResultWith(shiftableIssue));
      const after = firstResult(auditResultWith({ ...shiftableIssue, line: 27 }));

      expect(after?.locations[0]?.physicalLocation?.region?.startLine).toBe(27);
      expect(after?.partialFingerprints).toEqual(before?.partialFingerprints);
    });

    it('gives different issues different fingerprints', () => {
      const first = firstResult(auditResultWith(shiftableIssue));
      const other = firstResult(
        auditResultWith({ ...shiftableIssue, snippet: 'const other = input as any;' }),
      );

      expect(other?.partialFingerprints).not.toEqual(first?.partialFingerprints);
    });

    it('maps confidence to rank, treating a missing confidence as medium', () => {
      expect(firstResult(auditResultWith({ ...shiftableIssue, confidence: 'high' }))?.rank).toBe(
        90,
      );
      expect(firstResult(auditResultWith({ ...shiftableIssue, confidence: 'low' }))?.rank).toBe(30);
      expect(firstResult(auditResultWith(shiftableIssue))?.rank).toBe(60);
    });

    it('links registered aspects to their documentation page', () => {
      const output = JSON.parse(
        sarifReporter.generateSarif(auditResultWith(shiftableIssue)),
      ) as SarifLog;

      expect(output.runs[0]?.tool.driver.rules[0]?.helpUri).toBe(
        'https://thijstyz.github.io/tech-audit-tool/aspects/typescript',
      );
    });

    it('omits helpUri for aspects without a documentation page', () => {
      const output = JSON.parse(
        sarifReporter.generateSarif(auditResultWith(shiftableIssue, 'my-plugin-aspect')),
      ) as SarifLog;

      expect(output.runs[0]?.tool.driver.rules[0]).not.toHaveProperty('helpUri');
    });

    it('validates against the SARIF 2.1.0 schema', () => {
      const schema = JSON.parse(
        readFileSync(path.join(__dirname, 'fixtures', 'sarif-schema-2.1.0.json'), 'utf8'),
      ) as Record<string, unknown>;
      const ajv = new Ajv({ strict: false, allErrors: true });
      addFormats(ajv);
      const validate = ajv.compile(schema);

      for (const result of [
        mockAuditResult,
        auditResultWith({ ...shiftableIssue, confidence: 'low' }),
        {
          ...mockAuditResult,
          failedAspects: [
            {
              aspectId: 'secrets' as AspectId,
              aspectName: 'Secrets',
              reason: 'Timed out after 180s',
              isTimeout: true,
            },
          ],
        },
      ]) {
        const isValid = validate(JSON.parse(sarifReporter.generateSarif(result)));
        expect(validate.errors ?? []).toEqual([]);
        expect(isValid).toBe(true);
      }
    });
  });
});
