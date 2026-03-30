import fs from 'node:fs/promises';
import path from 'node:path';

import { type AuditCategory, type AuditConfig } from '../types';

const configFiles = ['.techauditrc.json'];

const validCategories = new Set<AuditCategory>([
  'architecture',
  'eslint',
  'process',
  'quality',
  'security',
  'typescript',
]);

function validateCategoryWeights(config: AuditConfig, configPath: string): AuditConfig['weights'] {
  if (config.weights === undefined) {
    return undefined;
  }

  const validatedEntries: Array<[string, number]> = [];
  let hasInvalid = false;

  for (const [key, value] of Object.entries(config.weights)) {
    if (!validCategories.has(key as AuditCategory)) {
      console.warn(
        `Warning: Unknown category weight "${key}" in ${configPath}. ` +
          `Valid categories are: ${[...validCategories].join(', ')}.`,
      );
      hasInvalid = true;
      continue;
    }
    if (typeof value !== 'number' || value <= 0 || !Number.isFinite(value)) {
      console.warn(
        `Warning: Invalid weight for category "${key}" in ${configPath}: ${String(value)}. ` +
          `Weight must be a positive finite number. Using default.`,
      );
      hasInvalid = true;
      continue;
    }
    validatedEntries.push([key, value]);
  }

  if (!hasInvalid) {
    return config.weights;
  }

  return Object.fromEntries(validatedEntries) as AuditConfig['weights'];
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

  return Object.fromEntries(validatedEntries) as AuditConfig['aspectWeights'];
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

  for (const [key, value] of Object.entries(
    rawAspectTimeouts as Record<string, unknown>,
  )) {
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

  return Object.fromEntries(validatedEntries) as AuditConfig['aspectTimeouts'];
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

  const hasWeightsChanged =
    sanitizedWeights !== config.weights || sanitizedAspectWeights !== config.aspectWeights;
  const hasScalarsChanged =
    sanitizedConcurrency !== config.concurrency ||
    sanitizedTimeoutMs !== config.aspectTimeoutMs ||
    sanitizedAiTimeoutMs !== config.aiAspectTimeoutMs;
  const hasTimeoutsChanged = sanitizedAspectTimeouts !== config.aspectTimeouts;

  if (!hasWeightsChanged && !hasScalarsChanged && !hasTimeoutsChanged) {
    return config;
  }

  return {
    ...(config.licenses === undefined ? {} : { licenses: config.licenses }),
    ...(sanitizedWeights === undefined ? {} : { weights: sanitizedWeights }),
    ...(sanitizedAspectWeights === undefined ? {} : { aspectWeights: sanitizedAspectWeights }),
    ...(sanitizedConcurrency === undefined ? {} : { concurrency: sanitizedConcurrency }),
    ...(sanitizedTimeoutMs === undefined ? {} : { aspectTimeoutMs: sanitizedTimeoutMs }),
    ...(sanitizedAiTimeoutMs === undefined ? {} : { aiAspectTimeoutMs: sanitizedAiTimeoutMs }),
    ...(sanitizedAspectTimeouts === undefined ? {} : { aspectTimeouts: sanitizedAspectTimeouts }),
  };
}

export async function loadConfig(projectRoot: string): Promise<AuditConfig> {
  for (const configFile of configFiles) {
    const configPath = path.join(projectRoot, configFile);
    try {
      await fs.access(configPath);
      const content = await fs.readFile(configPath);
      const parsed = JSON.parse(content.toString()) as AuditConfig;
      return validateAndSanitizeConfig(parsed, configPath);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') {
        console.warn(`Warning: Failed to parse configuration file at ${configPath}:`, error);
      }
    }
  }

  return {};
}
