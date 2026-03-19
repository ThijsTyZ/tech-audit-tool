import {
  type AspectId,
  type AspectResult,
  type AuditIssue,
  type AuditResult,
  type Severity,
} from '../types';

const severityLevels = new Set<string>(['info', 'low', 'medium', 'high', 'critical']);

function isSeverity(value: string): value is Severity {
  return severityLevels.has(value);
}

function parseIssues(
  lines: ReadonlyArray<string>,
  startIndex: number,
): {
  readonly issues: ReadonlyArray<AuditIssue>;
  readonly endIndex: number;
} {
  const issues: Array<AuditIssue> = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) {
      index += 1;
      continue;
    }

    // Stop if we hit a new section header or horizontal rule
    if (line.startsWith('### ') || line.startsWith('## ') || line === '---') {
      break;
    }

    // Match issue line: `- {icon} **[SEVERITY]** message`
    const issueMatch = /^- .{1,4} \*\*\[(\w+)]\*\* (.+)$/.exec(line);
    if (issueMatch) {
      const severityRaw = (issueMatch[1] ?? '').toLowerCase();
      const severity: Severity = isSeverity(severityRaw) ? severityRaw : 'medium';
      const message = issueMatch[2] ?? '';

      let filePath: string | undefined;
      let issueLine: number | undefined;
      let snippet: string | undefined;
      let details: string | undefined;
      let recommendation: string | undefined;

      // Parse sub-items
      let subIndex = index + 1;
      while (subIndex < lines.length) {
        const subLine = lines[subIndex];
        if (subLine === undefined || (!subLine.startsWith('  ') && subLine.trim().length > 0)) {
          break;
        }

        const trimmed = subLine.trim();

        const fileMatch = /^- File: `(.+?)`(?::(\d+))?$/.exec(trimmed);
        if (fileMatch) {
          filePath = fileMatch[1];
          issueLine = fileMatch[2] ? Number.parseInt(fileMatch[2], 10) : undefined;
          subIndex += 1;
          continue;
        }

        const snippetMatch = /^- Snippet: `(.+)`$/.exec(trimmed);
        if (snippetMatch) {
          snippet = snippetMatch[1];
          subIndex += 1;
          continue;
        }

        if (trimmed.startsWith('- Details:')) {
          const detailLines: Array<string> = [];
          const inlineDetail = trimmed.slice('- Details:'.length).trim();
          if (inlineDetail.length > 0) {
            detailLines.push(inlineDetail);
          }
          subIndex += 1;
          // Collect indented detail lines (4+ spaces indentation)
          while (subIndex < lines.length) {
            const detailLine = lines[subIndex];
            if (!detailLine?.startsWith('    ')) {
              break;
            }
            detailLines.push(detailLine.slice(4));
            subIndex += 1;
          }
          details = detailLines.join('\n');
          continue;
        }

        const recommendationMatch = /^- Recommendation: (.+)$/.exec(trimmed);
        if (recommendationMatch) {
          recommendation = recommendationMatch[1];
          subIndex += 1;
          continue;
        }

        // Unknown sub-item or empty line, skip
        subIndex += 1;
      }

      issues.push({
        severity,
        message,
        ...(filePath === undefined ? {} : { filePath }),
        ...(issueLine === undefined ? {} : { line: issueLine }),
        ...(snippet === undefined ? {} : { snippet }),
        ...(details === undefined ? {} : { details }),
        ...(recommendation === undefined ? {} : { recommendation }),
      });

      index = subIndex;
      continue;
    }

    index += 1;
  }

  return { issues, endIndex: index };
}

function parseAspectSection(
  lines: ReadonlyArray<string>,
  startIndex: number,
): {
  readonly aspect: AspectResult;
  readonly endIndex: number;
} {
  const headerLine = lines[startIndex] ?? '';
  // Match: `### AspectName (X/100)`
  const headerMatch = /^### (.+?) \((\d+)\/100\)$/.exec(headerLine);

  const aspectName = headerMatch?.[1] ?? 'Unknown';
  const score = headerMatch?.[2] ? Number.parseInt(headerMatch[2], 10) : 0;

  let summary = '';
  let details = '';
  let issues: ReadonlyArray<AuditIssue> = [];
  let index = startIndex + 1;

  // First non-empty line after header is the summary
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || line.trim().length === 0) {
      index += 1;
      continue;
    }
    if (
      line.startsWith('### ') ||
      line.startsWith('## ') ||
      line === '---' ||
      line.startsWith('**Details:**') ||
      line.startsWith('#### Issues')
    ) {
      break;
    }
    summary = line;
    index += 1;
    break;
  }

  // Parse details and issues
  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) {
      index += 1;
      continue;
    }

    // Stop at the next aspect section or major section
    if (line.startsWith('### ') || line.startsWith('## ')) {
      break;
    }

    // Skip horizontal rules
    if (line === '---') {
      index += 1;
      // Check if next line is a new section
      const nextLine = lines[index];
      if (nextLine?.startsWith('### ') || nextLine?.startsWith('## ')) {
        break;
      }
      continue;
    }

    if (line.startsWith('**Details:**')) {
      index += 1;
      const detailLines: Array<string> = [];
      while (index < lines.length) {
        const detailLine = lines[index];
        if (detailLine === undefined) {
          index += 1;
          continue;
        }
        if (
          detailLine.startsWith('#### ') ||
          detailLine.startsWith('### ') ||
          detailLine.startsWith('## ') ||
          detailLine === '---'
        ) {
          break;
        }
        detailLines.push(detailLine);
        index += 1;
      }
      details = detailLines.join('\n').trim();
      continue;
    }

    if (line.startsWith('#### Issues')) {
      index += 1;
      const result = parseIssues(lines, index);
      issues = result.issues;
      index = result.endIndex;
      continue;
    }

    index += 1;
  }

  const aspectId = aspectName
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '') as AspectId;

  return {
    aspect: {
      aspectId,
      aspectName,
      score,
      summary,
      details,
      issues,
    },
    endIndex: index,
  };
}

export function parseAuditReport(markdown: string): AuditResult {
  const lines = markdown.split(/\r?\n/);

  // Parse header: `# Tech Audit Report: {projectName}`
  let projectName = 'Unknown';
  let timestamp = new Date().toISOString();
  let overallScore = 0;
  let isPrMode = false;

  const headerMatch = /^# Tech Audit Report: (.+?)(?:\s+\*\*\[PR Review Mode]\*\*)?$/.exec(
    lines[0] ?? '',
  );
  if (headerMatch) {
    projectName = headerMatch[1] ?? 'Unknown';
    isPrMode = (lines[0] ?? '').includes('[PR Review Mode]');
  }

  // Parse date and overall score from header lines
  for (const line of lines.slice(1, 10)) {
    const dateMatch = /^\*\*Date:\*\* (.+)$/.exec(line);
    if (dateMatch) {
      timestamp = dateMatch[1] ?? timestamp;
    }

    const scoreMatch = /^\*\*Overall Score:\*\* (\d+)\/100$/.exec(line);
    if (scoreMatch) {
      overallScore = Number.parseInt(scoreMatch[1] ?? '0', 10);
    }
  }

  // Parse aspect sections
  const aspects: Array<AspectResult> = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (line?.startsWith('### ')) {
      const result = parseAspectSection(lines, index);
      aspects.push(result.aspect);
      index = result.endIndex;
    } else {
      index += 1;
    }
  }

  return {
    projectName,
    timestamp,
    aspects,
    overallScore,
    ...(isPrMode ? { isPrMode } : {}),
  };
}
