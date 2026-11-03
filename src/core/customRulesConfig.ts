import {
  type CustomRule,
  type CustomRuleBase,
  type CustomRuleFileScope,
  type Severity,
} from '../types';
import { allSeverityLevels } from '../utils/levelFilter';

const ruleTypes: ReadonlySet<string> = new Set<CustomRule['type']>([
  'forbiddenImport',
  'forbiddenPattern',
  'requiredFile',
  'maxFileLines',
]);

const allowedRegExpFlags = /^[imsuv]*$/;

type RawRule = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is RawRule {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

interface GlobList {
  readonly isValid: boolean;
  readonly globs?: ReadonlyArray<string>;
}

/** Accepts one glob or a non-empty array of globs; an absent value is valid and yields none. */
function readGlobList(value: unknown): GlobList {
  if (value === undefined) return { isValid: true };
  if (isNonEmptyString(value)) return { isValid: true, globs: [value] };
  if (Array.isArray(value) && value.length > 0 && value.every((entry) => isNonEmptyString(entry))) {
    return { isValid: true, globs: value as ReadonlyArray<string> };
  }
  return { isValid: false };
}

/** Collects why a rule is invalid; an empty list means the rule is usable. */
class RuleProblems {
  public readonly messages: Array<string> = [];

  public add(message: string): void {
    this.messages.push(message);
  }
}

function readFileScope(rule: RawRule, problems: RuleProblems): CustomRuleFileScope {
  const files = readGlobList(rule['files']);
  const exclude = readGlobList(rule['exclude']);
  if (!files.isValid) problems.add('"files" must be a glob or a non-empty array of globs');
  if (!exclude.isValid) problems.add('"exclude" must be a glob or a non-empty array of globs');
  return {
    ...(files.globs === undefined ? {} : { files: files.globs }),
    ...(exclude.globs === undefined ? {} : { exclude: exclude.globs }),
  };
}

function readSeverity(value: unknown, problems: RuleProblems): Severity | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && allSeverityLevels.includes(value as Severity)) {
    return value as Severity;
  }
  problems.add(`"severity" must be one of ${allSeverityLevels.join(', ')}`);
  return undefined;
}

/** Adds the fields specific to the rule's `type` to its shared `base` fields. */
function buildTypedRule(
  base: CustomRuleBase,
  type: unknown,
  rule: RawRule,
  problems: RuleProblems,
): CustomRule | undefined {
  switch (type) {
    case 'forbiddenImport': {
      const scope = readFileScope(rule, problems);
      const imports = readGlobList(rule['imports']).globs;
      if (imports === undefined) {
        problems.add('"imports" must be a module pattern or a non-empty array of them');
        return undefined;
      }
      return { ...base, ...scope, type, imports };
    }
    case 'forbiddenPattern': {
      const scope = readFileScope(rule, problems);
      const pattern = rule['pattern'];
      const flags = rule['flags'];
      if (flags !== undefined && (typeof flags !== 'string' || !allowedRegExpFlags.test(flags))) {
        problems.add('"flags" may only contain the regular-expression flags i, m, s, u and v');
        return undefined;
      }
      if (!isNonEmptyString(pattern)) {
        problems.add('"pattern" must be a non-empty regular expression');
        return undefined;
      }
      let compiled: RegExp | undefined;
      try {
        compiled = new RegExp(pattern, flags);
      } catch (error) {
        problems.add(`"pattern" is not a valid regular expression (${String(error)})`);
      }
      if (compiled === undefined) return undefined;
      return { ...base, ...scope, type, pattern, ...(flags === undefined ? {} : { flags }) };
    }
    case 'requiredFile': {
      const requiredPath = rule['path'];
      if (!isNonEmptyString(requiredPath)) {
        problems.add('"path" must be a non-empty path or glob');
        return undefined;
      }
      return { ...base, type, path: requiredPath };
    }
    case 'maxFileLines': {
      const scope = readFileScope(rule, problems);
      const maxLines = rule['maxLines'];
      if (typeof maxLines !== 'number' || !Number.isInteger(maxLines) || maxLines < 1) {
        problems.add('"maxLines" must be a positive integer');
        return undefined;
      }
      return { ...base, ...scope, type, maxLines };
    }
    default: {
      return undefined;
    }
  }
}

function buildRule(rule: RawRule, problems: RuleProblems): CustomRule | undefined {
  const id = rule['id'];
  const message = rule['message'];
  const type = rule['type'];
  if (!isNonEmptyString(id)) problems.add('"id" must be a non-empty string');
  if (!isNonEmptyString(message)) problems.add('"message" must be a non-empty string');
  if (typeof type !== 'string' || !ruleTypes.has(type)) {
    problems.add(`"type" must be one of ${[...ruleTypes].join(', ')}`);
  }
  const severity = readSeverity(rule['severity'], problems);
  const recommendation = rule['recommendation'];
  if (recommendation !== undefined && !isNonEmptyString(recommendation)) {
    problems.add('"recommendation" must be a non-empty string');
  }
  if (!isNonEmptyString(id) || !isNonEmptyString(message)) return undefined;

  const base: CustomRuleBase = {
    id,
    message,
    ...(severity === undefined ? {} : { severity }),
    ...(isNonEmptyString(recommendation) ? { recommendation } : {}),
  };
  return buildTypedRule(base, type, rule, problems);
}

/**
 * Validates the `customRules` section of `.techauditrc.json`. Invalid rules — and rules whose
 * id repeats an earlier one — are dropped with a warning instead of failing the whole config.
 */
export function validateCustomRules(
  value: unknown,
  configPath: string,
): ReadonlyArray<CustomRule> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    console.warn(
      `Warning: Invalid value for "customRules" in ${configPath}. Expected an array. Ignoring.`,
    );
    return undefined;
  }

  const rules: Array<CustomRule> = [];
  const seenIds = new Set<string>();
  for (const [index, entry] of (value as ReadonlyArray<unknown>).entries()) {
    const label = `"customRules[${index.toString()}]"`;
    if (!isRecord(entry)) {
      console.warn(`Warning: Invalid ${label} in ${configPath}. Expected an object. Ignoring.`);
      continue;
    }

    const problems = new RuleProblems();
    const rule = buildRule(entry, problems);
    if (rule === undefined || problems.messages.length > 0) {
      console.warn(
        `Warning: Invalid ${label} in ${configPath}: ${problems.messages.join('; ')}. Ignoring the rule.`,
      );
      continue;
    }
    if (seenIds.has(rule.id)) {
      console.warn(
        `Warning: Duplicate custom rule id "${rule.id}" in ${configPath}. Ignoring the later rule.`,
      );
      continue;
    }
    seenIds.add(rule.id);
    rules.push(rule);
  }

  return rules.length === 0 ? undefined : rules;
}
