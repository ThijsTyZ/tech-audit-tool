import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditCategory, type AuditResult } from '../types';
import { pdfReporter } from './PdfReporter';

interface RecordedDocumentState {
  readonly texts: Array<string>;
  addPageCalls: number;
  y: number;
}

interface ChainableRecordingDocument {
  readonly y: number;
  fontSize: () => ChainableRecordingDocument;
  fillColor: () => ChainableRecordingDocument;
  moveDown: () => ChainableRecordingDocument;
  addPage: () => ChainableRecordingDocument;
  text: (value: string) => ChainableRecordingDocument;
}

/**
 * A minimal chainable stand-in for `PDFKit.PDFDocument` that records every
 * `.text()` call and `.addPage()` invocation instead of rendering, so render
 * methods can be asserted against directly without decoding a compressed PDF
 * content stream.
 */
function createRecordingDocument(initialY = 100): {
  readonly doc: PDFKit.PDFDocument;
  readonly state: RecordedDocumentState;
} {
  const state: RecordedDocumentState = { texts: [], addPageCalls: 0, y: initialY };
  const chainable: ChainableRecordingDocument = {
    get y(): number {
      return state.y;
    },
    fontSize(): ChainableRecordingDocument {
      return chainable;
    },
    fillColor(): ChainableRecordingDocument {
      return chainable;
    },
    moveDown(): ChainableRecordingDocument {
      return chainable;
    },
    addPage(): ChainableRecordingDocument {
      state.addPageCalls += 1;
      state.y = 50;
      return chainable;
    },
    text(value: string): ChainableRecordingDocument {
      state.texts.push(value);
      state.y += 20;
      return chainable;
    },
  };
  return { doc: chainable as unknown as PDFKit.PDFDocument, state };
}

