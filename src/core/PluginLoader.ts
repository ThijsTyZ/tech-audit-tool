import { createRequire } from 'node:module';
import path from 'node:path';

import { validCategories } from './ConfigLoader';
import { type ProjectProfile } from './ProjectProfileDetector';
import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditCategory,
  type Severity,
} from '../types';

/** One aspect contributed by a plugin, with the registry metadata the built-in aspects carry. */
export interface PluginAspectDefinition {
  /** Unique kebab-case id; must not collide with a built-in or another plugin's aspect. */
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly category: AuditCategory;
  /** Run the aspect in pull-request mode (`review-pr`). Defaults to false. */
  readonly isPullRequestRelevant?: boolean;
  /** Whether the aspect applies to a project; omitted means it always applies. */
  readonly relevance?: (profile: ProjectProfile) => boolean;
  /** Creates the aspect; its `id` must equal the definition's `id`. */
  readonly create: () => AuditAspect;
}

/**
 * What a plugin module exports (as `module.exports`, or as the `default` export of an ES
 * module). Plugins are listed in the `plugins` key of `.techauditrc.json`.
 */
export interface TechAuditPlugin {
  /** Display name; defaults to the specifier the plugin was loaded from. */
  readonly name?: string;
  readonly aspects: ReadonlyArray<PluginAspectDefinition>;
}

/** A plugin, or one of its aspects, that could not be loaded. */
export interface PluginLoadError {
  readonly plugin: string;
  readonly aspectId?: string;
  readonly message: string;
}

export interface PluginLoadResult {
  /** Valid plugin aspects, ready to sit next to the built-in registry entries. */
  readonly aspects: ReadonlyArray<AspectMetadata>;
  /**
   * One entry per plugin with load errors. Each fails when run, so the errors are reported in
   * the audit as execution failures; always run them alongside the selected aspects.
   */
  readonly failures: ReadonlyArray<AspectMetadata>;
  readonly errors: ReadonlyArray<PluginLoadError>;
}

const aspectIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

interface PluginModule {
  readonly name?: string;
  readonly aspects: ReadonlyArray<unknown>;
}

/**
 * Accepts `module.exports = plugin` as well as an ES module's (or transpiled) default export.
 * Reads every property once, so getters on the exports cannot change between checks.
 */
function extractPlugin(moduleExports: unknown): PluginModule | undefined {
  if (!isRecord(moduleExports)) {
    return undefined;
  }
  const aspects = moduleExports['aspects'];
  const candidate = Array.isArray(aspects) ? moduleExports : moduleExports['default'];
  if (!isRecord(candidate)) {
    return undefined;
  }
  const candidateAspects = candidate === moduleExports ? aspects : candidate['aspects'];
  if (!Array.isArray(candidateAspects)) {
    return undefined;
  }
  const name = candidate['name'];
  return {
    ...(typeof name === 'string' && name !== '' ? { name } : {}),
    aspects: [...(candidateAspects as ReadonlyArray<unknown>)],
  };
}

/** Describes an arbitrary value for an error message without serializing it (BigInt, cycles). */
function describeValue(value: unknown): string {
  return typeof value === 'string' ? `"${value}"` : `a value of type ${typeof value}`;
}

function findDefinitionProblem(
  id: string,
  reservedIds: ReadonlySet<string>,
  fields: Readonly<Record<string, unknown>>,
): string | undefined {
  const { name, description, category, isPullRequestRelevant, relevance, create } = fields;
  if (reservedIds.has(id)) {
    return `Aspect id "${id}" is already used by a built-in aspect or another plugin.`;
  }
  if (typeof name !== 'string' || name.trim() === '') {
    return `Aspect "${id}" needs a non-empty name.`;
  }
  if (description !== undefined && typeof description !== 'string') {
    return `Aspect "${id}" has a description that is not a string.`;
  }
  if (typeof category !== 'string' || !validCategories.has(category as AuditCategory)) {
    return `Aspect "${id}" has unknown category ${describeValue(category)}; expected one of ${[...validCategories].join(', ')}.`;
  }
  if (isPullRequestRelevant !== undefined && typeof isPullRequestRelevant !== 'boolean') {
    return `Aspect "${id}" has an isPullRequestRelevant value that is not a boolean.`;
  }
  if (relevance !== undefined && typeof relevance !== 'function') {
    return `Aspect "${id}" has a relevance value that is not a function.`;
  }
  if (typeof create !== 'function') {
    return `Aspect "${id}" needs a create() function.`;
  }
  return undefined;
}

