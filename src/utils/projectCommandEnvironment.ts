/**
 * The environment for commands that run in, or on behalf of, the audited project: its tools
 * (ESLint with its configuration, the TypeScript compiler, the package manager) and its
 * dependency installation. That code comes from the checkout under review, so it gets an
 * allowlist of what tools need to work instead of the tool's own environment, which holds AI
 * keys, platform tokens and webhook URLs.
 */

/** Variables passed on by exact name (Windows names are matched case-insensitively). */
const allowedNames: ReadonlySet<string> = new Set([
  'PATH',
  'PATHEXT',
  'HOME',
  'USER',
  'USERNAME',
  'LOGNAME',
  'SHELL',
  'TERM',
  'TZ',
  'LANG',
  'CI',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'HOMEDRIVE',
  'HOMEPATH',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'NODE_OPTIONS',
  'COREPACK_HOME',
  'FORCE_COLOR',
  'NO_COLOR',
]);

/** Prefixes passed on: locale settings and package-manager configuration. */
const allowedPrefixes: ReadonlyArray<string> = ['LC_', 'NPM_CONFIG_', 'YARN_', 'PNPM_'];

/**
 * Never passed on, also when allowed by name or prefix: `npm_config__authToken`, and npm's
 * TLS client key (`npm_config_key`, `npm_config_//registry/:key`), which holds a PEM key.
 */
const secretPatterns: ReadonlyArray<RegExp> = [
  /auth|token|password|passwd|secret|credential|private[_-]?key|api[_-]?key/iu,
  /(?:^|[^a-z])key$/iu,
];

/**
 * A URL with credentials in it (`http://user:password@proxy:8080`, `//user:pass@registry/`):
 * never passed on unless listed in `TECH_AUDIT_PASS_ENV`, whatever the name.
 */
const credentialUrlPattern = /\/\/[^/\s@]+@/u;

/**
 * Extra variable names to pass on, comma-separated. For a private registry whose `.npmrc`
 * reads `${NPM_TOKEN}`, set `TECH_AUDIT_PASS_ENV=NPM_TOKEN` — only for code you trust.
 */
export const passEnvironmentVariable = 'TECH_AUDIT_PASS_ENV';

/** The names listed in `TECH_AUDIT_PASS_ENV`, which are passed on as they are. */
export function explicitlyPassedNames(
  environment: NodeJS.ProcessEnv = process.env,
): ReadonlySet<string> {
  return new Set(
    (environment[passEnvironmentVariable] ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== ''),
  );
}

function isAllowed(name: string, value: string, extraNames: ReadonlySet<string>): boolean {
  if (extraNames.has(name)) return true;
  const upperName = name.toUpperCase();
  const isListed =
    allowedNames.has(upperName) || allowedPrefixes.some((prefix) => upperName.startsWith(prefix));
  return (
    isListed &&
    !secretPatterns.some((pattern) => pattern.test(name)) &&
    !credentialUrlPattern.test(value)
  );
}

/**
 * Returns the allowlisted part of `environment` (default `process.env`), plus the names listed
 * in `TECH_AUDIT_PASS_ENV`.
 */
export function createProjectCommandEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const extraNames = explicitlyPassedNames(environment);
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && isAllowed(name, value, extraNames)) {
      result[name] = value;
    }
  }
  return result;
}
