import { describe, expect, it } from 'vitest';

import { ContainerIacQualityAspect } from './ContainerIacQualityAspect';
import { isSecretName, isUnpinnedImage } from './containerIacRules';
import {
  analyzeDockerfile,
  isDockerfilePath,
  parseDockerfile,
  splitWords,
} from './dockerfileRules';
import { analyzeKubernetesManifest } from './kubernetesRules';
import { analyzeTerraform, stripTerraformComments } from './terraformRules';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult } from '../../types';

const aspect = new ContainerIacQualityAspect();

function run(fileContents: Readonly<Record<string, string>>): Promise<AspectResult> {
  return aspect.run(createFakeAuditContext({ fileContents }));
}

function messages(findings: ReadonlyArray<{ readonly message: string }>): ReadonlyArray<string> {
  return findings.map((finding) => finding.message);
}

const cleanDockerfile = `# syntax=docker/dockerfile:1
FROM node:22.11-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22.11-alpine@sha256:4f3a
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
USER node
HEALTHCHECK CMD wget -qO- http://localhost:3000/health || exit 1
CMD ["node", "dist/server.js"]
`;

const cleanDeployment = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  template:
    spec:
      initContainers:
        - name: migrate
          image: registry.example.com:5000/api:1.4.2
      containers:
        - name: api
          image: registry.example.com:5000/api:1.4.2
          resources:
            limits:
              memory: 512Mi
            requests:
              cpu: 100m
`;

const cleanTerraform = `variable "db_password" {
  type      = string
  sensitive = true
}

resource "aws_db_instance" "main" {
  password = var.db_password
  username = "app"
}

resource "aws_security_group" "web" {
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}
`;

describe('isDockerfilePath', () => {
  it('recognizes Dockerfile names and nothing else', () => {
    expect(isDockerfilePath('Dockerfile')).toBe(true);
    expect(isDockerfilePath('docker/Dockerfile.prod')).toBe(true);
    expect(isDockerfilePath('api.dockerfile')).toBe(true);
    expect(isDockerfilePath('docs/dockerfiles.md')).toBe(false);
  });
});

describe('isUnpinnedImage', () => {
  it('requires a tag other than latest, or a digest', () => {
    expect(isUnpinnedImage('node')).toBe(true);
    expect(isUnpinnedImage('node:latest')).toBe(true);
    expect(isUnpinnedImage('registry:5000/app')).toBe(true);
    expect(isUnpinnedImage('registry:5000/app:1.2')).toBe(false);
    expect(isUnpinnedImage('node@sha256:abc')).toBe(false);
  });
});

describe('parseDockerfile', () => {
  it('joins continuation lines and skips comments', () => {
    expect(
      parseDockerfile(
        '# c\nRUN apt-get update \\\n  # note\n  && apt-get install -y curl\nUSER app\n',
      ),
    ).toEqual([
      expect.objectContaining({
        keyword: 'RUN',
        arguments: 'apt-get update && apt-get install -y curl',
        line: 2,
      }),
      expect.objectContaining({ keyword: 'USER', arguments: 'app', line: 5 }),
    ]);
  });
});

describe('analyzeDockerfile', () => {
  it('flags unpinned base images, secrets, a root final stage and a missing HEALTHCHECK', () => {
    const dockerfile = `FROM node AS build
ARG NPM_TOKEN
RUN npm ci
USER node

FROM node:latest
ENV API_KEY=abc123 NODE_ENV=production
COPY --from=build /app /app
CMD ["node", "server.js"]
`;
    expect(analyzeDockerfile(dockerfile)).toEqual([
      expect.objectContaining({ message: 'Dockerfile base image is not pinned: node', line: 1 }),
      expect.objectContaining({
        message: 'Dockerfile base image is not pinned: node:latest',
        line: 6,
      }),
      expect.objectContaining({
        severity: 'medium',
        message: 'Dockerfile passes a secret through ARG NPM_TOKEN',
        line: 2,
      }),
      expect.objectContaining({
        severity: 'high',
        message: 'Dockerfile hardcodes a secret in ENV API_KEY',
        line: 7,
      }),
      expect.objectContaining({ message: 'Dockerfile final stage runs as root', line: 6 }),
      expect.objectContaining({ message: 'Dockerfile has no HEALTHCHECK' }),
    ]);
  });

  it('accepts a pinned, non-root multi-stage build with a health check', () => {
    expect(analyzeDockerfile(cleanDockerfile)).toEqual([]);
  });

  it('skips stage references, scratch, build-argument images and credential file paths', () => {
    const dockerfile = `ARG BASE=node:22
