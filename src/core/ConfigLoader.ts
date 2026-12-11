import path from 'node:path';

import { defaultMaxLibyears, defaultTargetLibyears } from '../config/dependencyFreshness';
import { mergeConfigWithProfile } from '../config/profiles';
import {
  type AiConfig,
  type AiConsensusConfig,
  type AiCostConfig,
  type AiModelPrice,
  type AuditCategory,
  type AspectFailureMode,
  type AuditConfig,
  type AuditProfile,
  type BundleBudgetConfig,
  type BundleBudgetEntry,
  type Confidence,
  type DependencyFreshnessConfig,
  type DiffAwareMode,
  type PrSizeConfig,
  type PrSizeFileTypeWeights,
  type RemediationConfig,
  type SbomConfig,
  type Severity,
  type TechDebtConfig,
} from '../types';
import { validateCustomRules } from './customRulesConfig';
import { resolveLayeredConfig } from './policyResolver';
import {
  isFileNotFoundError,
  type ProjectFileReader,
  readFromWorkingTree,
} from './projectFileReader';

const defaultConfigFile = '.techauditrc.json';
const configFiles = [defaultConfigFile];

export const validCategories: ReadonlySet<AuditCategory> = new Set<AuditCategory>([
  'architecture',
  'devops',
  'eslint',
  'privacy',
  'process',
  'quality',
  'security',
  'typescript',
  'vibecheck',
]);

interface CategoryNumberMapResult {
  readonly result: Partial<Readonly<Record<AuditCategory, number>>> | undefined;
  readonly hasInvalid: boolean;
}

/**
 * Validates an object mapping `AuditCategory` keys to numbers (used for
 * category weights, per-category thresholds, and per-category budgets):
 * rejects unknown categories and values that fail `isValueValid`, warning and
 * dropping each invalid entry rather than failing the whole map.
 */
function validateCategoryNumberMap(
  map: Readonly<Record<string, number>>,
  fieldName: string,
  configPath: string,
  isValueValid: (value: number) => boolean,
  invalidValueLabel: string,
  invalidValueMessage: string,
): CategoryNumberMapResult {
  const validatedEntries: Array<[string, number]> = [];
  let hasInvalid = false;

  for (const [key, value] of Object.entries(map)) {
    if (!validCategories.has(key as AuditCategory)) {
      console.warn(
        `Warning: Unknown category "${key}" in "${fieldName}" in ${configPath}. ` +
          `Valid categories are: ${[...validCategories].join(', ')}.`,
      );
      hasInvalid = true;
      continue;
    }
    if (typeof value !== 'number' || !isValueValid(value)) {
      console.warn(
        `Warning: Invalid ${invalidValueLabel} "${key}" in ${configPath}: ${String(value)}. ${invalidValueMessage}`,
      );
      hasInvalid = true;
      continue;
    }
    validatedEntries.push([key, value]);
  }

  const result =
    validatedEntries.length > 0
      ? (Object.fromEntries(validatedEntries) as Partial<Readonly<Record<AuditCategory, number>>>)
      : undefined;

  return { result, hasInvalid };
}

function validateCategoryWeights(config: AuditConfig, configPath: string): AuditConfig['weights'] {
  if (config.weights === undefined) {
    return undefined;
  }

  const { result, hasInvalid } = validateCategoryNumberMap(
    config.weights,
    'weights',
    configPath,
    (value) => value > 0 && Number.isFinite(value),
    'weight for category',
    'Weight must be a positive finite number. Using default.',
  );

  return hasInvalid ? result : config.weights;
}

function validateAspectWeights(
  config: AuditConfig,
  configPath: string,
): AuditConfig['aspectWeights'] {
  if (config.aspectWeights === undefined) {
    return undefined;
  }

  const validatedEntries: Array<[string, number]> = [];
  let hasInvalid = false;

  for (const [key, value] of Object.entries(config.aspectWeights)) {
    if (typeof value !== 'number' || value <= 0 || !Number.isFinite(value)) {
      console.warn(
        `Warning: Invalid weight for aspect "${key}" in ${configPath}: ${String(value)}. ` +
          `Weight must be a positive finite number. Using default.`,
      );
      hasInvalid = true;
      continue;
    }
    validatedEntries.push([key, value]);
  }

  if (!hasInvalid) {
    return config.aspectWeights;
  }

  return Object.fromEntries(validatedEntries);
}

function validatePositiveInteger(
  value: unknown,
  fieldName: string,
  configPath: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    console.warn(
      `Warning: Invalid value for "${fieldName}" in ${configPath}: ${JSON.stringify(value)}. ` +
        `Value must be a positive integer. Using default.`,
    );
    return undefined;
  }
  return value;
}

function validateAspectTimeouts(
  config: AuditConfig,
  configPath: string,
): AuditConfig['aspectTimeouts'] {
  if (config.aspectTimeouts === undefined) {
    return undefined;
  }

  const rawAspectTimeouts: unknown = config.aspectTimeouts;

  if (
    typeof rawAspectTimeouts !== 'object' ||
    rawAspectTimeouts === null ||
    Array.isArray(rawAspectTimeouts)
  ) {
    console.warn(
      `Warning: Invalid value for "aspectTimeouts" in ${configPath}: ${JSON.stringify(
        rawAspectTimeouts,
      )}. Expected an object mapping aspect names to positive integer timeouts. ` +
        `Ignoring aspect timeout overrides.`,
    );
    return undefined;
  }

  const validatedEntries: Array<[string, number]> = [];
  let hasInvalid = false;

  for (const [key, value] of Object.entries(rawAspectTimeouts as Record<string, unknown>)) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      console.warn(
        `Warning: Invalid timeout for aspect "${key}" in ${configPath}: ${String(value)}. ` +
          `Value must be a positive integer. Ignoring override.`,
      );
      hasInvalid = true;
      continue;
    }
    validatedEntries.push([key, value]);
  }

  if (!hasInvalid) {
    return config.aspectTimeouts;
  }

  if (validatedEntries.length === 0) {
    return undefined;
  }

  return Object.fromEntries(validatedEntries);
}

