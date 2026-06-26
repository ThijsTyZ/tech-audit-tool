import { createHash } from 'node:crypto';

import { type AspectId, type AuditIssue } from '../types';

const fingerprintLength = 16;

/**
 * Collapses runs of whitespace into a single space and trims, so that the
 * fingerprint is stable across reformatting and indentation changes.
 */
function normalizeText(value: string): string {
  return value.replaceAll(/\s+/gu, ' ').trim();
}

/**
 * Computes a stable fingerprint for an audit issue, used to recognize the
 * "same" issue across runs for baseline suppression.
 *
 * Deliberately excludes the raw line number: line numbers shift as unrelated
 * code is added or removed, so including them would make the fingerprint
 * brittle. Instead it folds in the normalized nearby code (snippet) when
 * available, which both survives line-shifts and distinguishes otherwise
 * identical issues that occur on different code.
 */
export function computeIssueFingerprint(aspectId: AspectId, issue: AuditIssue): string {
  const parts: ReadonlyArray<string> = [
    aspectId,
    issue.filePath ?? '',
    normalizeText(issue.message),
    issue.snippet === undefined ? '' : normalizeText(issue.snippet),
  ];

  // eslint-disable-next-line sonarjs/hashing -- non-cryptographic use: stable dedupe fingerprint
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, fingerprintLength);
}