FROM \${BASE} AS build
FROM scratch
COPY --from=build /app /app
FROM build
ENV TOKEN_FILE=/run/secrets/token
USER 1000
HEALTHCHECK NONE
`;
    expect(analyzeDockerfile(dockerfile)).toEqual([]);
  });

  it('reports an explicit USER root at the end of the final stage', () => {
    const findings = analyzeDockerfile('FROM node:22\nUSER app\nUSER root\nHEALTHCHECK NONE\n');
    expect(findings).toEqual([
      expect.objectContaining({ message: 'Dockerfile final stage runs as root', line: 3 }),
    ]);
  });
});

describe('analyzeKubernetesManifest', () => {
  it('flags unpinned images, privileged containers and missing limits', () => {
    const manifest = `apiVersion: v1
kind: Service
metadata:
  name: api
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: cleanup
spec:
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - name: cleanup
              image: busybox
              securityContext:
                privileged: true
`;
    expect(analyzeKubernetesManifest(manifest)).toEqual([
      expect.objectContaining({
        message:
          'Kubernetes container "cleanup" in "CronJob/cleanup" uses an unpinned image: busybox',
        line: 17,
      }),
      expect.objectContaining({
        severity: 'high',
        message: 'Kubernetes container "cleanup" in "CronJob/cleanup" runs privileged',
        line: 19,
      }),
      expect.objectContaining({
        message: 'Kubernetes container "cleanup" in "CronJob/cleanup" has no resource limits',
        line: 16,
      }),
    ]);
  });

  it('accepts pinned, limited containers and does not require limits on init containers', () => {
    expect(analyzeKubernetesManifest(cleanDeployment)).toEqual([]);
  });

  it('ignores YAML it cannot parse', () => {
    expect(analyzeKubernetesManifest('apiVersion: v1\nkind: Pod\nspec: [\n')).toEqual([]);
  });
});

describe('analyzeTerraform', () => {
  it('flags hardcoded secrets and ingress open to the internet', () => {
    const terraform = `resource "aws_db_instance" "main" {
  password = "hunter2"
}

