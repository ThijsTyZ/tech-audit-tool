import path from 'node:path';

import { type AuditResult, type AuditIssue, type AspectResult, type Severity } from '../types';
import { toolVersion } from '../version';

interface SarifArtifactLocation {
  readonly uri: string;
}

interface SarifPhysicalLocation {
  readonly artifactLocation: SarifArtifactLocation;
  readonly region?: {
    readonly startLine: number;
  };
}

interface SarifLocation {
  readonly physicalLocation?: SarifPhysicalLocation;
}

interface SarifResult {
  readonly ruleId: string;
  readonly level: 'error' | 'warning' | 'note';
  readonly message: {
    readonly text: string;
  };
  readonly locations: ReadonlyArray<SarifLocation>;
}

interface SarifReportingDescriptor {
  readonly id: string;
  readonly name: string;
  readonly shortDescription: {
    readonly text: string;
  };
}

interface SarifToolDriver {
  readonly name: string;
  readonly version: string;
  readonly informationUri: string;
  readonly rules: ReadonlyArray<SarifReportingDescriptor>;
}

interface SarifRun {
  readonly tool: {
    readonly driver: SarifToolDriver;
  };
  readonly results: ReadonlyArray<SarifResult>;
}

interface SarifLog {
  readonly $schema: string;
  readonly version: '2.1.0';
  readonly runs: ReadonlyArray<SarifRun>;
}

function mapSeverityToLevel(severity: Severity): 'error' | 'warning' | 'note' {
  if (severity === 'critical' || severity === 'high') {
    return 'error';
  }
  if (severity === 'medium') {
    return 'warning';
  }
  return 'note';
}

function mapIssueToSarifResult(issue: AuditIssue, aspectId: string): SarifResult {
  const locations: Array<SarifLocation> = [];

  if (issue.filePath) {
    const rawPath = path.isAbsolute(issue.filePath)
      ? path.relative(process.cwd(), issue.filePath).replaceAll('\\', '/')
      : issue.filePath;
    const physicalLocation: SarifPhysicalLocation = {
      artifactLocation: { uri: rawPath },
      ...(issue.line !== undefined && { region: { startLine: issue.line } }),
    };
    locations.push({ physicalLocation });
  } else {
    locations.push({});
  }

  return {
    ruleId: aspectId,
    level: mapSeverityToLevel(issue.severity),
    message: { text: issue.message },
    locations,
  };
}

function mapAspectToRule(aspect: AspectResult): SarifReportingDescriptor {
  return {
    id: aspect.aspectId,
    name: aspect.aspectName,
    shortDescription: { text: aspect.summary },
  };
}

export const sarifReporter = {
  generateSarif(result: AuditResult): string {
    const rules = result.aspects.map((aspect) => mapAspectToRule(aspect));

    const results = result.aspects.flatMap((aspect) =>
      aspect.issues.map((issue) => mapIssueToSarifResult(issue, aspect.aspectId)),
    );

    const sarifLog: SarifLog = {
      $schema:
        'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'tech-audit-tool',
              version: toolVersion,
              informationUri: 'https://github.com/ThijsTyZ/tech-audit-tool',
              rules,
            },
          },
          results,
        },
      ],
    };

    return JSON.stringify(sarifLog, null, 2);
  },
};
