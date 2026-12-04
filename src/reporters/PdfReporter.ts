import PDFDocument from 'pdfkit';

import { type AspectId, type AuditCategory, type AuditIssue, type AuditResult } from '../types';

const severityOrder: Readonly<Record<string, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const severityColor: Readonly<Record<string, string>> = {
  critical: '#B91C1C',
  high: '#C2410C',
  medium: '#A16207',
  low: '#1D4ED8',
  info: '#4B5563',
};

function getScoreColor(score: number): string {
  if (score >= 90) return '#15803D';
  if (score >= 70) return '#65A30D';
  if (score >= 50) return '#CA8A04';
  if (score >= 30) return '#EA580C';
  return '#B91C1C';
}

function collectTopIssues(
  result: AuditResult,
  limit: number,
): ReadonlyArray<{ readonly aspectName: string; readonly issue: AuditIssue }> {
  const allIssues = result.aspects.flatMap((aspect) =>
    aspect.issues.map((issue) => ({ aspectName: aspect.aspectName, issue })),
  );
  return allIssues
    .toSorted(
      (a, b) => (severityOrder[a.issue.severity] ?? 4) - (severityOrder[b.issue.severity] ?? 4),
    )
    .slice(0, limit);
}

export const pdfReporter = {
  /**
   * Renders a management-facing PDF summary of the audit result: overall
   * score, per-category scores, and the highest-severity issues. Intended for
   * stakeholder distribution (email, shared drive) rather than as a full
   * replacement for the markdown/HTML reports.
   */
  async generatePdf(
    result: AuditResult,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
  ): Promise<Buffer> {
    const document = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Array<Buffer> = [];
    document.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    const done = new Promise<Buffer>((resolve, reject) => {
      document.on('end', () => {
        resolve(Buffer.concat(chunks));
      });
      document.on('error', reject);
    });

    this.renderHeader(document, result);
    this.renderFailedAspects(document, result);
    this.renderProductionReadiness(document, result);
    this.renderAspectTable(document, result, aspectCategories);
    this.renderTopIssues(document, result);

    document.end();
    return done;
  },

  renderHeader(document: PDFKit.PDFDocument, result: AuditResult): void {
    document
      .fontSize(20)
      .fillColor('#111827')
      .text(`Tech Audit Report: ${result.projectName}`, { align: 'left' });

    const dateDisplay = result.timestamp.endsWith('Z')
      ? new Date(result.timestamp).toLocaleString()
      : result.timestamp.replace('T', ' ').split('.', 1)[0];
    document
      .fontSize(10)
      .fillColor('#6B7280')
      .text(`Generated ${dateDisplay ?? result.timestamp}`);

    if (result.isPullRequestMode === true) {
      document.fillColor('#4B5563').text('Pull Request Review Mode');
    }

    document.moveDown(0.5);
    document
      .fontSize(36)
      .fillColor(getScoreColor(result.overallScore))
      .text(`${result.overallScore.toString()}/100`, { continued: false });
    document.fontSize(10).fillColor('#6B7280').text('Overall Score');
    document.moveDown(1);
  },

  /**
   * Names the aspects that threw or timed out and marks the audit as incomplete. They are
   * not part of the score or the issue list, so without this a failed check would be invisible.
   */
  renderFailedAspects(document: PDFKit.PDFDocument, result: AuditResult): void {
    const failed = result.failedAspects;
    if (failed === undefined || failed.length === 0) return;

    document
      .fontSize(14)
      .fillColor('#B91C1C')
      .text('Incomplete Audit: Failed Aspects', { underline: true });
    document.moveDown(0.3);
    document
      .fontSize(10)
      .fillColor('#374151')
      .text(
        'These aspects threw an error or timed out. They are not included in the overall score or the issues below.',
      );
    for (const aspect of failed) {
      document.fontSize(10).fillColor('#374151').text(`• ${aspect.aspectName}: ${aspect.reason}`);
    }
    document.moveDown(1);
  },

  renderProductionReadiness(document: PDFKit.PDFDocument, result: AuditResult): void {
    const readiness = result.productionReadiness;
    if (readiness === undefined) return;

    document.fontSize(14).fillColor('#111827').text('Executive Summary', { underline: true });
    document.moveDown(0.3);
    document
      .fontSize(11)
      .fillColor('#374151')
      .text(`Production Readiness: ${readiness.level.toString()}/10 — ${readiness.label}`);

    if (readiness.mustFixCount > 0) {
      document.text(
        `${readiness.mustFixCount.toString()} critical/high issue(s) must be resolved before production.`,
      );
    }
    if (readiness.shouldImproveCount > 0) {
      document.text(
        `${readiness.shouldImproveCount.toString()} medium-severity issue(s) to improve.`,
      );
    }
    if (readiness.blockers.length > 0) {
      document.moveDown(0.2);
      document.fontSize(11).fillColor('#111827').text('Blockers:');
      for (const blocker of readiness.blockers) {
        document.fontSize(10).fillColor('#374151').text(`• ${blocker}`);
      }
    }
    document.moveDown(1);
  },

  renderAspectTable(
    document: PDFKit.PDFDocument,
    result: AuditResult,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
  ): void {
    document.fontSize(14).fillColor('#111827').text('Aspect Scores', { underline: true });
    document.moveDown(0.3);

    for (const aspect of result.aspects) {
      const category = aspectCategories?.get(aspect.aspectId);
      const label =
        category === undefined ? aspect.aspectName : `${aspect.aspectName} (${category})`;
      document
        .fontSize(10)
        .fillColor(getScoreColor(aspect.score))
        .text(`${aspect.score.toString()}/100`, { continued: true, width: 60 })
        .fillColor('#374151')
        .text(`  ${label} — ${aspect.issues.length.toString()} issue(s)`);
    }
    document.moveDown(1);
  },

  renderTopIssues(document: PDFKit.PDFDocument, result: AuditResult): void {
    const topIssues = collectTopIssues(result, 25);
    document.fontSize(14).fillColor('#111827').text('Top Issues', { underline: true });
    document.moveDown(0.3);

    if (topIssues.length === 0) {
      const hasFailedAspects = (result.failedAspects?.length ?? 0) > 0;
      document
        .fontSize(11)
        .fillColor('#374151')
        .text(
          hasFailedAspects
            ? 'No issues found in the aspects that ran; the audit is incomplete.'
            : 'No issues found.',
        );
      return;
    }

    for (const { aspectName, issue } of topIssues) {
      if (document.y > 730) {
        document.addPage();
      }
      const color = severityColor[issue.severity] ?? '#374151';
      document
        .fontSize(10)
        .fillColor(color)
        .text(`[${issue.severity.toUpperCase()}]`, { continued: true })
        .fillColor('#111827')
        .text(` ${issue.message}`);
      const lineSuffix = issue.line === undefined ? '' : `:${issue.line.toString()}`;
      const location = issue.filePath === undefined ? undefined : `${issue.filePath}${lineSuffix}`;
      const locationSuffix = location === undefined ? '' : `  ·  ${location}`;
      document.fontSize(9).fillColor('#6B7280').text(`  ${aspectName}${locationSuffix}`);
      document.moveDown(0.3);
    }
  },
};