type DefinitionValidation =
  | { readonly definition: PluginAspectDefinition; readonly problem?: undefined }
  | { readonly definition?: undefined; readonly problem: string; readonly aspectId?: string };

/**
 * Validates one aspect definition and returns a plain copy of it, so later reads cannot hit
 * plugin getters. Never throws: a throwing getter becomes a problem of this definition only.
 */
function validateDefinition(
  value: unknown,
  reservedIds: ReadonlySet<string>,
): DefinitionValidation {
  let aspectId: string | undefined;
  try {
    if (!isRecord(value)) {
      return { problem: 'Aspect definition must be an object.' };
    }
    // Read the id first, so a later throwing getter can still be attributed to this aspect.
    const id = value['id'];
    if (typeof id !== 'string' || !aspectIdPattern.test(id)) {
      return { problem: `Aspect id ${describeValue(id)} must be a kebab-case string.` };
    }
    aspectId = id;
    const { name, description, category, isPullRequestRelevant, relevance, create } = value;
    const problem = findDefinitionProblem(id, reservedIds, {
      name,
      description,
      category,
      isPullRequestRelevant,
      relevance,
      create,
    });
    if (problem !== undefined) {
      return { problem, aspectId };
    }
    return {
      definition: {
        id,
        name: name as string,
        ...(description === undefined ? {} : { description: description as string }),
        category: category as AuditCategory,
        ...(isPullRequestRelevant === undefined
          ? {}
          : { isPullRequestRelevant: isPullRequestRelevant as boolean }),
        ...(relevance === undefined
          ? {}
          : { relevance: relevance as PluginAspectDefinition['relevance'] & object }),
        create: create as PluginAspectDefinition['create'],
      },
    };
  } catch (error: unknown) {
    return {
      problem: `Aspect definition could not be read: ${errorMessage(error)}`,
      ...(aspectId === undefined ? {} : { aspectId }),
    };
  }
}

const validSeverities: ReadonlySet<string> = new Set<Severity>([
  'critical',
  'high',
  'medium',
  'low',
  'info',
]);

const optionalStringIssueFields: ReadonlyArray<string> = [
  'filePath',
  'snippet',
  'details',
  'recommendation',
];

/**
 * Every issue must be an object with a known severity and a message, and its optional location
 * and text fields must have their declared types: reports, diff awareness and fingerprints read
 * them outside the per-aspect error handling.
 */
function isIssueShape(value: unknown): boolean {
  if (
    !isRecord(value) ||
    typeof value['severity'] !== 'string' ||
    !validSeverities.has(value['severity']) ||
    typeof value['message'] !== 'string'
  ) {
    return false;
  }
  const line = value['line'];
  return (
    (line === undefined || (typeof line === 'number' && Number.isFinite(line))) &&
    optionalStringIssueFields.every(
      (field) => value[field] === undefined || typeof value[field] === 'string',
    )
  );
}

function isAspectResultShape(value: unknown): value is AspectResult {
  return (
    isRecord(value) &&
    typeof value['score'] === 'number' &&
    Number.isFinite(value['score']) &&
    typeof value['summary'] === 'string' &&
    Array.isArray(value['issues']) &&
    value['issues'].every((issue) => isIssueShape(issue))
  );
}

function failingAspect(id: AspectId, name: string, message: string): AuditAspect {
  return {
    id,
    name,
    isResultCacheable: false,
    run: (): Promise<AspectResult> => Promise.reject(new Error(message)),
  };
}

