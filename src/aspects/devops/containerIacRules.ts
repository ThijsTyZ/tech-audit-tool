import { type Severity } from '../../types';

/** One problem found in a Dockerfile, Kubernetes manifest or Terraform file. */
export interface IacFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line, when the problem sits on one. */
  readonly line?: number | undefined;
  readonly recommendation: string;
}

/** Name components that hold a credential on their own, such as `DB_PASSWORD`. */
const secretWords = new Set([
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'credential',
  'credentials',
  'apikey',
  'accesskey',
  'privatekey',
]);

/** Word pairs that name a credential, such as `api_key` or `accessKey`. */
const secretWordPairs = new Set(['api key', 'access key', 'private key', 'secret key']);

/** Last components that point at a credential rather than hold one, such as `TOKEN_FILE`. */
const referenceWords = new Set([
  'file',
  'path',
  'dir',
  'url',
  'endpoint',
  'name',
  'id',
  'arn',
  'ref',
  'version',
]);

/**
 * Components that make a credential-named setting a policy or configuration value, such as
 * `TOKEN_TTL`, `PASSWORD_MIN_LENGTH` or `auth_token_update_strategy`.
 */
const configurationWords = new Set([
  'ttl',
  'length',
  'min',
  'max',
  'minimum',
  'maximum',
  'strategy',
  'policy',
  'expiry',
  'expiration',
  'expires',
  'lifetime',
  'validity',
  'rotation',
  'timeout',
  'enabled',
  'enable',
  'disabled',
  'required',
  'type',
  'size',
  'count',
  'mode',
  'format',
  'units',
  'duration',
  'age',
  'seconds',
  'minutes',
  'hours',
  'days',
  'parallelism',
]);

/** The lower-case words of a setting name: `apiKey`, `API_KEY` and `api-key` give api, key. */
function nameWords(name: string): ReadonlyArray<string> {
  return name
    .replaceAll(/(?<lower>[a-z\d])(?<upper>[A-Z])/gu, '$<lower> $<upper>')
    .toLowerCase()
    .split(/[^a-z\d]+/u)
    .filter((word) => word !== '');
}

/**
 * Whether a setting name holds a credential, matched by whole name components so that
 * `NPM_TOKEN`, `access_key` and `DB_PASSWORD_PROD` count but `TOKENIZERS_PARALLELISM`,
 * `secret_id` and `TOKEN_TTL` do not.
 */
export function isSecretName(name: string): boolean {
  const words = nameWords(name);
  if (referenceWords.has(words.at(-1) ?? '')) return false;
  if (words.some((word) => configurationWords.has(word))) return false;
  if (words.some((word) => secretWords.has(word))) return true;
  return words.some((word, index) => secretWordPairs.has(`${word} ${words[index + 1] ?? ''}`));
}

/**
 * Whether an image reference carries no tag or digest, or the moving `latest` tag. A port in
 * the registry host (`registry:5000/app`) is not a tag.
 */
export function isUnpinnedImage(image: string): boolean {
  if (image.includes('@')) return false;
  const lastSegment = image.split('/').at(-1) ?? image;
  const tagIndex = lastSegment.lastIndexOf(':');
  if (tagIndex === -1) return true;
  return lastSegment.slice(tagIndex + 1).toLowerCase() === 'latest';
}
