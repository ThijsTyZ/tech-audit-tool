import { type AuditResult, type AspectResult, type AuditIssue } from '../types';

export const htmlReporter = {
  generateHtml(result: AuditResult): string {
    const title = `Tech Audit Report: ${result.projectName}`;
    const scoreColor = this.getScoreColor(result.overallScore);

    // Handle date formatting
    const dateDisplay = result.timestamp.endsWith('Z')
      ? new Date(result.timestamp).toLocaleString()
      : result.timestamp.replace('T', ' ').split('.')[0];

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    :root {
      --primary: #3b82f6;
      --bg: #f8fafc;
      --surface: #ffffff;
      --text: #1e293b;
      --text-secondary: #64748b;
      --border: #e2e8f0;
      
      --severity-critical: #ef4444;
      --severity-high: #f97316;
      --severity-medium: #eab308;
      --severity-low: #3b82f6;
      --severity-info: #06b6d4;
      
      --score-high: #22c55e;
      --score-medium: #eab308;
      --score-low: #ef4444;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: var(--bg);
      color: var(--text);
      line-height: 1.5;
      margin: 0;
      padding: 2rem;
    }

    .container {
      max-width: 1200px;
      margin: 0 auto;
    }

    header {
      margin-bottom: 2rem;
      border-bottom: 1px solid var(--border);
      padding-bottom: 1rem;
    }

    h1 { margin: 0; font-size: 2rem; }
    h2 { margin-top: 2rem; font-size: 1.5rem; }
    h3 { margin: 0; font-size: 1.25rem; }

    .meta {
      color: var(--text-secondary);
      margin-top: 0.5rem;
    }

    .score-card {
      background: var(--surface);
      border-radius: 0.5rem;
      padding: 1.5rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 2rem;
    }

    .overall-score {
      font-size: 3rem;
      font-weight: bold;
      color: ${scoreColor};
    }

    .summary-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 1rem;
      margin-bottom: 2rem;
    }

    .aspect-card {
      background: var(--surface);
      border-radius: 0.5rem;
      padding: 1rem;
      border: 1px solid var(--border);
    }
    
    .aspect-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.5rem;
    }
    
    .aspect-score {
      font-weight: bold;
    }

    .details-section {
      background: var(--surface);
      border-radius: 0.5rem;
      padding: 1.5rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
    }

    .aspect-detail {
      margin-bottom: 2rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--border);
    }

    .aspect-detail:last-child {
      border-bottom: none;
    }

    .issue {
      background: #f1f5f9;
      border-radius: 0.25rem;
      padding: 1rem;
      margin-top: 1rem;
      border-left: 4px solid var(--border);
    }

    .issue.critical { border-left-color: var(--severity-critical); }
    .issue.high { border-left-color: var(--severity-high); }
    .issue.medium { border-left-color: var(--severity-medium); }
    .issue.low { border-left-color: var(--severity-low); }
    .issue.info { border-left-color: var(--severity-info); }

    .tag {
      display: inline-block;
      padding: 0.25rem 0.5rem;
      border-radius: 9999px;
      font-size: 0.75rem;
      font-weight: bold;
      color: white;
      text-transform: uppercase;
    }
    
    .tag.critical { background: var(--severity-critical); }
    .tag.high { background: var(--severity-high); }
    .tag.medium { background: var(--severity-medium); }
    .tag.low { background: var(--severity-low); }
    .tag.info { background: var(--severity-info); }

    code {
      background: #e2e8f0;
      padding: 0.2rem 0.4rem;
      border-radius: 0.25rem;
      font-family: monospace;
      font-size: 0.9em;
    }

    pre {
      background: #1e293b;
      color: #f1f5f9;
      padding: 1rem;
      border-radius: 0.5rem;
      overflow-x: auto;
    }
    
    .recommendation {
      margin-top: 0.5rem;
      font-style: italic;
      color: var(--text-secondary);
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>${this.escapeHtml(result.projectName)} ${result.isPullRequestMode ? '<span class="tag info" style="font-size: 0.5em; vertical-align: middle;">PR Mode</span>' : ''}</h1>
      <div class="meta">Audit Date: ${dateDisplay}</div>
    </header>

    <div class="score-card">
      <div>
        <h2>Overall Score</h2>
        <div class="meta">Based on ${result.aspects.length} aspects</div>
      </div>
      <div class="overall-score">${result.overallScore}</div>
    </div>

    <h2>Summary</h2>
    <div class="summary-grid">
      ${result.aspects.map((aspect) => this.renderAspectSummary(aspect)).join('')}
    </div>

    <h2>Detailed Findings</h2>
    <div class="details-section">
      ${result.aspects.map((aspect) => this.renderAspectDetail(aspect)).join('')}
    </div>
  </div>
</body>
</html>`;
  },

  renderAspectSummary(aspect: AspectResult): string {
    const color = this.getScoreColor(aspect.score);
    const id = this.sanitizeId(aspect.aspectName);
    return `
      <a href="#${id}" style="text-decoration: none; color: inherit; display: block;">
        <div class="aspect-card">
          <div class="aspect-header">
            <h3>${this.escapeHtml(aspect.aspectName)}</h3>
            <span class="aspect-score" style="color: ${color}">${aspect.score}</span>
          </div>
          <div class="meta">${aspect.issues.length} issues found</div>
        </div>
      </a>
    `;
  },

  renderAspectDetail(aspect: AspectResult): string {
    const color = this.getScoreColor(aspect.score);

    let issuesHtml = '';
    if (aspect.issues.length > 0) {
      issuesHtml = `
          <h4>Issues</h4>
          ${aspect.issues.map((issue) => this.renderIssue(issue)).join('')}
        `;
    }

    return `
      <div class="aspect-detail" id="${this.sanitizeId(aspect.aspectName)}">
        <div class="aspect-header">
          <h3>${this.escapeHtml(aspect.aspectName)}</h3>
          <span class="aspect-score" style="color: ${color}">${aspect.score}/100</span>
        </div>
        <p>${this.escapeHtml(aspect.summary)}</p>
        ${aspect.details ? `<p><strong>Details:</strong><br>${this.escapeHtml(aspect.details).replaceAll('\n', '<br>')}</p>` : ''}
        ${issuesHtml}
      </div>
    `;
  },

  renderIssue(issue: AuditIssue): string {
    let fileInfo = '';
    if (issue.filePath) {
      const location = issue.line ? `${issue.filePath}:${issue.line}` : issue.filePath;
      fileInfo = `<div style="margin-top: 0.5rem;">File: <code>${this.escapeHtml(location)}</code></div>`;
    }

    const snippetHtml = issue.snippet ? `<pre>${this.escapeHtml(issue.snippet)}</pre>` : '';
    const detailsHtml = issue.details
      ? `<div style="margin-top: 0.5rem; white-space: pre-wrap;">${this.escapeHtml(issue.details)}</div>`
      : '';
    const recommendationHtml = issue.recommendation
      ? `<div class="recommendation">Recommendation: ${this.escapeHtml(issue.recommendation)}</div>`
      : '';

    return `
      <div class="issue ${issue.severity}">
        <div>
          <span class="tag ${issue.severity}">${issue.severity}</span>
          <strong>${this.escapeHtml(issue.message)}</strong>
        </div>
        
        ${fileInfo}
        ${snippetHtml}
        ${detailsHtml}
        ${recommendationHtml}
      </div>
    `;
  },

  getScoreColor(score: number): string {
    if (score >= 80) return 'var(--score-high)';
    if (score >= 50) return 'var(--score-medium)';
    return 'var(--score-low)';
  },

  escapeHtml(unsafe: string): string {
    return unsafe
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  },

  sanitizeId(name: string): string {
    return name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/(^-)|(-$)/g, '');
  },
};
