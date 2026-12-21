import { type Document, LineCounter, parseAllDocuments } from 'yaml';

import { type IacFinding, isUnpinnedImage } from './containerIacRules';

/** Where the pod spec sits for each workload kind. */
const podSpecPaths: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ['pod', ['spec']],
  ['deployment', ['spec', 'template', 'spec']],
  ['statefulset', ['spec', 'template', 'spec']],
  ['daemonset', ['spec', 'template', 'spec']],
  ['replicaset', ['spec', 'template', 'spec']],
  ['replicationcontroller', ['spec', 'template', 'spec']],
  ['job', ['spec', 'template', 'spec']],
  ['cronjob', ['spec', 'jobTemplate', 'spec', 'template', 'spec']],
]);

/**
 * Whether a YAML file looks like a Kubernetes manifest and not an unrendered Helm template. A
 * template lives in a chart's `templates/` directory; `{{` elsewhere is template text inside a
 * value (such as a Vault Agent annotation) and does not exclude the manifest.
 */
export function looksLikeKubernetesManifest(relativePath: string, content: string): boolean {
  const isHelmTemplate =
    relativePath.toLowerCase().split('/').includes('templates') && content.includes('{{');
  return !isHelmTemplate && /^apiVersion:/mu.test(content) && /^kind:/mu.test(content);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value at `path` in plain data, or undefined when a step is missing. */
function valueAt(root: unknown, path: ReadonlyArray<string | number>): unknown {
  let current = root;
  for (const step of path) {
    if (typeof step === 'number') {
      current = Array.isArray(current) ? (current as ReadonlyArray<unknown>)[step] : undefined;
    } else {
      current = isRecord(current) ? current[step] : undefined;
    }
  }
  return current;
}

/**
 * The 1-based line of the node at `path`, else of the nearest ancestor the syntax tree holds
 * (a path through an alias ends at the alias).
 */
function lineOf(
  document: Document,
  lineCounter: LineCounter,
  path: ReadonlyArray<string | number>,
): number | undefined {
  for (let length = path.length; length >= 0; length -= 1) {
    const node: unknown = document.getIn(path.slice(0, length), true);
    if (isRecord(node) && Array.isArray(node['range'])) {
      const [start] = node['range'] as ReadonlyArray<number>;
      if (start !== undefined) return lineCounter.linePos(start).line;
    }
  }
  return undefined;
}

function analyzeContainer(
  container: Readonly<Record<string, unknown>>,
  workload: string,
  locate: (path: ReadonlyArray<string>) => number | undefined,
  isInitContainer: boolean,
): Array<IacFinding> {
  const findings: Array<IacFinding> = [];
  const containerName = typeof container['name'] === 'string' ? container['name'] : 'unnamed';
  // The workload makes the message identify the container across a multi-document file.
  const name = `${containerName}" in "${workload}`;
  const image = container['image'];
  // A templated image is chosen at deploy time and has no tag to check here.
  if (typeof image === 'string' && !image.includes('{{') && isUnpinnedImage(image)) {
    findings.push({
      severity: 'medium',
      message: `Kubernetes container "${name}" uses an unpinned image: ${image}`,
      line: locate(['image']),
      recommendation:
        'Use a fixed version tag or digest so every node runs the same image and rollbacks are possible.',
    });
  }
  if (valueAt(container, ['securityContext', 'privileged']) === true) {
    findings.push({
      severity: 'high',
      message: `Kubernetes container "${name}" runs privileged`,
      line: locate(['securityContext', 'privileged']),
      recommendation:
        'Drop `privileged: true`; grant only the specific capabilities the container needs.',
    });
  }
  const limits = valueAt(container, ['resources', 'limits']);
  if (!isInitContainer && !(isRecord(limits) && Object.keys(limits).length > 0)) {
    findings.push({
      severity: 'medium',
      message: `Kubernetes container "${name}" has no resource limits`,
      line: locate([]),
      recommendation:
        'Set `resources.limits` (at least memory) and requests so one container cannot starve the node.',
    });
  }
  return findings;
}

/**
 * Findings for every workload in a (multi-document) Kubernetes manifest. Values are read
 * with aliases resolved; lines come from the syntax tree.
 */
export function analyzeKubernetesManifest(content: string): ReadonlyArray<IacFinding> {
  const lineCounter = new LineCounter();
  let parsed: ReturnType<typeof parseAllDocuments>;
  try {
    parsed = parseAllDocuments(content, { lineCounter });
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const documents: ReadonlyArray<Document> = parsed;
  const findings: Array<IacFinding> = [];
  for (const document of documents) {
    if (document.errors.length > 0) continue;
    let data: unknown;
    try {
      data = document.toJS();
    } catch {
      continue;
    }
    const kind = valueAt(data, ['kind']);
    const podSpecPath = typeof kind === 'string' ? podSpecPaths.get(kind.toLowerCase()) : undefined;
    if (podSpecPath === undefined || typeof kind !== 'string') continue;
    const workloadName = valueAt(data, ['metadata', 'name']);
    const workload = `${kind}/${typeof workloadName === 'string' ? workloadName : 'unnamed'}`;
    for (const listName of ['containers', 'initContainers']) {
      const listPath = [...podSpecPath, listName];
      const list = valueAt(data, listPath);
      if (!Array.isArray(list)) continue;
      for (const [index, container] of (list as ReadonlyArray<unknown>).entries()) {
        if (!isRecord(container)) continue;
        const locate = (path: ReadonlyArray<string>): number | undefined =>
          lineOf(document, lineCounter, [...listPath, index, ...path]);
        findings.push(
          ...analyzeContainer(container, workload, locate, listName === 'initContainers'),
        );
      }
    }
  }
  return findings;
}
