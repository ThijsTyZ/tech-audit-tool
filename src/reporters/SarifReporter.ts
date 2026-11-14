import path from 'node:path';

import {
  type AuditResult,
  type FailedAspect,
  type AuditIssue,
  type AspectResult,
  type Severity,
} from '../types';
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

interface SarifNotification {
  readonly level: 'error';
  readonly message: { readonly text: string };
  /** The aspect the notification is about. */
  readonly descriptor: { readonly id: string };
}

interface SarifInvocation {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- property name set by the SARIF 2.1.0 schema
  readonly executionSuccessful: boolean;
  readonly toolExecutionNotifications: ReadonlyArray<SarifNotification>;
}

interface SarifRun {
  readonly tool: {
    readonly driver: SarifToolDriver;
  };
  /** Present when aspects failed to run: SARIF's place for problems of the tool itself. */
  readonly invocations?: ReadonlyArray<SarifInvocation>;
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

/**
 * Aspects that threw or timed out are not findings in the code, so they become tool execution
 * notifications instead of results. The audit itself ran to completion, hence
 * `executionSuccessful: true`; the notifications say which analyses are missing.
 */
function mapFailedAspectsToInvocations(
  failedAspects: ReadonlyArray<FailedAspect> | undefined,
): ReadonlyArray<SarifInvocation> | undefined {
  if (failedAspects === undefined || failedAspects.length === 0) return undefined;
  return [
    {
      executionSuccessful: true,
      toolExecutionNotifications: failedAspects.map((aspect) => ({
        level: 'error',
        message: { text: `Aspect "${aspect.aspectName}" did not run: ${aspect.reason}` },
        descriptor: { id: aspect.aspectId },
      })),
    },
  ];
}

export const sarifReporter = {
  generateSarif(result: AuditResult): string {
    const rules = result.aspects.map((aspect) => mapAspectToRule(aspect));

    const results = result.aspects.flatMap((aspect) =>
      aspect.issues.map((issue) => mapIssueToSarifResult(issue, aspect.aspectId)),
    );

    const invocations = mapFailedAspectsToInvocations(result.failedAspects);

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
          ...(invocations === undefined ? {} : { invocations }),
          results,
        },
      ],
    };

    return JSON.stringify(sarifLog, null, 2);
  },
};
