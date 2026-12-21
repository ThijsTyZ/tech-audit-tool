import { describe, expect, it } from 'vitest';

import { ContainerIacQualityAspect } from './ContainerIacQualityAspect';
import {
  analyzeDockerfile,
  analyzeKubernetesManifest,
  analyzeTerraform,
  isDockerfilePath,
  isUnpinnedImage,
  parseDockerfile,
} from './containerIacRules';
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
      { keyword: 'RUN', arguments: 'apt-get update && apt-get install -y curl', line: 2 },
      { keyword: 'USER', arguments: 'app', line: 5 },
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
        message: 'Kubernetes container "cleanup" uses an unpinned image: busybox',
        line: 17,
      }),
      expect.objectContaining({
        severity: 'high',
        message: 'Kubernetes container "cleanup" runs privileged',
        line: 19,
      }),
      expect.objectContaining({
        message: 'Kubernetes container "cleanup" has no resource limits',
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
      expect.objectContaining({ message: 'Terraform hardcodes a secret in "password"', line: 2 }),
      expect.objectContaining({ severity: 'high', line: 9 }),
      expect.objectContaining({ severity: 'high', line: 17 }),
    ]);
  });

  it('accepts variables, public web ports and open egress', () => {
    expect(analyzeTerraform(cleanTerraform)).toEqual([]);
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
      'Docker build context has no .dockerignore',
      'Terraform hardcodes a secret in "api_key"',
    ]);
    expect(result.issues[0]).toEqual(
      expect.objectContaining({ filePath: 'docker/Dockerfile', line: 1 }),
    );
    expect(result.score).toBe(100 - 5 - 2 - 10);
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