function validateAspectsConfig(config: AuditConfig, configPath: string): AuditConfig['aspects'] {
  const rawAspects = config.aspects as unknown;
  if (rawAspects === undefined || rawAspects === null) {
    if (rawAspects === null) {
      console.warn(`Warning: Invalid value for "aspects" in ${configPath}. Expected an object.`);
    }
    return undefined;
  }

  if (typeof rawAspects !== 'object' || Array.isArray(rawAspects)) {
    console.warn(`Warning: Invalid value for "aspects" in ${configPath}. Expected an object.`);
    return undefined;
  }

  const aspects = rawAspects as NonNullable<AuditConfig['aspects']>;

  const validateStringArray = (
    value: unknown,
    fieldName: string,
  ): { readonly isValid: boolean; readonly result: ReadonlyArray<string> | undefined } => {
    if (value === undefined) {
      return { isValid: true, result: undefined };
    }
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      console.warn(
        `Warning: Invalid value for "aspects.${fieldName}" in ${configPath}. ` +
          `Expected an array of strings.`,
      );
      return { isValid: false, result: undefined };
    }
    return { isValid: true, result: value };
  };

  const enabledValidation = validateStringArray(aspects.enabled, 'enabled');
  const disabledValidation = validateStringArray(aspects.disabled, 'disabled');

  if (enabledValidation.isValid && disabledValidation.isValid) {
    return config.aspects;
  }

  const enabled = enabledValidation.result;
  const disabled = disabledValidation.result;

  if (enabled === undefined && disabled === undefined) {
    return undefined;
  }

  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(disabled === undefined ? {} : { disabled }),
  };
}

function validateIgnorePatterns(config: AuditConfig, configPath: string): AuditConfig['ignore'] {
  if (config.ignore === undefined) {
    return undefined;
  }

  if (!Array.isArray(config.ignore) || !config.ignore.every((item) => typeof item === 'string')) {
    console.warn(
      `Warning: Invalid value for "ignore" in ${configPath}. Expected an array of strings.`,
    );
    return undefined;
  }

  return config.ignore;
}

function validateThresholds(config: AuditConfig, configPath: string): AuditConfig['thresholds'] {
  const rawThresholds = config.thresholds as unknown;
  if (rawThresholds === undefined || rawThresholds === null) {
    if (rawThresholds === null) {
      console.warn(`Warning: Invalid value for "thresholds" in ${configPath}. Expected an object.`);
    }
    return undefined;
  }

  if (typeof rawThresholds !== 'object' || Array.isArray(rawThresholds)) {
    console.warn(`Warning: Invalid value for "thresholds" in ${configPath}. Expected an object.`);
    return undefined;
  }

  const thresholds = rawThresholds as NonNullable<AuditConfig['thresholds']>;

  let isInvalid = false;
  let overall: number | undefined;
  let critical: Partial<Readonly<Record<AuditCategory, number>>> | undefined;

  if (thresholds.overall !== undefined) {
    if (
      typeof thresholds.overall !== 'number' ||
      thresholds.overall < 0 ||
      thresholds.overall > 100
    ) {
      console.warn(
        `Warning: Invalid value for "thresholds.overall" in ${configPath}: ` +
          `${JSON.stringify(thresholds.overall)}. Must be a number between 0 and 100.`,
      );
      isInvalid = true;
    } else {
      overall = thresholds.overall;
    }
  }

  if (thresholds.critical !== undefined) {
    const rawCritical = thresholds.critical as unknown;
    if (rawCritical === null || typeof rawCritical !== 'object' || Array.isArray(rawCritical)) {
      console.warn(
        `Warning: Invalid value for "thresholds.critical" in ${configPath}. Expected an object.`,
      );
      isInvalid = true;
    } else {
      const { result, hasInvalid } = validateCategoryNumberMap(
        rawCritical as Readonly<Record<string, number>>,
        'thresholds.critical',
        configPath,
        (value) => value >= 0 && value <= 100,
        'threshold for category',
        'Must be a number between 0 and 100.',
      );
      critical = result;
      if (hasInvalid) {
        isInvalid = true;
      }
    }
  }

  if (!isInvalid) {
    return thresholds;
  }

  if (overall === undefined && critical === undefined) {
    return undefined;
  }

  return {
    ...(overall === undefined ? {} : { overall }),
    ...(critical === undefined ? {} : { critical }),
  };
}

function validatePositiveNumber(
  value: unknown,
  fieldName: string,
  configPath: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || value <= 0 || !Number.isFinite(value)) {
    console.warn(
      `Warning: Invalid value for "${fieldName}" in ${configPath}: ${JSON.stringify(value)}. ` +
        `Value must be a positive finite number. Using default.`,
    );
    return undefined;
  }
  return value;
}

function validateNonNegativeNumber(
  value: unknown,
  fieldName: string,
  configPath: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || value < 0 || !Number.isFinite(value)) {
    console.warn(
      `Warning: Invalid value for "${fieldName}" in ${configPath}: ${JSON.stringify(value)}. ` +
        `Value must be a non-negative finite number. Using default.`,
    );
    return undefined;
  }
  return value;
}

const prSizeFileTypeKeys: ReadonlyArray<keyof PrSizeFileTypeWeights> = [
  'test',
  'storybook',
  'generated',
  'docs',
  'config',
  'source',
  'other',
];

function validatePrSizeFileTypeWeights(
  weights: unknown,
  configPath: string,
): PrSizeFileTypeWeights | undefined {
  if (weights === undefined) {
    return undefined;
  }
  if (typeof weights !== 'object' || weights === null || Array.isArray(weights)) {
    console.warn(
      `Warning: Invalid value for "prSize.fileTypeWeights" in ${configPath}. Expected an object.`,
    );
    return undefined;
  }

  const rawWeights = weights as Record<string, unknown>;
  const validatedEntries: Array<[string, number]> = [];

  for (const key of prSizeFileTypeKeys) {
    const value = rawWeights[key];
    if (value === undefined) {
      continue;
    }
    // Weights may be 0 (e.g. ignore generated files entirely), so allow non-negative.
    if (typeof value !== 'number' || value < 0 || !Number.isFinite(value)) {
      console.warn(
        `Warning: Invalid weight for "prSize.fileTypeWeights.${key}" in ${configPath}: ` +
          `${JSON.stringify(value)}. Weight must be a non-negative finite number. Using default.`,
      );
      continue;
    }
    validatedEntries.push([key, value]);
  }

  if (validatedEntries.length === 0) {
    return undefined;
  }

  return Object.fromEntries(validatedEntries);
}

