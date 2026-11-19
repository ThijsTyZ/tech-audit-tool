import { describe, expect, it } from 'vitest';

import { createProjectCommandEnvironment } from './projectCommandEnvironment';

describe('createProjectCommandEnvironment', () => {
  it('keeps what tools need and drops AI keys, platform tokens and webhook URLs', () => {
    const environment = createProjectCommandEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/reviewer',
      CI: 'true',
      LC_ALL: 'C',
      HTTPS_PROXY: 'https://proxy.example.com:8080',
      npm_config_registry: 'https://registry.example.com',
      ANTHROPIC_API_KEY: 'sk-secret',
      OPENAI_API_KEY: 'sk-secret',
      GITHUB_TOKEN: 'ghp-secret',
      GITLAB_TOKEN: 'glpat-secret',
      AZURE_DEVOPS_TOKEN: 'secret',
      SLACK_WEBHOOK_URL: 'https://hooks.example.com/secret',
    });

    expect(environment).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/reviewer',
      CI: 'true',
      LC_ALL: 'C',
      HTTPS_PROXY: 'https://proxy.example.com:8080',
      npm_config_registry: 'https://registry.example.com',
    });
  });

  it('drops credentials that match an allowed prefix', () => {
    const environment = createProjectCommandEnvironment({
      npm_config__authToken: 'secret',
      'npm_config_//registry.example.com/:_authToken': 'secret',
      YARN_NPM_AUTH_TOKEN: 'secret',
      npm_config_key: '-----BEGIN PRIVATE KEY-----',
      'npm_config_//registry.example.com/:key': '-----BEGIN PRIVATE KEY-----',
      npm_config_cert: 'public certificate',
      YARN_ENABLE_SCRIPTS: 'false',
    });

    expect(environment).toEqual({
      YARN_ENABLE_SCRIPTS: 'false',
      npm_config_cert: 'public certificate',
    });
  });

  it('drops URL values with credentials unless listed in TECH_AUDIT_PASS_ENV', () => {
    const environment = createProjectCommandEnvironment({
      HTTPS_PROXY: 'http://reviewer:password@proxy.example:8080',
      npm_config_registry: 'https://user:pass@registry.example.com/',
      HTTP_PROXY: 'http://proxy.example:8080',
      npm_config_cafile: '/etc/ssl/registry.pem',
      'npm_config_@scope:registry': 'https://registry.example.com/@scope/',
    });

    expect(environment).toEqual({
      HTTP_PROXY: 'http://proxy.example:8080',
      npm_config_cafile: '/etc/ssl/registry.pem',
      'npm_config_@scope:registry': 'https://registry.example.com/@scope/',
    });
    expect(
      createProjectCommandEnvironment({
        TECH_AUDIT_PASS_ENV: 'HTTPS_PROXY',
        HTTPS_PROXY: 'http://reviewer:password@proxy.example:8080',
      }),
    ).toEqual({ HTTPS_PROXY: 'http://reviewer:password@proxy.example:8080' });
  });

  it('matches Windows variable names case-insensitively', () => {
    const environment = createProjectCommandEnvironment({
      Path: 'C:/Windows',
      SystemRoot: 'C:',
    });

    expect(environment).toEqual({ Path: 'C:/Windows', SystemRoot: 'C:' });
  });

  it('passes the names listed in TECH_AUDIT_PASS_ENV', () => {
    const environment = createProjectCommandEnvironment({
      TECH_AUDIT_PASS_ENV: 'NPM_TOKEN, CUSTOM_SETTING',
      NPM_TOKEN: 'private-registry',
      CUSTOM_SETTING: 'on',
      GITHUB_TOKEN: 'ghp-secret',
    });

    expect(environment).toEqual({ NPM_TOKEN: 'private-registry', CUSTOM_SETTING: 'on' });
  });
});
