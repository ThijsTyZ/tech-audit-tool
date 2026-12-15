import path from 'node:path';

import { formatSamplingNote } from '../core/LargeRepository';
import { type ScoreComparison } from '../core/ScoreHistory';
import { formatCost } from '../core/TechDebt';
import {
  describeTypeSafetyCounts,
  formatSignedCount,
  isTypeSafetyRegression,
  typeSafetyLabels,
} from '../core/TypeSafetyTrend';
import {
  type AspectId,
  type AuditCategory,
  type AuditConfig,
  type AuditIssue,
  type AuditResult,
  type AspectResult,
} from '../types';
import { describeCoverageGaps, isCoverageIncomplete } from '../utils/aiStructuredResponse';
import { describePullRequestDiffBase } from '../utils/pullRequestDiffBase';

export const htmlReporter = {
  generateHtml(
    result: AuditResult,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
    projectRoot?: string,
    issuesOnly = false,
    config?: AuditConfig,
    scoreComparison?: ScoreComparison,
  ): string {
    const title = `Tech Audit Report: ${this.escapeHtml(result.projectName)}`;
    const scoreColor = this.getScoreColor(result.overallScore);

    // Handle date formatting
    const dateDisplay = result.timestamp.endsWith('Z')
      ? new Date(result.timestamp).toLocaleString()
      : result.timestamp.replace('T', ' ').split('.', 1)[0];

    // Collect unique categories present in this result
    const presentCategories = [
      ...new Set(
        result.aspects
          .map((aspect) => aspectCategories?.get(aspect.aspectId))
          .filter((category): category is AuditCategory => category !== undefined),
      ),
    ].toSorted((a, b) => a.localeCompare(b));

    const categoryOptionsHtml =
      presentCategories.length > 0
        ? presentCategories
            .map((category) => {
              const escapedCategory = this.escapeHtml(category);
              const categoryLabel = this.escapeHtml(
                category.charAt(0).toUpperCase() + category.slice(1),
              );

              return `<option value="${escapedCategory}">${categoryLabel}</option>`;
            })
            .join('')
        : '';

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

    .controls-bar {
      background: var(--surface);
      border-radius: 0.5rem;
      padding: 1rem 1.5rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      margin-bottom: 1.5rem;
      display: flex;
      flex-wrap: wrap;
      gap: 1rem;
      align-items: center;
    }

    .controls-group {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }

    .controls-group label {
      font-size: 0.875rem;
      color: var(--text-secondary);
      white-space: nowrap;
    }

    .controls-bar input[type="search"],
    .controls-bar select {
      padding: 0.375rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 0.375rem;
      font-size: 0.875rem;
      color: var(--text);
      background: var(--bg);
      outline: none;
    }

    .controls-bar input[type="search"]:focus,
    .controls-bar select:focus {
      border-color: var(--primary);
      box-shadow: 0 0 0 2px rgba(59,130,246,0.2);
    }

    .controls-bar input[type="search"] {
      min-width: 200px;
    }

    .btn {
      padding: 0.375rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 0.375rem;
      font-size: 0.875rem;
      background: var(--bg);
      color: var(--text);
      cursor: pointer;
      white-space: nowrap;
    }

    .btn:hover {
      background: var(--border);
    }

    .btn.active {
      background: var(--primary);
      color: white;
      border-color: var(--primary);
    }

    .filter-results {
      font-size: 0.875rem;
      color: var(--text-secondary);
      margin-left: auto;
    }

    .details-section {
      background: var(--surface);
      border-radius: 0.5rem;
      padding: 1.5rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
    }

    .files-scanned-section {
      background: var(--surface);
      border-radius: 0.5rem;
      padding: 1.5rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      margin-top: 2rem;
    }

    .files-scanned-section summary {
      cursor: pointer;
      user-select: none;
      font-weight: 600;
      font-size: 1.1rem;
      padding: 0.25rem 0;
    }

    .files-scanned-section summary:hover {
      color: var(--primary);
    }

    .files-scanned-list {
      list-style: none;
      padding: 0;
      margin: 0.75rem 0 0 0;
      max-height: 400px;
      overflow-y: auto;
      font-family: monospace;
      font-size: 0.85rem;
      line-height: 1.6;
    }

    .files-scanned-list li {
      padding: 0.15rem 0.5rem;
      border-bottom: 1px solid var(--border);
    }

    .files-scanned-list li:last-child {
      border-bottom: none;
    }

    .files-scanned-search {
      width: 100%;
      max-width: 400px;
      padding: 0.4rem 0.6rem;
      margin-top: 0.75rem;
      border: 1px solid var(--border);
      border-radius: 0.25rem;
      font-size: 0.875rem;
    }

    .aspect-detail {
      margin-bottom: 2rem;
      padding-bottom: 1rem;
      border-bottom: 1px solid var(--border);
    }

    .aspect-detail:last-child {
      border-bottom: none;
    }

    .aspect-detail-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.5rem;
      cursor: pointer;
      user-select: none;
      padding: 0.25rem 0;
    }

    .aspect-detail-header:hover .aspect-title {
      color: var(--primary);
    }

    .aspect-title-row {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }

    .collapse-icon {
      font-size: 0.75rem;
      color: var(--text-secondary);
      transition: transform 0.2s;
      flex-shrink: 0;
    }

    .aspect-detail.collapsed .collapse-icon {
      transform: rotate(-90deg);
    }

    .category-badge {
      display: inline-block;
      padding: 0.125rem 0.5rem;
      border-radius: 9999px;
      font-size: 0.7rem;
      font-weight: 600;
      background: var(--border);
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .aspect-body {
      overflow: hidden;
    }

    .aspect-detail.collapsed .aspect-body {
      display: none;
    }

    .no-results-message {
      color: var(--text-secondary);
      font-style: italic;
      padding: 1rem 0;
      text-align: center;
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

    .file-link {
      color: var(--primary);
      text-decoration: none;
    }

    .file-link:hover {
      text-decoration: underline;
    }

    .file-link code {
      color: inherit;
    }

    .code-context {
      background: #1e293b;
      border-radius: 0.5rem;
      overflow-x: auto;
      margin-top: 0.5rem;
    }

    .code-context table {
      border-collapse: collapse;
      width: 100%;
      font-family: monospace;
      font-size: 0.85em;
      line-height: 1.6;
    }

    .code-context .line-number {
      color: #64748b;
      text-align: right;
      padding: 0 0.75rem;
      user-select: none;
      white-space: nowrap;
      width: 1%;
    }

    .code-context .line-content {
      color: #f1f5f9;
      padding: 0 1rem 0 0;
      white-space: pre;
    }

    .code-context .issue-line {
      background: rgba(239, 68, 68, 0.15);
    }

    .code-context .issue-line .line-number {
      color: #ef4444;
      font-weight: bold;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>${this.escapeHtml(result.projectName)} ${result.isPullRequestMode ? '<span class="tag info" style="font-size: 0.5em; vertical-align: middle;">PR Mode</span>' : ''}</h1>
      <div class="meta">Audit Date: ${dateDisplay}</div>
      ${this.renderPullRequestDiffBase(result)}
    </header>

    ${
      issuesOnly
        ? `${this.renderFailedAspects(result)}${this.renderSkippedAspects(result)}`
        : `<div class="score-card">
      <div>
        <h2>Overall Score</h2>
        <div class="meta">Based on ${result.aspects.length} aspects</div>
      </div>
      <div class="overall-score">${result.overallScore}</div>
    </div>

    ${this.renderFailedAspects(result)}
    ${this.renderSkippedAspects(result)}

    ${this.renderExecutiveSummary(result)}

    ${this.renderQualityBudget(result, config)}

    ${this.renderTypeSafety(result, scoreComparison)}

    ${this.renderTechDebt(result)}

    <h2>Summary</h2>
    <div class="summary-grid">
      ${result.aspects.map((aspect) => this.renderAspectSummary(aspect, aspectCategories?.get(aspect.aspectId))).join('')}
    </div>`
    }

    <h2>Detailed Findings</h2>
    <div class="controls-bar" role="search" aria-label="Filter and sort findings">
      <div class="controls-group">
        <label for="issue-search">Search:</label>
        <input type="search" id="issue-search" placeholder="Search issues..." aria-label="Search issues" />
      </div>
      <div class="controls-group">
        <label for="severity-filter">Severity:</label>
        <select id="severity-filter" aria-label="Filter by severity">
          <option value="">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
          <option value="info">Info</option>
        </select>
      </div>${
        categoryOptionsHtml
          ? `
      <div class="controls-group">
        <label for="category-filter">Category:</label>
        <select id="category-filter" aria-label="Filter by category">
          <option value="">All categories</option>
          ${categoryOptionsHtml}
        </select>
      </div>`
          : ''
      }
      <div class="controls-group">
        <button id="sort-score-btn" class="btn" aria-pressed="false">Sort by Score (Worst First)</button>
      </div>
      <div class="controls-group">
        <button id="expand-all-btn" class="btn">Expand All</button>
        <button id="collapse-all-btn" class="btn">Collapse All</button>
      </div>${
        projectRoot
          ? `
      <div class="controls-group">
        <label for="editor-select">Open in:</label>
        <select id="editor-select" aria-label="Select editor for file links">
          <option value="vscode">VS Code</option>
          <option value="cursor">Cursor</option>
          <option value="webstorm">WebStorm</option>
          <option value="idea">IntelliJ IDEA</option>
        </select>
      </div>`
          : ''
      }
      <span class="filter-results" id="filter-results" aria-live="polite"></span>
    </div>
    <div class="details-section">
      <div id="details-container">
        ${(issuesOnly
          ? result.aspects.filter((aspect) => aspect.issues.length > 0)
          : result.aspects
        )
          .map((aspect) =>
            this.renderAspectDetail(aspect, aspectCategories?.get(aspect.aspectId), projectRoot),
          )
          .join('')}
      </div>
      <div class="no-results-message" id="no-results-message" style="display:none">No aspects match the current filters.</div>
    </div>
    ${issuesOnly ? '' : this.renderFilesScanned(result)}
  </div>
  <script>
    (function () {
      var detailsContainer = document.getElementById('details-container');
      var noResultsMessage = document.getElementById('no-results-message');
      var filterResultsEl = document.getElementById('filter-results');
      if (!detailsContainer || !noResultsMessage || !filterResultsEl) return;
      var severities = ['critical', 'high', 'medium', 'low', 'info'];
      var aspectDetails = Array.from(detailsContainer.querySelectorAll('.aspect-detail'));
      var originalOrder = aspectDetails.slice();
      var isSortedByScore = false;

      function applyFilters() {
        var searchEl = document.getElementById('issue-search');
        var severityEl = document.getElementById('severity-filter');
        var searchQuery = searchEl ? (searchEl.value || '').toLowerCase().trim() : '';
        var severityValue = severityEl ? severityEl.value : '';
        var categoryFilterEl = document.getElementById('category-filter');
        var categoryValue = categoryFilterEl ? categoryFilterEl.value : '';
        var visibleAspects = 0;

        aspectDetails.forEach(function (aspectEl) {
          var category = aspectEl.getAttribute('data-category') || '';
          var aspectName = (aspectEl.getAttribute('data-aspect-name') || '').toLowerCase();

          if (categoryValue && category !== categoryValue) {
            aspectEl.style.display = 'none';
            return;
          }

          var issues = Array.from(aspectEl.querySelectorAll('.issue'));
          var visibleIssues = 0;

          issues.forEach(function (issueEl) {
            var issueSeverity = '';
            for (var s = 0; s < severities.length; s++) {
              if (issueEl.classList.contains(severities[s])) {
                issueSeverity = severities[s];
                break;
              }
            }
            var issueText = (issueEl.textContent || '').toLowerCase();
            var matchesSeverity = !severityValue || issueSeverity === severityValue;
            var matchesSearch = !searchQuery || issueText.indexOf(searchQuery) !== -1;

            if (matchesSeverity && matchesSearch) {
              issueEl.style.display = '';
              visibleIssues++;
            } else {
              issueEl.style.display = 'none';
            }
          });

          var aspectSummaryText = (aspectEl.querySelector('p') ? aspectEl.querySelector('p').textContent || '' : '').toLowerCase();
          var aspectMatchesSearch = !searchQuery || aspectName.indexOf(searchQuery) !== -1 || aspectSummaryText.indexOf(searchQuery) !== -1;

          var shouldHide = false;
          if (issues.length > 0 && visibleIssues === 0 && (severityValue || (searchQuery && !aspectMatchesSearch))) {
            shouldHide = true;
          } else if (issues.length === 0 && (severityValue || (searchQuery && !aspectMatchesSearch))) {
            shouldHide = true;
          }

          if (shouldHide) {
            aspectEl.style.display = 'none';
          } else {
            aspectEl.style.display = '';
            visibleAspects++;
          }
        });

        noResultsMessage.style.display = visibleAspects === 0 ? '' : 'none';
        filterResultsEl.textContent = visibleAspects + ' of ' + aspectDetails.length + ' aspects shown';
      }

      function applySorting() {
        var sorted = isSortedByScore
          ? aspectDetails.slice().sort(function (a, b) {
              return parseInt(a.getAttribute('data-score') || '0', 10) - parseInt(b.getAttribute('data-score') || '0', 10);
            })
          : originalOrder.slice();
        sorted.forEach(function (el) {
          detailsContainer.appendChild(el);
        });
        applyFilters();
      }

      function toggleCollapse(aspectEl) {
        var isCollapsed = aspectEl.classList.toggle('collapsed');
        var header = aspectEl.querySelector('.aspect-detail-header');
        if (header) {
          header.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        }
      }

      aspectDetails.forEach(function (aspectEl) {
        var header = aspectEl.querySelector('.aspect-detail-header');
        if (!header) return;
        header.addEventListener('click', function () {
          toggleCollapse(aspectEl);
        });
        header.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            toggleCollapse(aspectEl);
          }
        });
      });

      var searchInputEl = document.getElementById('issue-search');
      var severityFilterEl = document.getElementById('severity-filter');
      if (searchInputEl) searchInputEl.addEventListener('input', applyFilters);
      if (severityFilterEl) severityFilterEl.addEventListener('change', applyFilters);
      var categoryFilterEl = document.getElementById('category-filter');
      if (categoryFilterEl) {
        categoryFilterEl.addEventListener('change', applyFilters);
      }

      var sortBtn = document.getElementById('sort-score-btn');
      if (sortBtn) {
        sortBtn.addEventListener('click', function () {
          isSortedByScore = !isSortedByScore;
          this.textContent = isSortedByScore ? 'Original Order' : 'Sort by Score (Worst First)';
          this.setAttribute('aria-pressed', isSortedByScore ? 'true' : 'false');
          this.classList.toggle('active', isSortedByScore);
          applySorting();
        });
      }

      var expandAllBtn = document.getElementById('expand-all-btn');
      if (expandAllBtn) {
        expandAllBtn.addEventListener('click', function () {
          aspectDetails.forEach(function (aspectEl) {
            aspectEl.classList.remove('collapsed');
            var header = aspectEl.querySelector('.aspect-detail-header');
            if (header) header.setAttribute('aria-expanded', 'true');
          });
        });
      }

      var collapseAllBtn = document.getElementById('collapse-all-btn');
      if (collapseAllBtn) {
        collapseAllBtn.addEventListener('click', function () {
          aspectDetails.forEach(function (aspectEl) {
            aspectEl.classList.add('collapsed');
            var header = aspectEl.querySelector('.aspect-detail-header');
            if (header) header.setAttribute('aria-expanded', 'false');
          });
        });
      }

      applyFilters();
    })();

    // Editor link handler
    (function () {
      var editorSelect = document.getElementById('editor-select');
      if (!editorSelect) return;

      var STORAGE_KEY = 'tech-audit-editor';
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved) editorSelect.value = saved;

      function encodeEditorPath(filePath) {
        return encodeURI(filePath).replace(/[?]/g, '%3F').replace(/#/g, '%23');
      }

      function encodeEditorQueryPath(filePath) {
        return encodeURIComponent(filePath);
      }

      function buildEditorUrl(editor, filePath, line) {
        var encodedPath = encodeEditorPath(filePath);
        var encodedQueryPath = encodeEditorQueryPath(filePath);
        switch (editor) {
          case 'cursor':
            return line ? 'cursor://file/' + encodedPath + ':' + line : 'cursor://file/' + encodedPath;
          case 'webstorm':
            return line
              ? 'jetbrains://web-storm/navigate/reference?path=' + encodedQueryPath + ':' + line
              : 'jetbrains://web-storm/navigate/reference?path=' + encodedQueryPath;
          case 'idea':
            return line
              ? 'jetbrains://idea/navigate/reference?path=' + encodedQueryPath + ':' + line
              : 'jetbrains://idea/navigate/reference?path=' + encodedQueryPath;
          default:
            return line ? 'vscode://file/' + encodedPath + ':' + line : 'vscode://file/' + encodedPath;
        }
      }

      function updateLinks() {
        var editor = editorSelect.value;
        localStorage.setItem(STORAGE_KEY, editor);
        var links = document.querySelectorAll('.file-link[data-file]');
        links.forEach(function (link) {
          var filePath = link.getAttribute('data-file');
          var line = link.getAttribute('data-line');
          if (filePath) {
            link.href = buildEditorUrl(editor, filePath, line);
          }
        });
      }

      editorSelect.addEventListener('change', updateLinks);
      updateLinks();
    })();

    // Files scanned search filter
    (function () {
      var searchEl = document.getElementById('files-search');
      var listEl = document.getElementById('files-scanned-list');
      if (!searchEl || !listEl) return;
      var items = Array.from(listEl.getElementsByTagName('li'));

      searchEl.addEventListener('input', function () {
        var query = (searchEl.value || '').toLowerCase().trim();
        items.forEach(function (item) {
          var text = (item.textContent || '').toLowerCase();
          item.style.display = !query || text.indexOf(query) !== -1 ? '' : 'none';
        });
      });
    })();
  </script>
</body>
</html>`;
  },

  renderExecutiveSummary(result: AuditResult): string {
    if (result.productionReadiness === undefined) {
      return '';
    }

    const readiness = result.productionReadiness;
    let gaugeColor = 'var(--score-low)';
    if (readiness.level >= 7) {
      gaugeColor = 'var(--score-high)';
    } else if (readiness.level >= 5) {
      gaugeColor = 'var(--score-medium)';
    }
    const gaugeWidth = ((readiness.level / 10) * 100).toString();

    const blockersHtml =
      readiness.blockers.length > 0
        ? `<ul>${readiness.blockers.map((b) => `<li>${this.escapeHtml(b)}</li>`).join('')}</ul>`
        : '';

    const severityOrder: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
      info: 4,
    };
    const allIssues = result.aspects.flatMap((aspect) =>
      aspect.issues.map((issue) => ({ aspectName: aspect.aspectName, issue })),
    );
    const topIssues = allIssues
      .toSorted(
        (a, b) => (severityOrder[a.issue.severity] ?? 4) - (severityOrder[b.issue.severity] ?? 4),
      )
      .slice(0, 5);
    const topIssuesHtml =
      topIssues.length > 0
        ? `<h4>Top Issues</h4><ul>${topIssues
            .map(
              (entry) =>
                `<li><span class="tag ${entry.issue.severity}">${entry.issue.severity}</span> ${this.escapeHtml(entry.issue.message)} <em>(${this.escapeHtml(entry.aspectName)})</em></li>`,
            )
            .join('')}</ul>`
        : '';

    return `
      <div class="score-card" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">Executive Summary</h2>
        <div style="display: flex; align-items: center; gap: 1rem; margin-bottom: 1rem;">
          <div style="flex: 1;">
            <div style="background: var(--border); border-radius: 9999px; height: 1.5rem; overflow: hidden;">
              <div style="background: ${gaugeColor}; height: 100%; width: ${gaugeWidth}%; border-radius: 9999px; transition: width 0.3s;"></div>
            </div>
          </div>
          <div style="font-size: 1.5rem; font-weight: bold; color: ${gaugeColor};">${readiness.level.toString()}/10</div>
        </div>
        <div style="font-size: 1.1rem; font-weight: 600; margin-bottom: 0.5rem;">${this.escapeHtml(readiness.label)}</div>
        <div class="meta">
          ${readiness.mustFixCount > 0 ? `<strong>${readiness.mustFixCount.toString()}</strong> critical/high issues must be fixed. ` : ''}
          ${readiness.shouldImproveCount > 0 ? `<strong>${readiness.shouldImproveCount.toString()}</strong> medium issues should be improved.` : ''}
        </div>
        ${blockersHtml}
        ${topIssuesHtml}
      </div>
    `;
  },

  renderPullRequestDiffBase(result: AuditResult): string {
    if (result.pullRequestDiffBase === undefined) {
      return '';
    }

    const { summary, warning } = describePullRequestDiffBase(result.pullRequestDiffBase);
    const warningHtml = warning === undefined ? '' : `<br>⚠️ ${this.escapeHtml(warning)}`;
    return `<div class="meta">Diff base: ${this.escapeHtml(summary)}${warningHtml}</div>`;
  },

  renderFailedAspects(result: AuditResult): string {
    const failed = result.failedAspects;
    if (failed === undefined || failed.length === 0) {
      return '';
    }

    const rowsHtml = failed
      .map(
        (aspect) =>
          `<tr><td>${this.escapeHtml(aspect.aspectName)}</td><td>${this.escapeHtml(aspect.reason)}</td></tr>`,
      )
      .join('');
    return `
      <div class="score-card failed-aspects" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">❌ Failed Aspects</h2>
        <div class="meta">These aspects threw an error or timed out, so this audit is incomplete. They are not included in the overall score.</div>
        <table><thead><tr><th>Aspect</th><th>Reason</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      </div>
    `;
  },

  renderSkippedAspects(result: AuditResult): string {
    const skipped = result.skippedAspects;
    if (skipped === undefined || skipped.length === 0) {
      return '';
    }

    const rowsHtml = skipped
      .map(
        (aspect) =>
          `<tr><td>${this.escapeHtml(aspect.aspectName)}</td><td>${this.escapeHtml(aspect.reason)}</td></tr>`,
      )
      .join('');
    return `
      <div class="score-card skipped-aspects" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">⏭️ Skipped Aspects</h2>
        <div class="meta">These aspects were selected but did not run. They are not included in the overall score.</div>
        <table><thead><tr><th>Aspect</th><th>Reason</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      </div>
    `;
  },

  renderQualityBudget(result: AuditResult, config?: AuditConfig): string {
    const qualityDebt = result.qualityDebt;
    if (qualityDebt === undefined) {
      return '';
    }

    const budget = config?.gate?.budget;
    let overallText: string;
    if (budget?.overall === undefined) {
      overallText = `${qualityDebt.overall.toString()} (no budget configured)`;
    } else {
      const overSuffix = qualityDebt.overall > budget.overall ? ' ⚠️ over budget' : '';
      overallText = `${qualityDebt.overall.toString()} / ${budget.overall.toString()}${overSuffix}`;
    }

    const categories = Object.keys(qualityDebt.byCategory).toSorted((a, b) => a.localeCompare(b));
    const rowsHtml = categories
      .map((category) => {
        const debt = qualityDebt.byCategory[category as AuditCategory] ?? 0;
        const categoryBudget = budget?.categories?.[category as AuditCategory];
        const budgetDisplay = categoryBudget === undefined ? '—' : categoryBudget.toString();
        const isOverBudget = categoryBudget !== undefined && debt > categoryBudget;
        return `<tr><td>${this.escapeHtml(category)}</td><td>${debt.toString()}${isOverBudget ? ' ⚠️' : ''}</td><td>${budgetDisplay}</td></tr>`;
      })
      .join('');

    const tableHtml =
      categories.length > 0
        ? `<table><thead><tr><th>Category</th><th>Debt</th><th>Budget</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : '';

    return `
      <div class="score-card" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">💰 Quality Budget</h2>
        <div class="meta">Overall debt: ${overallText}</div>
        ${tableHtml}
      </div>
    `;
  },

  /** The PR's type-safety change, or the trend versus the previous audit. */
  renderTypeSafety(result: AuditResult, scoreComparison?: ScoreComparison): string {
    const plainLabel = (label: string): string => this.escapeHtml(label.replaceAll('`', ''));
    const delta = result.typeSafetyDelta;
    if (delta !== undefined) {
      const text = plainLabel(describeTypeSafetyCounts(delta));
      const message = isTypeSafetyRegression(delta)
        ? `⚠️ <strong>Type-safety regression:</strong> this change adds ${text} (added minus removed lines).`
        : `This change does not add type-safety escapes: ${text}.`;
      return `
      <div class="score-card" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">🛡️ Type Safety Change</h2>
        <div class="meta">${message}</div>
      </div>`;
    }
    const trend = scoreComparison?.typeSafetyTrend;
    if (trend === undefined) return '';
    const rowsHtml = trend
      .map((entry) => {
        const warning = entry.delta > 0 ? ' ⚠️' : '';
        return `<tr><td>${plainLabel(typeSafetyLabels[entry.metric])}</td><td>${entry.previous.toString()}</td><td>${entry.current.toString()}</td><td>${formatSignedCount(entry.delta)}${warning}</td></tr>`;
      })
      .join('');
    return `
      <div class="score-card" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">🛡️ Type Safety Trend</h2>
        <table><thead><tr><th>Metric</th><th>Previous</th><th>Current</th><th>Change</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      </div>`;
  },

  renderTechDebt(result: AuditResult): string {
    const techDebt = result.techDebt;
    if (techDebt === undefined) {
      return '';
    }

    const severityRows: ReadonlyArray<'critical' | 'high' | 'medium' | 'low' | 'info'> = [
      'critical',
      'high',
      'medium',
      'low',
      'info',
    ];
    const rowsHtml = severityRows
      .filter((severity) => (techDebt.hoursBySeverity[severity] ?? 0) > 0)
      .map(
        (severity) =>
          `<tr><td>${this.escapeHtml(severity)}</td><td>${(techDebt.hoursBySeverity[severity] ?? 0).toString()}</td></tr>`,
      )
      .join('');
    const tableHtml =
      rowsHtml.length > 0
        ? `<table><thead><tr><th>Severity</th><th>Hours</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
        : '';

    const categories = Object.keys(techDebt.hoursByCategory).toSorted((a, b) => a.localeCompare(b));
    const categoryText =
      categories.length > 0
        ? `<div class="meta">By category: ${categories
            .map(
              (category) =>
                `${this.escapeHtml(category)} ${(techDebt.hoursByCategory[category as AuditCategory] ?? 0).toString()}h`,
            )
            .join(' · ')}</div>`
        : '';

    return `
      <div class="score-card" style="flex-direction: column; align-items: stretch;">
        <h2 style="margin-top: 0;">🧮 Tech Debt</h2>
        <div class="meta">Estimated remediation effort: <strong>${techDebt.totalHours.toString()} hours</strong>
          ≈ ${this.escapeHtml(formatCost(techDebt.totalCost, techDebt.currency))}
          (at ${this.escapeHtml(formatCost(techDebt.hourlyRate, techDebt.currency))}/hour, ${techDebt.issueCount.toString()} issues)</div>
        ${tableHtml}
        ${categoryText}
      </div>
    `;
  },

  renderAspectSummary(aspect: AspectResult, category?: AuditCategory): string {
    const color = this.getScoreColor(aspect.score);
    const id = this.sanitizeId(aspect.aspectName);
    const categoryBadge = category
      ? `<span class="category-badge">${this.escapeHtml(category)}</span>`
      : '';
    return `
      <a href="#${id}" style="text-decoration: none; color: inherit; display: block;">
        <div class="aspect-card">
          <div class="aspect-header">
            <div style="display:flex;align-items:center;gap:0.5rem;">
              <h3>${this.escapeHtml(aspect.aspectName)}</h3>
              ${categoryBadge}
            </div>
            <span class="aspect-score" style="color: ${color}">${aspect.score}</span>
          </div>
          <div class="meta">${aspect.issues.length} issues found</div>
        </div>
      </a>
    `;
  },

  renderAspectDetail(aspect: AspectResult, category?: AuditCategory, projectRoot?: string): string {
    const color = this.getScoreColor(aspect.score);
    const categoryBadge = category
      ? `<span class="category-badge">${this.escapeHtml(category)}</span>`
      : '';

    let issuesHtml = '';
    if (aspect.issues.length > 0) {
      issuesHtml = `
          <h4>Issues</h4>
          ${aspect.issues.map((issue) => this.renderIssue(issue, projectRoot)).join('')}
        `;
    }

    return `
      <div class="aspect-detail"
           id="${this.sanitizeId(aspect.aspectName)}"
           data-score="${aspect.score}"
           data-category="${this.escapeHtml(category ?? '')}"
           data-aspect-name="${this.escapeHtml(aspect.aspectName)}">
        <div class="aspect-detail-header"
             role="button"
             tabindex="0"
             aria-expanded="true"
             aria-controls="${this.sanitizeId(aspect.aspectName)}-body">
          <div class="aspect-title-row">
            <span class="collapse-icon" aria-hidden="true">&#9660;</span>
            <h3 class="aspect-title">${this.escapeHtml(aspect.aspectName)}</h3>
            ${categoryBadge}
          </div>
          <span class="aspect-score" style="color: ${color}">${aspect.score}/100</span>
        </div>
        <div class="aspect-body" id="${this.sanitizeId(aspect.aspectName)}-body">
          <p>${this.escapeHtml(aspect.summary)}</p>
          ${this.renderAiCoverage(aspect)}
          ${aspect.sampling === undefined ? '' : `<p class="ai-coverage"><strong>ℹ️ ${this.escapeHtml(formatSamplingNote(aspect.sampling))}</strong></p>`}
          ${aspect.details ? `<p><strong>Details:</strong><br>${this.escapeHtml(aspect.details).replaceAll('\n', '<br>')}</p>` : ''}
          ${issuesHtml}
        </div>
      </div>
    `;
  },

  /** A notice when part of the aspect's AI analysis is missing or items were dropped. */
  renderAiCoverage(aspect: AspectResult): string {
    const gaps = describeCoverageGaps(aspect.aiCoverage);
    if (gaps === undefined) return '';
    const label = isCoverageIncomplete(aspect.aiCoverage)
      ? 'Partial AI analysis'
      : 'AI response check';
    return `<p class="ai-coverage"><strong>⚠️ ${label}:</strong> ${this.escapeHtml(gaps)}</p>`;
  },

  renderIssue(issue: AuditIssue, projectRoot?: string): string {
    let fileInfo = '';
    if (issue.filePath) {
      const location = issue.line ? `${issue.filePath}:${issue.line}` : issue.filePath;
      if (projectRoot) {
        const isAbsoluteIssuePath =
          path.isAbsolute(issue.filePath) || path.win32.isAbsolute(issue.filePath);
        const normalizedFilePath = isAbsoluteIssuePath
          ? path.normalize(issue.filePath)
          : path.normalize(path.join(projectRoot, issue.filePath));
        const dataFile = this.escapeHtml(normalizedFilePath);
        const dataLine = issue.line ? ` data-line="${issue.line.toString()}"` : '';
        fileInfo = `<div style="margin-top: 0.5rem;">File: <a href="#" class="file-link" data-file="${dataFile}"${dataLine}><code>${this.escapeHtml(location)}</code></a></div>`;
      } else {
        fileInfo = `<div style="margin-top: 0.5rem;">File: <code>${this.escapeHtml(location)}</code></div>`;
      }
    }

    let codeHtml = '';
    if (issue.codeContext && issue.codeContext.lines.length > 0) {
      const rows = issue.codeContext.lines
        .map((line) => {
          const rowClass = line.isIssueLine ? ' class="issue-line"' : '';
          return `<tr${rowClass}><td class="line-number">${line.lineNumber.toString()}</td><td class="line-content">${this.escapeHtml(line.content)}</td></tr>`;
        })
        .join('');
      codeHtml = `<div class="code-context"><table>${rows}</table></div>`;
    } else if (issue.snippet) {
      codeHtml = `<pre>${this.escapeHtml(issue.snippet)}</pre>`;
    }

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
        ${codeHtml}
        ${detailsHtml}
        ${recommendationHtml}
      </div>
    `;
  },

  renderFilesScanned(result: AuditResult): string {
    const files = result.filesScanned;
    if (files === undefined || files.length === 0) {
      return '';
    }

    const fileItems = files.map((file) => `<li>${this.escapeHtml(file)}</li>`).join('\n          ');

    return `
    <div class="files-scanned-section">
      <details>
        <summary>Files Scanned (${files.length.toString()})</summary>
        <input type="search" class="files-scanned-search" id="files-search" placeholder="Filter files..." aria-label="Filter scanned files" />
        <ul class="files-scanned-list" id="files-scanned-list">
          ${fileItems}
        </ul>
      </details>
    </div>`;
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