function validatePrSizeConfig(config: AuditConfig, configPath: string): PrSizeConfig | undefined {
  const rawPrSize = config.prSize as unknown;
  if (rawPrSize === undefined) {
    return undefined;
  }
  if (typeof rawPrSize !== 'object' || rawPrSize === null || Array.isArray(rawPrSize)) {
    console.warn(`Warning: Invalid value for "prSize" in ${configPath}. Expected an object.`);
    return undefined;
  }

  const prSize = rawPrSize as PrSizeConfig;
  const scale = validatePositiveNumber(prSize.scale, 'prSize.scale', configPath);
  const deletionWeight = validatePositiveNumber(
    prSize.deletionWeight,
    'prSize.deletionWeight',
    configPath,
  );
  const fileSpreadFactor = validatePositiveNumber(
    prSize.fileSpreadFactor,
    'prSize.fileSpreadFactor',
    configPath,
  );
  const fileTypeWeights = validatePrSizeFileTypeWeights(prSize.fileTypeWeights, configPath);

  const sanitized: PrSizeConfig = {
    ...(scale === undefined ? {} : { scale }),
    ...(deletionWeight === undefined ? {} : { deletionWeight }),
    ...(fileSpreadFactor === undefined ? {} : { fileSpreadFactor }),
    ...(fileTypeWeights === undefined ? {} : { fileTypeWeights }),
  };

  if (Object.keys(sanitized).length === 0) {
    return undefined;
  }

  return sanitized;
}