/**
 * Creates the plugin aspect and reads its members once, so that a throwing `create()` or getter
 * fails here, inside {@link isolateAspect}'s error handling, rather than during registration.
 */
function inspectAspect(definition: PluginAspectDefinition, plugin: string): AuditAspect {
  const id = definition.id as AspectId;
  const aspect: unknown = definition.create();
  if (!isRecord(aspect)) {
    throw new TypeError(`create() did not return an object with a run() method.`);
  }
  const aspectId = aspect['id'];
  const run = aspect['run'];
  const aspectName = aspect['name'];
  const aiMode = aspect['aiMode'] as AuditAspect['aiMode'];
  if (typeof run !== 'function') {
    throw new TypeError(`create() did not return an object with a run() method.`);
  }
  if (aspectId !== definition.id) {
    throw new Error(`create() returned an aspect with id "${describeValue(aspectId)}".`);
  }
  const name = typeof aspectName === 'string' && aspectName !== '' ? aspectName : definition.name;
  return {
    id,
    name,
    ...(aiMode === undefined ? {} : { aiMode }),
    // The result cache does not hash the plugin's code, so a cached result could outlive an edit.
    isResultCacheable: false,
    run: async (context): Promise<AspectResult> => {
      const result: unknown = await (run as AuditAspect['run']).call(aspect, context);
      if (!isAspectResultShape(result)) {
        throw new Error(
          `Plugin "${plugin}" aspect "${id}" returned an invalid result (expected a score, a summary and issues with a severity and a message).`,
        );
      }
      return {
        ...result,
        aspectId: id,
        aspectName: name,
        score: Math.min(100, Math.max(0, result.score)),
        details: typeof result.details === 'string' ? result.details : '',
      };
    },
  };
}

/**
 * Wraps a plugin aspect so that a throwing `create()` or getter, a mismatched id or a malformed
 * result becomes an execution failure of that aspect instead of crashing the audit.
 */
function isolateAspect(definition: PluginAspectDefinition, plugin: string): AuditAspect {
  try {
    return inspectAspect(definition, plugin);
  } catch (error: unknown) {
    return failingAspect(
      definition.id as AspectId,
      definition.name,
      `Plugin "${plugin}" aspect "${definition.id}": ${errorMessage(error)}`,
    );
  }
}

function toMetadata(definition: PluginAspectDefinition, plugin: string): AspectMetadata {
  return {
    id: definition.id as AspectId,
    name: definition.name,
    description: definition.description ?? `Custom aspect from plugin ${plugin}`,
    value: definition.id,
    category: definition.category,
    ...(definition.isPullRequestRelevant === undefined
      ? {}
      : { isPullRequestRelevant: definition.isPullRequestRelevant }),
    ...(definition.relevance === undefined
      ? {}
      : {
          relevance: (profile: ProjectProfile): boolean => {
            try {
              return definition.relevance?.(profile) === true;
            } catch {
              // A broken relevance check must not hide the aspect: run it and let it report.
              return true;
            }
          },
        }),
    create: () => isolateAspect(definition, plugin),
  };
}

/** A registry entry that reports a plugin's load errors as execution failures when run. */
function toFailureMetadata(plugin: string, errors: ReadonlyArray<PluginLoadError>): AspectMetadata {
  const id = `plugin:${plugin}` as AspectId;
  const name = `Plugin ${plugin}`;
  return {
    id,
    name,
    description: `Load errors of plugin ${plugin}`,
    value: id,
    category: 'process',
    isPullRequestRelevant: true,
    create: () => ({
      id,
      name,
      isResultCacheable: false,
      run: (): Promise<AspectResult> =>
        Promise.resolve({
          aspectId: id,
          aspectName: name,
          score: 0,
          summary: `Plugin ${plugin} has ${errors.length.toString()} load error(s).`,
          details: errors.map((error) => error.message).join('\n'),
          issues: errors.map((error) => ({
            severity: 'critical' as const,
            message: `Plugin "${plugin}" failed to load: ${error.message}`,
            isExecutionFailure: true,
          })),
        }),
    }),
  };
}