resource "aws_security_group" "db" {
  ingress {
    from_port   = 5432
    to_port     = 5432
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group_rule" "ssh" {
  type             = "ingress"
  from_port        = 22
  to_port          = 22
  ipv6_cidr_blocks = ["::/0"]
}
`;
    expect(analyzeTerraform(terraform)).toEqual([
      expect.objectContaining({
        message: 'Terraform hardcodes a secret in "password" of aws_db_instance.main',
        line: 2,
      }),
      expect.objectContaining({ severity: 'high', line: 9 }),
      expect.objectContaining({ severity: 'high', line: 17 }),
    ]);
  });

  it('accepts variables, public web ports and open egress', () => {
    expect(analyzeTerraform(cleanTerraform)).toEqual([]);
  });
});

describe('first review follow-ups', () => {
  it('matches credential names by component', () => {
    expect(isSecretName('NPM_TOKEN')).toBe(true);
    expect(isSecretName('access_key')).toBe(true);
    expect(isSecretName('apiKey')).toBe(true);
    expect(isSecretName('TOKENIZERS_PARALLELISM')).toBe(false);
    expect(isSecretName('secret_id')).toBe(false);
    expect(isSecretName('TOKEN_FILE')).toBe(false);
  });

  it('does not take per-Dockerfile ignore files for Dockerfiles', () => {
    expect(isDockerfilePath('Dockerfile.dockerignore')).toBe(false);
    expect(isDockerfilePath('docker/Dockerfile.prod.dockerignore')).toBe(false);
  });

  it('reads legacy ENV values and every ARG name', () => {
    const findings = analyzeDockerfile(
      'FROM node:22\nENV DB_PASSWORD abc=def\nENV COMMENT token=example\nARG CACHE_DIR GITHUB_TOKEN\nUSER node\nHEALTHCHECK NONE\n',
    );
    expect(findings).toEqual([
      expect.objectContaining({
        severity: 'high',
        message: 'Dockerfile hardcodes a secret in ENV DB_PASSWORD',
      }),
      expect.objectContaining({ message: 'Dockerfile passes a secret through ARG GITHUB_TOKEN' }),
    ]);
  });

  it('reports a secret or image on the physical line of a continued instruction', () => {
    const findings = analyzeDockerfile(
      'FROM --platform=linux/amd64 \\\n  node\nENV NODE_ENV=production \\\n  API_TOKEN=abc\nUSER node\nHEALTHCHECK NONE\n',
    );
    expect(findings).toEqual([
      expect.objectContaining({ message: 'Dockerfile base image is not pinned: node', line: 2 }),
      expect.objectContaining({
        message: 'Dockerfile hardcodes a secret in ENV API_TOKEN',
        line: 4,
      }),
    ]);
  });

  it('reports a final stage without any USER', () => {
    expect(messages(analyzeDockerfile('FROM node:22\nHEALTHCHECK NONE\n'))).toEqual([
      'Dockerfile final stage runs as root',
    ]);
  });

  it('resolves USER and HEALTHCHECK through the final stage parent chain', () => {
    const inherits = 'FROM node:22 AS base\nUSER node\nHEALTHCHECK NONE\nFROM base\nCMD ["node"]\n';
    const unrelated =
      'FROM node:22 AS build\nUSER node\nHEALTHCHECK NONE\nFROM node:22-slim\nUSER node\n';
    expect(analyzeDockerfile(inherits)).toEqual([]);
    expect(messages(analyzeDockerfile(unrelated))).toEqual(['Dockerfile has no HEALTHCHECK']);
  });

  it('resolves YAML aliases before checking containers', () => {
    const manifest = `apiVersion: v1
kind: Pod
metadata:
  name: api
x-limits: &limits
  limits:
    memory: 256Mi
spec:
  containers:
    - name: api
      image: api:1.0.0
      resources: *limits
`;
    expect(analyzeKubernetesManifest(manifest)).toEqual([]);
  });

  it('ignores Terraform comments but keeps line numbers', () => {
    expect(stripTerraformComments('a = 1 # x\n/* p = "q"\n */ b = "#not"\n')).toBe(
      'a = 1 \n          \n    b = "#not"\n',
    );
    const terraform = `resource "aws_security_group" "db" {
  ingress {
    from_port = 5432
    to_port   = 5432
    # cidr_blocks = ["0.0.0.0/0"]
    cidr_blocks = ["10.0.0.0/8"]
  }
}
/* password = "old" */
`;
    expect(analyzeTerraform(terraform)).toEqual([]);
  });

  it('finds world-open addresses in multi-line CIDR lists', () => {
    const terraform = `resource "aws_security_group" "ssh" {
  ingress {
    from_port = 22
    to_port   = 22
    protocol  = "tcp"
    cidr_blocks = [
      "10.0.0.0/8",
      "0.0.0.0/0",
    ]
  }
}
`;
    expect(analyzeTerraform(terraform)).toEqual([expect.objectContaining({ line: 8 })]);
  });

  it('exempts only literal single web ports over TCP', () => {
    const ingress = (body: string): string =>
      `resource "aws_security_group" "web" {\n  ingress {\n${body}\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n`;
    expect(
      analyzeTerraform(ingress('    from_port = 443\n    to_port = 443\n    protocol = "tcp"')),
    ).toEqual([]);
    expect(
      analyzeTerraform(ingress('    from_port = 443\n    to_port = 443\n    protocol = "-1"')),
    ).toHaveLength(1);
    expect(analyzeTerraform(ingress('    from_port = 443\n    protocol = "tcp"'))).toHaveLength(1);
    expect(
      analyzeTerraform(ingress('    from_port = 443\n    to_port = 443 + 1\n    protocol = "tcp"')),
    ).toHaveLength(1);
  });

  it('does not treat secret lookups or token validity units as credentials', () => {
    const terraform = `data "aws_secretsmanager_secret_version" "db" {
  secret_id = "prod/db"
}

resource "aws_cognito_user_pool_client" "app" {
  token_validity_units {
    access_token = "hours"
  }
}
`;
    expect(analyzeTerraform(terraform)).toEqual([]);
  });
});

/** A fake `git` that answers `git show` with `head` for Dockerfiles and `other` otherwise. */
function gitShow(
  dockerfile: string,
  other: string,
): (command: string, commandArguments: ReadonlyArray<string>) => string {
  return (_command, commandArguments) => {
    if (commandArguments[0] !== 'show') return '';
    return commandArguments.join(' ').includes('Dockerfile') ? dockerfile : other;
  };
}

describe('ContainerIacQualityAspect in PR mode', () => {
  const dockerfile = 'FROM node:22\nUSER node\nHEALTHCHECK NONE\n';

  it('checks only changed files', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { Dockerfile: dockerfile, 'infra/main.tf': 'x {\n  password = "p"\n}\n' },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/src/index.ts']),
        },
      }),
    );

    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.summary).toBe('No container or IaC changes in this PR.');
  });

  it('checks a Dockerfile whose .dockerignore the PR deleted, and marks the new finding', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { Dockerfile: dockerfile },
        commands: gitShow(dockerfile, 'node_modules\n'),
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/.dockerignore']),
          getPullRequestDiffBase: () =>
            Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
        },
      }),
    );

    expect(result.issues).toEqual([
      expect.objectContaining({
        message: 'Docker build context has no .dockerignore',
        isIntroducedByChange: true,
      }),
    ]);
  });

  it('keeps findings the base already had unmarked', async () => {
    const weak = 'FROM node\nUSER node\nHEALTHCHECK NONE\n';
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { Dockerfile: `${weak}EXPOSE 3000\n`, '.dockerignore': '.git\n' },
        commands: gitShow(weak, '.git\n'),
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/Dockerfile']),
          getPullRequestDiffBase: () =>
            Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
        },
      }),
    );

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.isIntroducedByChange).toBeUndefined();
  });
});

describe('second review follow-ups', () => {
  it('treats credential policy and configuration names as non-secrets', () => {
    expect(isSecretName('TOKEN_TTL')).toBe(false);
    expect(isSecretName('PASSWORD_MIN_LENGTH')).toBe(false);
    expect(isSecretName('auth_token_update_strategy')).toBe(false);
    expect(isSecretName('DB_PASSWORD_PROD')).toBe(true);
  });

  it('skips heredoc bodies when reading Dockerfile instructions', () => {
    const dockerfile =
      'FROM node:22\nCOPY <<EOF /tmp/query.sql\nSELECT * FROM users\nEOF\nUSER node\nHEALTHCHECK NONE\n';
    expect(analyzeDockerfile(dockerfile)).toEqual([]);
    expect(parseDockerfile(dockerfile).map((instruction) => instruction.keyword)).toEqual([
      'FROM',
      'COPY',
      'USER',
      'HEALTHCHECK',
    ]);
  });

  it('locates an assignment by its whole name, not a longer name containing it', () => {
    const findings = analyzeDockerfile(
      'FROM node:22\nENV API_TOKEN_FILE=/run/token \\\n  API_TOKEN=secret\nUSER node\nHEALTHCHECK NONE\n',
    );
    expect(findings).toEqual([
      expect.objectContaining({
        message: 'Dockerfile hardcodes a secret in ENV API_TOKEN',
        line: 3,
      }),
    ]);
  });

  it('does not split escaped or quoted values into extra assignments', () => {
    expect(splitWords(String.raw`HELP="a \"B=c\"" X='y z'`)).toEqual([
      String.raw`HELP="a \"B=c\""`,
      "X='y z'",
    ]);
    const dockerfile = String.raw`FROM node:22
ENV HELP_TEXT="example: \"API_TOKEN=placeholder\""
USER node
HEALTHCHECK NONE
`;
    expect(analyzeDockerfile(dockerfile)).toEqual([]);
  });

  it('checks manifests with template text in values, but not Helm chart templates', async () => {
    const manifest = `apiVersion: v1
kind: Pod
metadata:
  name: api
  annotations:
    vault.hashicorp.com/agent-inject-template-db: |
      {{- with secret "database/creds/app" -}}{{ .Data.password }}{{- end }}
spec:
  containers:
    - name: api
      image: api:1.0.0
      securityContext:
        privileged: true
      resources:
        limits:
          memory: 128Mi
`;
    const plain = await run({ 'k8s/pod.yaml': manifest });
    const chart = await run({ 'chart/templates/pod.yaml': manifest });

    expect(plain.issues).toEqual([
      expect.objectContaining({
        message: 'Kubernetes container "api" in "Pod/api" runs privileged',
      }),
    ]);
    expect(chart.issues).toEqual([]);
  });

  it('requires complete Terraform literals for secrets, protocols and rule types', () => {
    const terraform = String.raw`resource "aws_secretsmanager_secret_version" "db" {
  secret_string = "{\"password\":\"${'$'}{var.password}\"}"
}

resource "aws_db_instance" "main" {
  password = "prod" == var.env ? var.prod_password : var.dev_password
}

resource "aws_security_group" "web" {
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp" == "udp" ? "tcp" : "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group_rule" "out" {
  type        = "ingress" == "x" ? "ingress" : "egress"
  from_port   = 22
  to_port     = 22
  cidr_blocks = ["0.0.0.0/0"]
}
`;
    expect(analyzeTerraform(terraform)).toEqual([
      expect.objectContaining({
        message:
          'Terraform security group aws_security_group.web allows ingress from anywhere (0.0.0.0/0)',
      }),
    ]);
  });

  it('ignores braces inside Terraform strings when finding the enclosing block', () => {
    const terraform = `resource "aws_security_group" "ssh" {
  ingress {
    description = "Allow }"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}
`;
    expect(analyzeTerraform(terraform)).toEqual([expect.objectContaining({ line: 7 })]);
  });
});

describe('ContainerIacQualityAspect review follow-ups in PR mode', () => {
  const dockerfile = 'FROM node:22\nUSER node\nHEALTHCHECK NONE\n';

  it('counts an empty .dockerignore at the base as present', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { Dockerfile: dockerfile },
        commands: gitShow(dockerfile, ''),
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/.dockerignore']),
          getPullRequestDiffBase: () =>
            Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
        },
      }),
    );

    expect(result.issues).toEqual([expect.objectContaining({ isIntroducedByChange: true })]);
  });

  it('counts an empty staged .dockerignore as present', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { Dockerfile: dockerfile },
        commands: (_command, commandArguments) =>
          commandArguments[0] === 'ls-files' ? '.dockerignore\n' : '',
      }),
    );

    expect(result.issues).toEqual([]);
  });

  it('compares staged changes with HEAD when there is no diff base', async () => {
    const base =
      'resource "aws_security_group" "db" {\n  ingress {\n    from_port = 443\n    to_port = 443\n    protocol = "tcp"\n    cidr_blocks = ["0.0.0.0/0"]\n  }\n}\n';
    const commands: Array<string> = [];
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { 'infra/main.tf': base.replaceAll('443', '5432') },
        commands: (_command, commandArguments) => {
          commands.push(commandArguments.join(' '));
          return commandArguments[0] === 'show' ? base : '';
        },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/infra/main.tf']),
        },
      }),
    );

    expect(commands).toContain('show HEAD:./infra/main.tf');
    expect(result.issues).toEqual([expect.objectContaining({ isIntroducedByChange: true })]);
  });

  it('compares a renamed file with its pre-rename path', async () => {
    const weak = 'FROM node\nUSER node\nHEALTHCHECK NONE\n';
    const shown: Array<string> = [];
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { 'docker/Dockerfile': weak, '.dockerignore': '.git\n' },
        commands: (_command, commandArguments) => {
          shown.push(commandArguments.join(' '));
          return commandArguments[1] === 'abc:./Dockerfile' ? weak : { exitCode: 128 };
        },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/docker/Dockerfile']),
          getDiff: () =>
            Promise.resolve(
              'diff --git a/Dockerfile b/docker/Dockerfile\nsimilarity index 100%\nrename from Dockerfile\nrename to docker/Dockerfile\n',
            ),
          getPullRequestDiffBase: () =>
            Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
        },
      }),
    );

    expect(shown).toContain('show abc:./Dockerfile');
    expect(result.issues).toEqual([
      expect.objectContaining({ message: 'Dockerfile base image is not pinned: node' }),
    ]);
    expect(result.issues[0]?.isIntroducedByChange).toBeUndefined();
  });

  it('tells containers of different workloads apart when comparing with the base', async () => {
    const workload = (name: string, hasLimits: boolean): string =>
      `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: app:1.0.0\n${hasLimits ? '          resources:\n            limits:\n              memory: 1Gi\n' : ''}`;
    const base = `${workload('a', false)}---\n${workload('b', true)}`;
    const head = `${workload('a', true)}---\n${workload('b', false)}`;
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: { 'k8s/apps.yaml': head },
        commands: (_command, commandArguments) => (commandArguments[0] === 'show' ? base : ''),
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/k8s/apps.yaml']),
        },
      }),
    );

    expect(result.issues).toEqual([
      expect.objectContaining({
        message: 'Kubernetes container "app" in "Deployment/b" has no resource limits',
        isIntroducedByChange: true,
      }),
    ]);
  });

  it('is not cached, since .dockerignore files can lie outside the audited files', () => {
    expect(aspect.isResultCacheable).toBe(false);
  });
});

describe('ContainerIacQualityAspect', () => {
  it('reports clean when the project has no container or IaC files', async () => {
    const result = await run({ 'src/index.ts': 'export {};\n' });

    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
    expect(result.summary).toBe('No Dockerfiles, Kubernetes manifests or Terraform files found.');
  });

  it('accepts clean files with a .dockerignore', async () => {
    const result = await run({
      Dockerfile: cleanDockerfile,
      '.dockerignore': 'node_modules\n',
      'k8s/deployment.yaml': cleanDeployment,
      'infra/main.tf': cleanTerraform,
      '.github/workflows/ci.yml': 'name: ci\non: push\n',
    });

    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.details).toContain(
      '1 Dockerfile(s), 1 Kubernetes manifest(s) and 1 Terraform file(s)',
    );
  });

  it('reports findings per file with project-relative paths and lowers the score', async () => {
    const result = await run({
      'docker/Dockerfile': 'FROM node\nHEALTHCHECK NONE\n',
      'infra/main.tf': 'resource "x" "y" {\n  api_key = "secret-value"\n}\n',
      'chart/templates/deployment.yaml': 'apiVersion: v1\nkind: Pod\nimage: {{ .Values.image }}\n',
    });

    expect(messages(result.issues)).toEqual([
      'Dockerfile base image is not pinned: node',
      'Dockerfile final stage runs as root',
      'Docker build context has no .dockerignore',
      'Terraform hardcodes a secret in "api_key" of x.y',
    ]);
    expect(result.issues[0]).toEqual(
      expect.objectContaining({ filePath: 'docker/Dockerfile', line: 1 }),
    );
    expect(result.score).toBe(100 - 5 - 5 - 2 - 10);
  });

  it('accepts a .dockerignore next to the Dockerfile or one named after it', async () => {
    const nested = await run({
      'docker/Dockerfile': cleanDockerfile,
      'docker/.dockerignore': '.git\n',
    });
    const named = await run({
      'api.Dockerfile': cleanDockerfile,
      'api.Dockerfile.dockerignore': '.git\n',
    });

    expect(nested.issues).toEqual([]);
    expect(named.issues).toEqual([]);
  });
});

describe('third review follow-ups', () => {
  it('only reads complete unquoted heredoc words of RUN, COPY or ADD as heredocs', () => {
    const dockerfile = [
      'FROM node:22',
      'ENV NOTE="<<EOF"',
      'RUN echo "<<EOF"',
      'RUN ["sh", "-c", "<<EOF"]',
      'RUN cat <<EOF',
      'ENV DB_PASSWORD=hunter2',
    ].join('\n');
    expect(parseDockerfile(dockerfile).map((instruction) => instruction.keyword)).toEqual([
      'FROM',
      'ENV',
      'RUN',
      'RUN',
      'RUN',
      'ENV',
    ]);
    expect(analyzeDockerfile(dockerfile).map((finding) => finding.message)).toContain(
      'Dockerfile hardcodes a secret in ENV DB_PASSWORD',
    );
  });

  it('reports hardcoded Terraform credentials with escapes but not interpolations', () => {
    const terraform = String.raw`resource "aws_db_instance" "main" {
  password = "pa\\ss\"word"
  master_password = "${'$$'}{literal}"
  db_password = "${'$'}{var.password}"
  admin_password = "%{if true}x%{endif}"
}
`;
    expect(analyzeTerraform(terraform).map((finding) => finding.line)).toEqual([2, 3]);
  });
});
