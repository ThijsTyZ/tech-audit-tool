import { describe, it, expect } from 'vitest';

import {
  formatStakeholderSummaryAsMarkdown,
  generateStakeholderSummary,
  stakeholderSummarizer,
} from './StakeholderSummary';
import { type AiService } from '../services/AiService';
import {
  type AspectId,
  type AspectResult,
  type AuditIssue,
  type AuditResult,
  type Severity,
} from '../types';

function createMockAiService(response: string): AiService {
  return {
    generate: async () => response,
    setModel: () => undefined,
    setEffort: () => undefined,
    getAvailableModels: async () => [],
  };
}

function createIssue(severity: Severity, message: string): AuditIssue {
  return { severity, message };
}

function createAspect(
  aspectName: string,
  score: number,
  issues: ReadonlyArray<AuditIssue> = [],
): AspectResult {
  return {
    aspectId: aspectName.toLowerCase().replaceAll(' ', '-') as AspectId,
    aspectName,
    score,
    summary: `${aspectName} summary`,
    details: '',
    issues,
  };
}

function createAuditResult(aspects: ReadonlyArray<AspectResult>): AuditResult {
  return {
    projectName: 'demo-project',
    timestamp: '2026-07-14T10:00:00.000Z',
    aspects,
    overallScore: 72,
    productionReadiness: {
      level: 6,
      label: 'Almost ready',
      mustFixCount: 2,
      shouldImproveCount: 3,
      blockers: ['Security score below threshold'],
    },
  };
}

const validResponse = JSON.stringify({
  headline: 'The project is in reasonable shape but not ready for launch.',
  summary: 'The audit scored 72 out of 100. Two urgent problems must be fixed first.',
  keyRisks: ['Customer data could be exposed.', 'New features will take longer to ship.'],
  recommendedActions: ['Fix the two urgent security problems.', 'Plan a cleanup sprint.'],
});

describe('generateStakeholderSummary', () => {
  const auditResult = createAuditResult([
    createAspect('Security', 55, [createIssue('critical', 'Hardcoded API key')]),
    createAspect('Testing', 80),
  ]);

  it('should map the AI response onto the summary result', async () => {
    const result = await generateStakeholderSummary(
      auditResult,
      createMockAiService(validResponse),
    );

    expect(result.projectName).toBe('demo-project');
    expect(result.overallScore).toBe(72);
    expect(result.headline).toContain('reasonable shape');
    expect(result.summary).toContain('72 out of 100');
    expect(result.keyRisks).toHaveLength(2);
    expect(result.recommendedActions).toHaveLength(2);
  });

  it('should drop empty entries from risks and actions', async () => {
    const response = JSON.stringify({
      headline: 'Fine.',
      summary: 'All good.',
      keyRisks: ['Real risk', '', ' '.repeat(3)],
      recommendedActions: [],
    });

    const result = await generateStakeholderSummary(auditResult, createMockAiService(response));

    expect(result.keyRisks).toEqual(['Real risk']);
    expect(result.recommendedActions).toEqual([]);
  });

  it('should tolerate missing optional fields', async () => {
    const response = JSON.stringify({ summary: 'Only a summary.' });

    const result = await generateStakeholderSummary(auditResult, createMockAiService(response));

    expect(result.headline).toBe('');
    expect(result.summary).toBe('Only a summary.');
    expect(result.keyRisks).toEqual([]);
    expect(result.recommendedActions).toEqual([]);
  });

  it('should treat non-string and non-array fields as missing', async () => {
    const response = JSON.stringify({
      headline: 42,
      summary: 'Still fine.',
      keyRisks: 'not an array',
      recommendedActions: { first: 'wrapped in an object' },
    });

    const result = await generateStakeholderSummary(auditResult, createMockAiService(response));

    expect(result.headline).toBe('');
    expect(result.summary).toBe('Still fine.');
    expect(result.keyRisks).toEqual([]);
    expect(result.recommendedActions).toEqual([]);
  });

  it('should drop non-string entries from risks and actions', async () => {
    const response = JSON.stringify({
      summary: 'Mixed content.',
      keyRisks: ['Real risk', 42, null, { nested: true }],
      recommendedActions: [true, 'Real action'],
    });

    const result = await generateStakeholderSummary(auditResult, createMockAiService(response));

    expect(result.keyRisks).toEqual(['Real risk']);
    expect(result.recommendedActions).toEqual(['Real action']);
  });

  it('should throw when the response contains neither a headline nor a summary', async () => {
    const response = JSON.stringify({ keyRisks: ['Risk without any summary'] });

    await expect(
      generateStakeholderSummary(auditResult, createMockAiService(response)),
    ).rejects.toThrow('did not contain a stakeholder summary');
  });

  it('should parse a response wrapped in a markdown code fence', async () => {
    const response = `\`\`\`json\n${validResponse}\n\`\`\``;

    const result = await generateStakeholderSummary(auditResult, createMockAiService(response));

    expect(result.summary).toContain('72 out of 100');
  });
});