/**
 * Module-cache keys each plugin entry added on its previous load. Deleting them before the next
 * load makes a long-running process (the MCP server, repeated `runAudit` calls) pick up edits
 * to a plugin, while modules that were already loaded before the plugin (the tool itself,
 * shared dependencies) stay cached.
 */
const pluginModuleKeys = new Map<string, ReadonlyArray<string>>();

function requirePlugin(projectRoot: string, specifier: string): unknown {
  // Resolve like Node would from a file in the project root: relative paths against the
  // project, package names from the project's node_modules.
  const projectRequire = createRequire(path.join(projectRoot, 'package.json'));
  const isPath = specifier.startsWith('.') || path.isAbsolute(specifier);
  const entry = projectRequire.resolve(isPath ? path.resolve(projectRoot, specifier) : specifier);
  const moduleCache = projectRequire.cache;
  for (const key of pluginModuleKeys.get(entry) ?? []) {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- evicting the plugin's own modules from Node's cache
    delete moduleCache[key];
  }
  const keysBefore = new Set(Object.keys(moduleCache));
  try {
    return projectRequire(entry);
  } finally {
    pluginModuleKeys.set(
      entry,
      Object.keys(moduleCache).filter((key) => !keysBefore.has(key)),
    );
  }
}

/** Loads one plugin module; returns the plugin object or the reason it is not one. */
function loadPluginModule(
  projectRoot: string,
  specifier: string,
): { readonly plugin?: PluginModule; readonly error?: string } {
  let plugin: PluginModule | undefined;
  try {
    plugin = extractPlugin(requirePlugin(projectRoot, specifier));
  } catch (error: unknown) {
    return { error: errorMessage(error) };
  }
  return plugin === undefined
    ? { error: 'The module does not export a plugin: expected an object with an aspects array.' }
    : { plugin };
}

/**
 * Loads the plugins listed in `.techauditrc.json` `plugins`: relative or absolute paths
 * (resolved from the project root) or npm package names (resolved from the project's
 * `node_modules`). A plugin that cannot be loaded, or an aspect with an invalid shape or a
 * colliding id, never throws: it ends up in `errors` and in a `failures` entry that reports
 * it in the audit, while the plugin's valid aspects still load.
 */
export function loadPluginAspects(
  projectRoot: string,
  specifiers: ReadonlyArray<string>,
): PluginLoadResult {
  // Reserve every built-in id, including the AI-only ones (a truthy service lists them), so a
  // plugin id that is accepted without AI does not start colliding once AI is configured.
  const reservedIds = new Set<string>(getAvailableAspects({}).map((aspect) => aspect.id));
  const aspects: Array<AspectMetadata> = [];
  const failures: Array<AspectMetadata> = [];
  const errors: Array<PluginLoadError> = [];

  for (const specifier of new Set(specifiers)) {
    const pluginErrors: Array<PluginLoadError> = [];
    const { plugin, error } = loadPluginModule(projectRoot, specifier);
    if (error !== undefined) {
      pluginErrors.push({ plugin: specifier, message: error });
    }
    const pluginName = plugin?.name ?? specifier;
    for (const value of plugin?.aspects ?? []) {
      const validation = validateDefinition(value, reservedIds);
      if (validation.definition !== undefined) {
        reservedIds.add(validation.definition.id);
        aspects.push(toMetadata(validation.definition, pluginName));
        continue;
      }
      pluginErrors.push({
        plugin: specifier,
        ...(validation.aspectId === undefined ? {} : { aspectId: validation.aspectId }),
        message: validation.problem,
      });
    }
    if (pluginErrors.length > 0) {
      errors.push(...pluginErrors);
      failures.push(toFailureMetadata(specifier, pluginErrors));
    }
  }

  return { aspects, failures, errors };
}