function makeResult(overrides: Partial<AuditResult> = {}): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-01-01T00:00:00.000Z',
    overallScore: 65,
    aspects: [
      {
        aspectId: 'typescript' as AspectId,
        aspectName: 'TypeScript Configuration',
        score: 90,
        summary: 'Well configured.',
        details: '',
        issues: [],
      },
      {
        aspectId: 'npm-audit' as AspectId,
        aspectName: 'NPM Audit',
        score: 40,
        summary: 'Vulnerable dependencies found.',
        details: '',
        issues: [
          {
            severity: 'critical',
            message: 'Critical vulnerability in lodash',
            filePath: 'package.json',
            line: 12,
          },
          {
            severity: 'medium',
            message: 'Outdated dependency',
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe('pdfReporter', () => {
  describe('generatePdf', () => {
    it('produces a valid PDF buffer', async () => {
      const buffer = await pdfReporter.generatePdf(makeResult());
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(100);
    });

    it('resolves with a non-trivial buffer for a project with no issues', async () => {
      const buffer = await pdfReporter.generatePdf(
        makeResult({
          aspects: [
            {
              aspectId: 'typescript' as AspectId,
              aspectName: 'TypeScript Configuration',
              score: 100,
              summary: 'Perfect.',
              details: '',
              issues: [],
            },
          ],
        }),
      );
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('accepts aspect category metadata without throwing', async () => {
      const aspectCategories = new Map<AspectId, AuditCategory>([
        ['typescript' as AspectId, 'typescript'],
        ['npm-audit' as AspectId, 'security'],
      ]);
      const buffer = await pdfReporter.generatePdf(makeResult(), aspectCategories);
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('includes production readiness details when present', async () => {
      const buffer = await pdfReporter.generatePdf(
        makeResult({
          productionReadiness: {
            level: 4,
            label: 'Needs Work',
            mustFixCount: 2,
            shouldImproveCount: 1,
            blockers: ['Critical vulnerability must be fixed'],
          },
        }),
      );
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(100);
    });

    it('handles a large number of issues by paginating', async () => {
      const manyIssues = Array.from({ length: 60 }, (_unused, index) => ({
        severity: 'low' as const,
        message: `Issue number ${index.toString()}`,
      }));
      const buffer = await pdfReporter.generatePdf(
        makeResult({
          aspects: [
            {
              aspectId: 'quality' as AspectId,
              aspectName: 'Quality',
              score: 50,
              summary: 'Many issues.',
              details: '',
              issues: manyIssues,
            },
          ],
        }),
      );
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });
  });

  describe('renderHeader', () => {
    it('writes the project name and overall score', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderHeader(doc, makeResult({ overallScore: 42 }));
      expect(state.texts.some((text) => text.includes('test-project'))).toBe(true);
      expect(state.texts).toContain('42/100');
    });

    it('notes pull request review mode when applicable', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderHeader(doc, makeResult({ isPullRequestMode: true }));
      expect(state.texts).toContain('Pull Request Review Mode');
    });
  });

  describe('renderFailedAspects', () => {
    const failedAspects = [
      {
        aspectId: 'secrets' as AspectId,
        aspectName: 'Secrets',
        reason: 'Timed out after 60s',
        isTimeout: true,
      },
    ];

    it('names each failed aspect with its reason and marks the audit as incomplete', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderFailedAspects(doc, makeResult({ failedAspects }));
      expect(state.texts).toContain('Incomplete Audit: Failed Aspects');
      expect(state.texts).toContain('• Secrets: Timed out after 60s');
    });

    it('writes nothing when no aspect failed', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderFailedAspects(doc, makeResult());
      expect(state.texts).toHaveLength(0);
    });

    it('does not report a clean result when aspects failed', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderTopIssues(doc, makeResult({ aspects: [], failedAspects }));
      expect(state.texts).not.toContain('No issues found.');
      expect(state.texts).toContain(
        'No issues found in the aspects that ran; the audit is incomplete.',
      );
    });
  });

  describe('renderProductionReadiness', () => {
    it('writes the readiness level, label, must-fix/should-improve counts, and blockers', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderProductionReadiness(
        doc,
        makeResult({
          productionReadiness: {
            level: 4,
            label: 'Needs Work',
            mustFixCount: 2,
            shouldImproveCount: 1,
            blockers: ['Critical vulnerability must be fixed'],
          },
        }),
      );
      expect(state.texts.some((text) => text.includes('4/10') && text.includes('Needs Work'))).toBe(
        true,
      );
      expect(state.texts.some((text) => text.includes('2 critical/high'))).toBe(true);
      expect(state.texts.some((text) => text.includes('1 medium-severity'))).toBe(true);
      expect(
        state.texts.some((text) => text.includes('Critical vulnerability must be fixed')),
      ).toBe(true);
    });

    it('writes nothing when production readiness is absent', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderProductionReadiness(doc, makeResult());
      expect(state.texts).toHaveLength(0);
    });
  });

  describe('renderAspectTable', () => {
    it('writes each aspect score and issue count', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderAspectTable(doc, makeResult());
      expect(state.texts).toContain('90/100');
      expect(state.texts.some((text) => text.includes('TypeScript Configuration'))).toBe(true);
      expect(
        state.texts.some((text) => text.includes('NPM Audit') && text.includes('2 issue(s)')),
      ).toBe(true);
    });

    it('appends the category label when aspect category metadata is provided', () => {
      const { doc, state } = createRecordingDocument();
      const aspectCategories = new Map<AspectId, AuditCategory>([
        ['npm-audit' as AspectId, 'security'],
      ]);
      pdfReporter.renderAspectTable(doc, makeResult(), aspectCategories);
      expect(state.texts.some((text) => text.includes('NPM Audit (security)'))).toBe(true);
    });
  });

  describe('renderTopIssues', () => {
    it('writes severity, message, and file location for each issue', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderTopIssues(doc, makeResult());
      expect(state.texts).toContain('[CRITICAL]');
      expect(state.texts.some((text) => text.includes('Critical vulnerability in lodash'))).toBe(
        true,
      );
      expect(state.texts.some((text) => text.includes('package.json:12'))).toBe(true);
    });

    it('reports no issues found when there are none', () => {
      const { doc, state } = createRecordingDocument();
      pdfReporter.renderTopIssues(doc, makeResult({ aspects: [] }));
      expect(state.texts).toContain('No issues found.');
    });

    it('starts a new page once the cursor passes the page-break threshold', () => {
      const { doc, state } = createRecordingDocument(750);
      const manyIssues = Array.from({ length: 3 }, (_unused, index) => ({
        severity: 'low' as const,
        message: `Issue number ${index.toString()}`,
      }));
      pdfReporter.renderTopIssues(
        doc,
        makeResult({
          aspects: [
            {
              aspectId: 'quality' as AspectId,
              aspectName: 'Quality',
              score: 50,
              summary: '',
              details: '',
              issues: manyIssues,
            },
          ],
        }),
      );
      expect(state.addPageCalls).toBeGreaterThan(0);
    });
  });
});