describe('buildStakeholderSummaryPrompt', () => {
  it('should include the overall score, readiness and aspect scores', () => {
    const auditResult = createAuditResult([createAspect('Security', 55)]);

    const prompt = stakeholderSummarizer.buildStakeholderSummaryPrompt(auditResult);

    expect(prompt).toContain('"overallScore": 72');
    expect(prompt).toContain('"label": "Almost ready"');
    expect(prompt).toContain('"name": "Security"');
    expect(prompt).toContain('non-technical stakeholders');
  });

  it('should list the most severe issues first and cap the list', () => {
    const lowIssues = Array.from({ length: 12 }, (_, index) =>
      createIssue('low', `Low issue ${index.toString()}`),
    );
    const auditResult = createAuditResult([
      createAspect('Quality', 60, lowIssues),
      createAspect('Security', 40, [createIssue('critical', 'Hardcoded API key')]),
    ]);

    const prompt = stakeholderSummarizer.buildStakeholderSummaryPrompt(auditResult);

    const criticalIndex = prompt.indexOf('Hardcoded API key');
    const firstLowIndex = prompt.indexOf('Low issue 0');
    expect(criticalIndex).toBeGreaterThan(-1);
    expect(criticalIndex).toBeLessThan(firstLowIndex);
    // 1 critical + 9 of the 12 low issues fit within the cap of 10
    expect(prompt).toContain('Low issue 8');
    expect(prompt).not.toContain('Low issue 9');
  });

  it('should include issue counts per severity', () => {
    const auditResult = createAuditResult([
      createAspect('Security', 40, [
        createIssue('critical', 'One'),
        createIssue('critical', 'Two'),
        createIssue('medium', 'Three'),
      ]),
    ]);

    const prompt = stakeholderSummarizer.buildStakeholderSummaryPrompt(auditResult);

    expect(prompt).toContain('"critical": 2');
    expect(prompt).toContain('"medium": 1');
  });
});

describe('formatStakeholderSummaryAsMarkdown', () => {
  it('should render all sections', () => {
    const markdown = formatStakeholderSummaryAsMarkdown({
      projectName: 'demo-project',
      timestamp: '2026-07-14T10:00:00.000Z',
      overallScore: 72,
      headline: 'Almost there.',
      summary: 'The project is close to production quality.',
      keyRisks: ['Security gaps'],
      recommendedActions: ['Fix security first', 'Then improve tests'],
    });

    expect(markdown).toContain('# Stakeholder Summary: demo-project');
    expect(markdown).toContain('> Overall Score: 72/100');
    expect(markdown).toContain('**Almost there.**');
    expect(markdown).toContain('The project is close to production quality.');
    expect(markdown).toContain('## Key Risks');
    expect(markdown).toContain('- Security gaps');
    expect(markdown).toContain('## Recommended Actions');
    expect(markdown).toContain('1. Fix security first');
    expect(markdown).toContain('2. Then improve tests');
  });

  it('should omit empty sections', () => {
    const markdown = formatStakeholderSummaryAsMarkdown({
      projectName: 'demo-project',
      timestamp: '2026-07-14T10:00:00.000Z',
      overallScore: 100,
      headline: '',
      summary: 'Everything looks healthy.',
      keyRisks: [],
      recommendedActions: [],
    });

    expect(markdown).toContain('Everything looks healthy.');
    expect(markdown).not.toContain('**');
    expect(markdown).not.toContain('## Key Risks');
    expect(markdown).not.toContain('## Recommended Actions');
  });
});