function validateBaselineConfig(config: AuditConfig, configPath: string): AuditConfig['baseline'] {
  if (config.baseline === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const baseline: unknown = config.baseline;
  if (typeof baseline !== 'object' || baseline === null) {
    console.warn(
      `Warning: Invalid value for "baseline" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const { path: baselinePath } = config.baseline;
  if (baselinePath !== undefined && typeof baselinePath !== 'string') {
    console.warn(
      `Warning: Invalid value for "baseline.path" in ${configPath}. Expected a string. Ignoring.`,
    );
    return undefined;
  }

  if (typeof baselinePath === 'string' && baselinePath.trim() === '') {
    console.warn(
      `Warning: Empty value for "baseline.path" in ${configPath}. Ignoring (using default).`,
    );
    return {};
  }

  return config.baseline;
}

function validateLargeRepositoryConfig(
  config: AuditConfig,
  configPath: string,
): AuditConfig['largeRepository'] {
  if (config.largeRepository === undefined) return undefined;
  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const largeRepository: unknown = config.largeRepository;
  if (
    typeof largeRepository !== 'object' ||
    largeRepository === null ||
    Array.isArray(largeRepository)
  ) {
    console.warn(
      `Warning: Invalid value for "largeRepository" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }
  const { fileThreshold, sampleSize, maxMemoryMb } = config.largeRepository;
  const validFileThreshold = validatePositiveInteger(
    fileThreshold,
    'largeRepository.fileThreshold',
    configPath,
  );
  const validSampleSize = validatePositiveInteger(
    sampleSize,
    'largeRepository.sampleSize',
    configPath,
  );
  const validMaxMemoryMb = validatePositiveInteger(
    maxMemoryMb,
    'largeRepository.maxMemoryMb',
    configPath,
  );
  if (
    validFileThreshold === fileThreshold &&
    validSampleSize === sampleSize &&
    validMaxMemoryMb === maxMemoryMb
  ) {
    return config.largeRepository;
  }
  return {
    ...(validFileThreshold === undefined ? {} : { fileThreshold: validFileThreshold }),
    ...(validSampleSize === undefined ? {} : { sampleSize: validSampleSize }),
    ...(validMaxMemoryMb === undefined ? {} : { maxMemoryMb: validMaxMemoryMb }),
  };
}

function validateCacheConfig(config: AuditConfig, configPath: string): AuditConfig['cache'] {
  if (config.cache === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const cache: unknown = config.cache;
  if (typeof cache !== 'object' || cache === null || Array.isArray(cache)) {
    console.warn(
      `Warning: Invalid value for "cache" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const { enabled, path: cachePath } = config.cache;
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    console.warn(
      `Warning: Invalid value for "cache.enabled" in ${configPath}. Expected a boolean. Ignoring.`,
    );
    return undefined;
  }

  if (cachePath !== undefined && typeof cachePath !== 'string') {
    console.warn(
      `Warning: Invalid value for "cache.path" in ${configPath}. Expected a string. Ignoring.`,
    );
    return undefined;
  }

  if (typeof cachePath === 'string' && cachePath.trim() === '') {
    console.warn(
      `Warning: Empty value for "cache.path" in ${configPath}. Ignoring (using default).`,
    );
    return enabled === undefined ? {} : { enabled };
  }

  return config.cache;
}

function validateFalsePositivesConfig(
  config: AuditConfig,
  configPath: string,
): AuditConfig['falsePositives'] {
  if (config.falsePositives === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const falsePositives: unknown = config.falsePositives;
  if (typeof falsePositives !== 'object' || falsePositives === null) {
    console.warn(
      `Warning: Invalid value for "falsePositives" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const { path: falsePositivesPath } = config.falsePositives;
  if (falsePositivesPath !== undefined && typeof falsePositivesPath !== 'string') {
    console.warn(
      `Warning: Invalid value for "falsePositives.path" in ${configPath}. Expected a string. Ignoring.`,
    );
    return undefined;
  }

  if (typeof falsePositivesPath === 'string' && falsePositivesPath.trim() === '') {
    console.warn(
      `Warning: Empty value for "falsePositives.path" in ${configPath}. Ignoring (using default).`,
    );
    return {};
  }

  return config.falsePositives;
}

const validConfidenceLevels = new Set<Confidence>(['low', 'medium', 'high']);

function validateBudgetCategories(
  categories: unknown,
  configPath: string,
): Partial<Readonly<Record<AuditCategory, number>>> | undefined {
  if (typeof categories !== 'object' || categories === null || Array.isArray(categories)) {
    console.warn(
      `Warning: Invalid value for "gate.budget.categories" in ${configPath}. Expected an object.`,
    );
    return undefined;
  }

  const { result } = validateCategoryNumberMap(
    categories as Readonly<Record<string, number>>,
    'gate.budget.categories',
    configPath,
    (value) => value >= 0 && Number.isFinite(value),
    'budget for category',
    'Must be a non-negative finite number.',
  );

  return result;
}

function validateBudgetConfig(
  gate: NonNullable<AuditConfig['gate']>,
  configPath: string,
): NonNullable<AuditConfig['gate']>['budget'] {
  if (gate.budget === undefined) {
    return undefined;
  }

  const rawBudget: unknown = gate.budget;
  if (typeof rawBudget !== 'object' || rawBudget === null || Array.isArray(rawBudget)) {
    console.warn(
      `Warning: Invalid value for "gate.budget" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const { overall, categories } = gate.budget;

  let sanitizedOverall: number | undefined;
  if (overall !== undefined) {
    if (typeof overall !== 'number' || overall < 0 || !Number.isFinite(overall)) {
      console.warn(
        `Warning: Invalid value for "gate.budget.overall" in ${configPath}: ${JSON.stringify(overall)}. ` +
          `Must be a non-negative finite number. Ignoring.`,
      );
    } else {
      sanitizedOverall = overall;
    }
  }

  const sanitizedCategories =
    categories === undefined ? undefined : validateBudgetCategories(categories, configPath);

  if (sanitizedOverall === undefined && sanitizedCategories === undefined) {
    return undefined;
  }

  return {
    ...(sanitizedOverall === undefined ? {} : { overall: sanitizedOverall }),
    ...(sanitizedCategories === undefined ? {} : { categories: sanitizedCategories }),
  };
}

const validAspectFailureModes = new Set<AspectFailureMode>(['fail', 'warn', 'ignore']);

function validateGateConfig(config: AuditConfig, configPath: string): AuditConfig['gate'] {
  if (config.gate === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const gate: unknown = config.gate;
  if (typeof gate !== 'object' || gate === null) {
    console.warn(
      `Warning: Invalid value for "gate" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const sanitizedBudget = validateBudgetConfig(config.gate, configPath);

  const { minConfidence, onAspectFailure } = config.gate;
  const isMinConfidenceValid =
    minConfidence === undefined || validConfidenceLevels.has(minConfidence);
  if (!isMinConfidenceValid) {
    console.warn(
      `Warning: Invalid value for "gate.minConfidence" in ${configPath}. ` +
        `Expected one of low, medium, high. Ignoring.`,
    );
  }
  const isOnAspectFailureValid =
    onAspectFailure === undefined || validAspectFailureModes.has(onAspectFailure);
  if (!isOnAspectFailureValid) {
    console.warn(
      `Warning: Invalid value for "gate.onAspectFailure" in ${configPath}. ` +
        `Expected one of fail, warn, ignore. Ignoring.`,
    );
  }

  if (isMinConfidenceValid && isOnAspectFailureValid && sanitizedBudget === config.gate.budget) {
    return config.gate;
  }

  // Rebuild with every valid field: dropping one here silently changes the gate.
  return {
    ...(minConfidence === undefined || !isMinConfidenceValid ? {} : { minConfidence }),
    ...(sanitizedBudget === undefined ? {} : { budget: sanitizedBudget }),
    ...(onAspectFailure === undefined || !isOnAspectFailureValid ? {} : { onAspectFailure }),
  };
}

const validDiffAwareModes = new Set<DiffAwareMode>(['demote', 'suppress', 'off']);

function validateDiffAwareConfig(
  config: AuditConfig,
  configPath: string,
): AuditConfig['diffAware'] {
  if (config.diffAware === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const diffAware: unknown = config.diffAware;
  if (typeof diffAware !== 'object' || diffAware === null) {
    console.warn(
      `Warning: Invalid value for "diffAware" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const { mode } = config.diffAware;
  if (mode !== undefined && !validDiffAwareModes.has(mode)) {
    console.warn(
      `Warning: Invalid value for "diffAware.mode" in ${configPath}. ` +
        `Expected one of demote, suppress, off. Ignoring.`,
    );
    return {};
  }

  return config.diffAware;
}

const validSeverityLevels = new Set<Severity>(['info', 'low', 'medium', 'high', 'critical']);

function validateOptionalString(
  value: unknown,
  fieldName: string,
  configPath: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    console.warn(
      `Warning: Invalid value for "${fieldName}" in ${configPath}: ${JSON.stringify(value)}. ` +
        `Expected a non-empty string. Using default.`,
    );
    return undefined;
  }
  return value;
}

function validateOptionalBoolean(
  value: unknown,
  fieldName: string,
  configPath: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    console.warn(
      `Warning: Invalid value for "${fieldName}" in ${configPath}: ${JSON.stringify(value)}. ` +
        `Expected a boolean. Using default.`,
    );
    return undefined;
  }
  return value;
}

function validateDependencyFreshnessConfig(
  config: AuditConfig,
  configPath: string,
): DependencyFreshnessConfig | undefined {
  const raw: unknown = config.dependencyFreshness;
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    console.warn(
      `Warning: Invalid value for "dependencyFreshness" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const fields = raw as Readonly<Record<string, unknown>>;
  let targetLibyears = validateNonNegativeNumber(
    fields['targetLibyears'],
    'dependencyFreshness.targetLibyears',
    configPath,
  );
  let maxLibyears = validatePositiveNumber(
    fields['maxLibyears'],
    'dependencyFreshness.maxLibyears',
    configPath,
  );
  // Compare the effective pair: an omitted field takes its default.
  const effectiveTarget = targetLibyears ?? defaultTargetLibyears;
  const effectiveMax = maxLibyears ?? defaultMaxLibyears;
  if (effectiveMax <= effectiveTarget) {
    console.warn(
      `Warning: The effective "dependencyFreshness.maxLibyears" (${String(effectiveMax)}) in ` +
        `${configPath} must be greater than "dependencyFreshness.targetLibyears" ` +
        `(${String(effectiveTarget)}). Using the defaults (${String(defaultTargetLibyears)} and ` +
        `${String(defaultMaxLibyears)}).`,
    );
    targetLibyears = undefined;
    maxLibyears = undefined;
  }
  const rawScope = fields['scope'];
  const scopes: ReadonlyArray<unknown> = [undefined, 'all', 'production'];
  const isValidScope = scopes.includes(rawScope);
  if (!isValidScope) {
    console.warn(
      `Warning: Invalid value for "dependencyFreshness.scope" in ${configPath}: ` +
        `${JSON.stringify(rawScope)}. Expected "all" or "production". Using default.`,
    );
  }
  const scope = isValidScope ? (rawScope as DependencyFreshnessConfig['scope']) : undefined;

  const sanitized: DependencyFreshnessConfig = {
    ...(targetLibyears === undefined ? {} : { targetLibyears }),
    ...(maxLibyears === undefined ? {} : { maxLibyears }),
    ...(scope === undefined ? {} : { scope }),
  };
  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

function validateSbomConfig(config: AuditConfig, configPath: string): SbomConfig | undefined {
  if (config.sbom === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const rawSbom: unknown = config.sbom;
  if (typeof rawSbom !== 'object' || rawSbom === null || Array.isArray(rawSbom)) {
    console.warn(
      `Warning: Invalid value for "sbom" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const enabled = validateOptionalBoolean(config.sbom.enabled, 'sbom.enabled', configPath);
  const sbomPath = validateOptionalString(config.sbom.path, 'sbom.path', configPath);

  const sanitized: SbomConfig = {
    ...(enabled === undefined ? {} : { enabled }),
    ...(sbomPath === undefined ? {} : { path: sbomPath }),
  };

  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

function validateBundleBudgetEntries(
  entries: unknown,
  configPath: string,
): ReadonlyArray<BundleBudgetEntry> | undefined {
  if (entries === undefined) {
    return undefined;
  }
  if (!Array.isArray(entries)) {
    console.warn(
      `Warning: Invalid value for "bundleBudget.budgets" in ${configPath}. Expected an array.`,
    );
    return undefined;
  }

  const sanitizedEntries: Array<BundleBudgetEntry> = [];
  for (const entry of entries as ReadonlyArray<unknown>) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      console.warn(
        `Warning: Invalid entry in "bundleBudget.budgets" in ${configPath}: ${JSON.stringify(entry)}. ` +
          `Expected an object. Ignoring.`,
      );
      continue;
    }

    const budgetEntry = entry as BundleBudgetEntry;
    if (typeof budgetEntry.pattern !== 'string' || budgetEntry.pattern.trim() === '') {
      console.warn(
        `Warning: Missing or invalid "pattern" in a "bundleBudget.budgets" entry in ${configPath}. ` +
          `Ignoring the entry.`,
      );
      continue;
    }

    const name = validateOptionalString(
      budgetEntry.name,
      'bundleBudget.budgets[].name',
      configPath,
    );
    const maxKb = validatePositiveNumber(
      budgetEntry.maxKb,
      'bundleBudget.budgets[].maxKb',
      configPath,
    );
    const maxRegressionPercent = validateNonNegativeNumber(
      budgetEntry.maxRegressionPercent,
      'bundleBudget.budgets[].maxRegressionPercent',
      configPath,
    );

    sanitizedEntries.push({
      pattern: budgetEntry.pattern,
      ...(name === undefined ? {} : { name }),
      ...(maxKb === undefined ? {} : { maxKb }),
      ...(maxRegressionPercent === undefined ? {} : { maxRegressionPercent }),
    });
  }

  return sanitizedEntries.length === 0 ? undefined : sanitizedEntries;
}

function validateOutputDirectories(
  directories: unknown,
  configPath: string,
): ReadonlyArray<string> | undefined {
  if (directories === undefined) {
    return undefined;
  }
  if (
    !Array.isArray(directories) ||
    !directories.every((entry) => typeof entry === 'string' && entry.trim() !== '')
  ) {
    console.warn(
      `Warning: Invalid value for "bundleBudget.outputDirectories" in ${configPath}. ` +
        `Expected an array of non-empty strings. Using defaults.`,
    );
    return undefined;
  }
  return directories as ReadonlyArray<string>;
}

function validateBundleBudgetConfig(
  config: AuditConfig,
  configPath: string,
): BundleBudgetConfig | undefined {
  if (config.bundleBudget === undefined) {
    return undefined;
  }

  // `config` originates from untyped JSON, so guard against non-object values at runtime.
  const rawBundleBudget: unknown = config.bundleBudget;
  if (
    typeof rawBundleBudget !== 'object' ||
    rawBundleBudget === null ||
    Array.isArray(rawBundleBudget)
  ) {
    console.warn(
      `Warning: Invalid value for "bundleBudget" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const bundleBudget = config.bundleBudget;
  const outputDirectories = validateOutputDirectories(bundleBudget.outputDirectories, configPath);
  const budgets = validateBundleBudgetEntries(bundleBudget.budgets, configPath);
  const totalMaxKb = validatePositiveNumber(
    bundleBudget.totalMaxKb,
    'bundleBudget.totalMaxKb',
    configPath,
  );
  const baselinePath = validateOptionalString(
    bundleBudget.baselinePath,
    'bundleBudget.baselinePath',
    configPath,
  );
  const maxRegressionPercent = validateNonNegativeNumber(
    bundleBudget.maxRegressionPercent,
    'bundleBudget.maxRegressionPercent',
    configPath,
  );
  const shouldUpdateBaseline = validateOptionalBoolean(
    bundleBudget.shouldUpdateBaseline,
    'bundleBudget.shouldUpdateBaseline',
    configPath,
  );

  const sanitized: BundleBudgetConfig = {
    ...(outputDirectories === undefined ? {} : { outputDirectories }),
    ...(budgets === undefined ? {} : { budgets }),
    ...(totalMaxKb === undefined ? {} : { totalMaxKb }),
    ...(baselinePath === undefined ? {} : { baselinePath }),
    ...(maxRegressionPercent === undefined ? {} : { maxRegressionPercent }),
    ...(shouldUpdateBaseline === undefined ? {} : { shouldUpdateBaseline }),
  };

  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

const severityKeys: ReadonlyArray<Severity> = ['critical', 'high', 'medium', 'low', 'info'];

function validateTechDebtHoursBySeverity(
  value: unknown,
  configPath: string,
): Partial<Readonly<Record<Severity, number>>> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    console.warn(
      `Warning: Invalid value for "techDebt.hoursBySeverity" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const entries = value as Record<string, unknown>;
  const sanitized: Partial<Record<Severity, number>> = {};
  for (const severity of severityKeys) {
    const hours = validateNonNegativeNumber(
      entries[severity],
      `techDebt.hoursBySeverity.${severity}`,
      configPath,
    );
    if (hours !== undefined) {
      sanitized[severity] = hours;
    }
  }

  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateAiModelPrice(
  model: string,
  rawPrice: unknown,
  configPath: string,
): AiModelPrice | undefined {
  const fieldPrefix = `aiCost.pricing.${model}`;
  if (!isPlainObject(rawPrice)) {
    console.warn(
      `Warning: Invalid value for "${fieldPrefix}" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }
  const inputPerMillionUsd = validateNonNegativeNumber(
    rawPrice['inputPerMillionUsd'],
    `${fieldPrefix}.inputPerMillionUsd`,
    configPath,
  );
  const outputPerMillionUsd = validateNonNegativeNumber(
    rawPrice['outputPerMillionUsd'],
    `${fieldPrefix}.outputPerMillionUsd`,
    configPath,
  );
  if (inputPerMillionUsd === undefined || outputPerMillionUsd === undefined) {
    console.warn(
      `Warning: "${fieldPrefix}" in ${configPath} needs both "inputPerMillionUsd" and "outputPerMillionUsd". Ignoring.`,
    );
    return undefined;
  }
  const cacheReadPerMillionUsd = validateNonNegativeNumber(
    rawPrice['cacheReadPerMillionUsd'],
    `${fieldPrefix}.cacheReadPerMillionUsd`,
    configPath,
  );
  const cacheWritePerMillionUsd = validateNonNegativeNumber(
    rawPrice['cacheWritePerMillionUsd'],
    `${fieldPrefix}.cacheWritePerMillionUsd`,
    configPath,
  );
  return {
    inputPerMillionUsd,
    outputPerMillionUsd,
    ...(cacheReadPerMillionUsd === undefined ? {} : { cacheReadPerMillionUsd }),
    ...(cacheWritePerMillionUsd === undefined ? {} : { cacheWritePerMillionUsd }),
  };
}

function validateAiCostConfig(config: AuditConfig, configPath: string): AiCostConfig | undefined {
  const rawAiCost: unknown = config.aiCost;
  if (rawAiCost === undefined) {
    return undefined;
  }
  if (!isPlainObject(rawAiCost)) {
    console.warn(
      `Warning: Invalid value for "aiCost" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const budgetUsd = validatePositiveNumber(rawAiCost['budgetUsd'], 'aiCost.budgetUsd', configPath);

  let pricing: Record<string, AiModelPrice> | undefined;
  const rawPricing = rawAiCost['pricing'];
  if (rawPricing !== undefined && !isPlainObject(rawPricing)) {
    console.warn(
      `Warning: Invalid value for "aiCost.pricing" in ${configPath}. Expected an object. Ignoring.`,
    );
  } else if (rawPricing !== undefined) {
    pricing = {};
    for (const [model, rawPrice] of Object.entries(rawPricing)) {
      const price = validateAiModelPrice(model, rawPrice, configPath);
      if (price !== undefined) pricing[model] = price;
    }
  }

  const rawSharedProjectContext = rawAiCost['shouldShareProjectContext'];
  let shouldShareProjectContext: boolean | undefined;
  if (typeof rawSharedProjectContext === 'boolean') {
    shouldShareProjectContext = rawSharedProjectContext;
  } else if (rawSharedProjectContext !== undefined) {
    console.warn(
      `Warning: Invalid value for "aiCost.shouldShareProjectContext" in ${configPath}. Expected a boolean. Ignoring.`,
    );
  }

  const sanitized: AiCostConfig = {
    ...(budgetUsd === undefined ? {} : { budgetUsd }),
    ...(shouldShareProjectContext === undefined ? {} : { shouldShareProjectContext }),
    ...(pricing === undefined || Object.keys(pricing).length === 0 ? {} : { pricing }),
  };
  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

function validateAiConsensusConfig(
  rawConsensus: unknown,
  configPath: string,
): AiConsensusConfig | undefined {
  if (rawConsensus === undefined) return undefined;
  if (!isPlainObject(rawConsensus)) {
    console.warn(
      `Warning: Invalid value for "ai.consensus" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const provider = validateOptionalString(
    rawConsensus['provider'],
    'ai.consensus.provider',
    configPath,
  );
  const model = validateOptionalString(rawConsensus['model'], 'ai.consensus.model', configPath);
  const rawSeverities = rawConsensus['severities'];
  let severities: ReadonlyArray<Severity> | undefined;
  if (
    Array.isArray(rawSeverities) &&
    rawSeverities.length > 0 &&
    rawSeverities.every(
      (severity): severity is Severity =>
        typeof severity === 'string' && validSeverityLevels.has(severity as Severity),
    )
  ) {
    severities = rawSeverities;
  } else if (rawSeverities !== undefined) {
    console.warn(
      `Warning: Invalid value for "ai.consensus.severities" in ${configPath}. ` +
        `Expected a non-empty array of info, low, medium, high, critical. Using ["critical"].`,
    );
  }

  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(severities === undefined ? {} : { severities }),
  };
}

function validateAiConfig(config: AuditConfig, configPath: string): AiConfig | undefined {
  const rawAi: unknown = config.ai;
  if (rawAi === undefined) return undefined;
  if (!isPlainObject(rawAi)) {
    console.warn(`Warning: Invalid value for "ai" in ${configPath}. Expected an object. Ignoring.`);
    return undefined;
  }
  const consensus = validateAiConsensusConfig(rawAi['consensus'], configPath);
  return consensus === undefined ? undefined : { consensus };
}

function validateTechDebtConfig(
  config: AuditConfig,
  configPath: string,
): TechDebtConfig | undefined {
  if (config.techDebt === undefined) {
    return undefined;
  }

  const rawTechDebt: unknown = config.techDebt;
  if (typeof rawTechDebt !== 'object' || rawTechDebt === null || Array.isArray(rawTechDebt)) {
    console.warn(
      `Warning: Invalid value for "techDebt" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const hourlyRate = validatePositiveNumber(
    config.techDebt.hourlyRate,
    'techDebt.hourlyRate',
    configPath,
  );
  const currency = validateOptionalString(
    config.techDebt.currency,
    'techDebt.currency',
    configPath,
  );
  const hoursBySeverity = validateTechDebtHoursBySeverity(
    config.techDebt.hoursBySeverity,
    configPath,
  );

  const sanitized: TechDebtConfig = {
    ...(hourlyRate === undefined ? {} : { hourlyRate }),
    ...(currency === undefined ? {} : { currency }),
    ...(hoursBySeverity === undefined ? {} : { hoursBySeverity }),
  };

  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

function validateOptionalStringArray(
  value: unknown,
  fieldName: string,
  configPath: string,
): ReadonlyArray<string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    console.warn(
      `Warning: Invalid value for "${fieldName}" in ${configPath}. ` +
        `Expected an array of strings. Ignoring.`,
    );
    return undefined;
  }
  return value;
}

function validateRemediationConfig(
  config: AuditConfig,
  configPath: string,
): RemediationConfig | undefined {
  if (config.remediation === undefined) {
    return undefined;
  }

  const rawRemediation: unknown = config.remediation;
  if (
    typeof rawRemediation !== 'object' ||
    rawRemediation === null ||
    Array.isArray(rawRemediation)
  ) {
    console.warn(
      `Warning: Invalid value for "remediation" in ${configPath}. Expected an object. Ignoring.`,
    );
    return undefined;
  }

  const remediation = config.remediation;

  let minSeverity: Severity | undefined;
  if (remediation.minSeverity !== undefined) {
    if (validSeverityLevels.has(remediation.minSeverity)) {
      minSeverity = remediation.minSeverity;
    } else {
      console.warn(
        `Warning: Invalid value for "remediation.minSeverity" in ${configPath}. ` +
          `Expected one of info, low, medium, high, critical. Ignoring.`,
      );
    }
  }

  let minConfidence: Confidence | undefined;
  if (remediation.minConfidence !== undefined) {
    if (validConfidenceLevels.has(remediation.minConfidence)) {
      minConfidence = remediation.minConfidence;
    } else {
      console.warn(
        `Warning: Invalid value for "remediation.minConfidence" in ${configPath}. ` +
          `Expected one of low, medium, high. Ignoring.`,
      );
    }
  }

  const maxFixes = validatePositiveInteger(
    remediation.maxFixes,
    'remediation.maxFixes',
    configPath,
  );
  const maxFiles = validatePositiveInteger(
    remediation.maxFiles,
    'remediation.maxFiles',
    configPath,
  );
  const maxChangedLinesPerFix = validatePositiveInteger(
    remediation.maxChangedLinesPerFix,
    'remediation.maxChangedLinesPerFix',
    configPath,
  );
  const excludePaths = validateOptionalStringArray(
    remediation.excludePaths,
    'remediation.excludePaths',
    configPath,
  );
  const verifyCommands = validateOptionalStringArray(
    remediation.verifyCommands,
    'remediation.verifyCommands',
    configPath,
  );
  const isVerificationEnabled = validateOptionalBoolean(
    remediation.isVerificationEnabled,
    'remediation.isVerificationEnabled',
    configPath,
  );

  const sanitized: RemediationConfig = {
    ...(minSeverity === undefined ? {} : { minSeverity }),
    ...(minConfidence === undefined ? {} : { minConfidence }),
    ...(maxFixes === undefined ? {} : { maxFixes }),
    ...(maxFiles === undefined ? {} : { maxFiles }),
    ...(maxChangedLinesPerFix === undefined ? {} : { maxChangedLinesPerFix }),
    ...(excludePaths === undefined ? {} : { excludePaths }),
    ...(verifyCommands === undefined ? {} : { verifyCommands }),
    ...(isVerificationEnabled === undefined ? {} : { isVerificationEnabled }),
  };

  return Object.keys(sanitized).length === 0 ? undefined : sanitized;
}

type DefinedOnly<T> = { [Key in keyof T]?: Exclude<T[Key], undefined> };

/** Copies only the defined entries, so absent sections stay absent (`exactOptionalPropertyTypes`). */
function definedOnly<T extends Readonly<Record<string, unknown>>>(entries: T): DefinedOnly<T> {
  return Object.fromEntries(
    Object.entries(entries).filter(([, value]) => value !== undefined),
  ) as DefinedOnly<T>;
}

function validateAndSanitizeConfig(config: AuditConfig, configPath: string): AuditConfig {
  const sanitizedWeights = validateCategoryWeights(config, configPath);
  const sanitizedAspectWeights = validateAspectWeights(config, configPath);
  const sanitizedConcurrency = validatePositiveInteger(
    config.concurrency,
    'concurrency',
    configPath,
  );
  const sanitizedTimeoutMs = validatePositiveInteger(
    config.aspectTimeoutMs,
    'aspectTimeoutMs',
    configPath,
  );
  const sanitizedAiTimeoutMs = validatePositiveInteger(
    config.aiAspectTimeoutMs,
    'aiAspectTimeoutMs',
    configPath,
  );
  const sanitizedAspectTimeouts = validateAspectTimeouts(config, configPath);
  const sanitizedAspects = validateAspectsConfig(config, configPath);
  const sanitizedIgnore = validateIgnorePatterns(config, configPath);
  const sanitizedThresholds = validateThresholds(config, configPath);
  const sanitizedPrSize = validatePrSizeConfig(config, configPath);
  const sanitizedBaseline = validateBaselineConfig(config, configPath);
  const sanitizedFalsePositives = validateFalsePositivesConfig(config, configPath);
  const sanitizedGate = validateGateConfig(config, configPath);
  const sanitizedDiffAware = validateDiffAwareConfig(config, configPath);
  const sanitizedCache = validateCacheConfig(config, configPath);
  const sanitizedLargeRepository = validateLargeRepositoryConfig(config, configPath);
  const sanitizedSbom = validateSbomConfig(config, configPath);
  const sanitizedBundleBudget = validateBundleBudgetConfig(config, configPath);
  const sanitizedDependencyFreshness = validateDependencyFreshnessConfig(config, configPath);
  const sanitizedTechDebt = validateTechDebtConfig(config, configPath);
  const sanitizedAiCost = validateAiCostConfig(config, configPath);
  const sanitizedAi = validateAiConfig(config, configPath);
  const sanitizedRemediation = validateRemediationConfig(config, configPath);
  const sanitizedPlugins = validateOptionalStringArray(config.plugins, 'plugins', configPath);
  const sanitizedCustomRules = validateCustomRules(config.customRules, configPath);

  const hasWeightsChanged =
    sanitizedWeights !== config.weights || sanitizedAspectWeights !== config.aspectWeights;
  const hasScalarsChanged =
    sanitizedConcurrency !== config.concurrency ||
    sanitizedTimeoutMs !== config.aspectTimeoutMs ||
    sanitizedAiTimeoutMs !== config.aiAspectTimeoutMs;
  const hasTimeoutsChanged = sanitizedAspectTimeouts !== config.aspectTimeouts;
  const hasNewFieldsChanged =
    sanitizedAspects !== config.aspects ||
    sanitizedIgnore !== config.ignore ||
    sanitizedThresholds !== config.thresholds ||
    sanitizedPrSize !== config.prSize ||
    sanitizedBaseline !== config.baseline ||
    sanitizedFalsePositives !== config.falsePositives ||
    sanitizedGate !== config.gate ||
    sanitizedDiffAware !== config.diffAware ||
    sanitizedCache !== config.cache ||
    sanitizedLargeRepository !== config.largeRepository ||
    sanitizedSbom !== config.sbom ||
    sanitizedBundleBudget !== config.bundleBudget ||
    sanitizedDependencyFreshness !== config.dependencyFreshness ||
    sanitizedTechDebt !== config.techDebt ||
    sanitizedAiCost !== config.aiCost ||
    sanitizedAi !== config.ai ||
    sanitizedRemediation !== config.remediation ||
    sanitizedPlugins !== config.plugins ||
    sanitizedCustomRules !== config.customRules;

  if (!hasWeightsChanged && !hasScalarsChanged && !hasTimeoutsChanged && !hasNewFieldsChanged) {
    return config;
  }

  return {
    ...(config.profile === undefined ? {} : { profile: config.profile }),
    ...(sanitizedAspects === undefined ? {} : { aspects: sanitizedAspects }),
    ...(sanitizedIgnore === undefined ? {} : { ignore: sanitizedIgnore }),
    ...(sanitizedThresholds === undefined ? {} : { thresholds: sanitizedThresholds }),
    ...(config.licenses === undefined ? {} : { licenses: config.licenses }),
    ...(sanitizedWeights === undefined ? {} : { weights: sanitizedWeights }),
    ...(sanitizedAspectWeights === undefined ? {} : { aspectWeights: sanitizedAspectWeights }),
    ...(sanitizedConcurrency === undefined ? {} : { concurrency: sanitizedConcurrency }),
    ...(sanitizedTimeoutMs === undefined ? {} : { aspectTimeoutMs: sanitizedTimeoutMs }),
    ...(sanitizedAiTimeoutMs === undefined ? {} : { aiAspectTimeoutMs: sanitizedAiTimeoutMs }),
    ...(sanitizedAspectTimeouts === undefined ? {} : { aspectTimeouts: sanitizedAspectTimeouts }),
    ...(config.securityScoreCap === undefined ? {} : { securityScoreCap: config.securityScoreCap }),
    ...(sanitizedPrSize === undefined ? {} : { prSize: sanitizedPrSize }),
    ...(sanitizedBaseline === undefined ? {} : { baseline: sanitizedBaseline }),
    ...(sanitizedFalsePositives === undefined ? {} : { falsePositives: sanitizedFalsePositives }),
    ...(sanitizedGate === undefined ? {} : { gate: sanitizedGate }),
    ...(sanitizedDiffAware === undefined ? {} : { diffAware: sanitizedDiffAware }),
    ...(sanitizedCache === undefined ? {} : { cache: sanitizedCache }),
    ...(sanitizedSbom === undefined ? {} : { sbom: sanitizedSbom }),
    ...(sanitizedBundleBudget === undefined ? {} : { bundleBudget: sanitizedBundleBudget }),
    ...(sanitizedTechDebt === undefined ? {} : { techDebt: sanitizedTechDebt }),
    ...(sanitizedAiCost === undefined ? {} : { aiCost: sanitizedAiCost }),
    ...(sanitizedRemediation === undefined ? {} : { remediation: sanitizedRemediation }),
    ...definedOnly({
      ai: sanitizedAi,
      dependencyFreshness: sanitizedDependencyFreshness,
      largeRepository: sanitizedLargeRepository,
      plugins: sanitizedPlugins,
      customRules: sanitizedCustomRules,
    }),
  };
}

const validProfiles = new Set<AuditProfile>(['prototype', 'startup', 'production', 'enterprise']);

async function resolveConfig(
  rawConfig: AuditConfig,
  configPath: string,
  projectRoot: string,
  readFile: ProjectFileReader,
): Promise<AuditConfig> {
  const layered = await resolveLayeredConfig(rawConfig, configPath, projectRoot, readFile);
  const config = validateAndSanitizeConfig(layered, configPath);

  if (config.profile === undefined) {
    return config;
  }
  if (validProfiles.has(config.profile)) {
    return mergeConfigWithProfile(config, config.profile);
  }
  console.warn(
    `Warning: Unknown profile "${config.profile}" in ${configPath}. ` +
      `Valid profiles are: ${[...validProfiles].join(', ')}.`,
  );
  return config;
}

/**
 * Loads the project's `.techauditrc.json`. `overrides` are shallow-merged into the raw file
 * before `extends` and the profile are resolved, so an overridden `profile` or `extends` takes
 * full effect. `readFile` reads the config and its `extends` policies: the working tree by
 * default, or a commit (see `createCommitFileReader`) for a PR gated by its base.
 */
export async function loadConfig(
  projectRoot: string,
  overrides?: AuditConfig,
  readFile: ProjectFileReader = readFromWorkingTree,
): Promise<AuditConfig> {
  for (const configFile of configFiles) {
    const configPath = path.join(projectRoot, configFile);
    try {
      const parsed = JSON.parse(await readFile(configPath)) as AuditConfig;
      return await resolveConfig({ ...parsed, ...overrides }, configPath, projectRoot, readFile);
    } catch (error) {
      if (!isFileNotFoundError(error)) {
        console.warn(`Warning: Failed to parse configuration file at ${configPath}:`, error);
      }
    }
  }

  if (overrides === undefined) {
    return {};
  }
  return resolveConfig(overrides, path.join(projectRoot, defaultConfigFile), projectRoot, readFile);
}
