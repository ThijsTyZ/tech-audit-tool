import { type AuditConfig, type AuditProfile } from '../types';

const prototypeProfile: AuditConfig = {
  thresholds: {
    overall: 30,
  },
  weights: {
    architecture: 0.5,
    devops: 0.5,
    eslint: 0.5,
    privacy: 0.5,
    process: 0.5,
    quality: 1,
    security: 1,
    typescript: 0.5,
    vibecheck: 1,
  },
  aspects: {
    disabled: ['license-check', 'strict-eslint', 'sonarjs'],
  },
};

const startupProfile: AuditConfig = {
  thresholds: {
    overall: 50,
    critical: {
      security: 40,
    },
  },
  weights: {
    architecture: 1,
    devops: 0.5,
    eslint: 1,
    privacy: 1,
    process: 1,
    quality: 1,
    security: 2,
    typescript: 1,
    vibecheck: 1.5,
  },
};

const productionProfile: AuditConfig = {
  thresholds: {
    overall: 65,
    critical: {
      security: 60,
      quality: 50,
    },
  },
  weights: {
    architecture: 1.5,
    devops: 1,
    eslint: 1,
    privacy: 2,
    process: 1.5,
    quality: 1.5,
    security: 2.5,
    typescript: 1,
    vibecheck: 1.5,
  },
  securityScoreCap: 55,
};

const enterpriseProfile: AuditConfig = {
  thresholds: {
    overall: 75,
    critical: {
      security: 70,
      privacy: 60,
      quality: 60,
      architecture: 50,
    },
  },
  weights: {
    architecture: 2,
    devops: 1.5,
    eslint: 1,
    privacy: 2.5,
    process: 2,
    quality: 1.5,
    security: 3,
    typescript: 1,
    vibecheck: 1.5,
  },
  securityScoreCap: 50,
};

const profileMap: Readonly<Record<AuditProfile, AuditConfig>> = {
  prototype: prototypeProfile,
  startup: startupProfile,
  production: productionProfile,
  enterprise: enterpriseProfile,
};

export function getProfileDefaults(profile: AuditProfile): AuditConfig {
  return profileMap[profile];
}

export function mergeConfigWithProfile(
  userConfig: AuditConfig,
  profile: AuditProfile,
): AuditConfig {
  const defaults = getProfileDefaults(profile);

  const aspects = userConfig.aspects ?? defaults.aspects;
  const ignore = userConfig.ignore ?? defaults.ignore;
  const thresholds = userConfig.thresholds ?? defaults.thresholds;
  const licenses = userConfig.licenses ?? defaults.licenses;
  const weights = userConfig.weights ?? defaults.weights;
  const aspectWeights = userConfig.aspectWeights ?? defaults.aspectWeights;
  const concurrency = userConfig.concurrency ?? defaults.concurrency;
  const aspectTimeoutMs = userConfig.aspectTimeoutMs ?? defaults.aspectTimeoutMs;
  const aiAspectTimeoutMs = userConfig.aiAspectTimeoutMs ?? defaults.aiAspectTimeoutMs;
  const aspectTimeouts = userConfig.aspectTimeouts ?? defaults.aspectTimeouts;
  const securityScoreCap = userConfig.securityScoreCap ?? defaults.securityScoreCap;

  return {
    profile,
    ...(aspects === undefined ? {} : { aspects }),
    ...(ignore === undefined ? {} : { ignore }),
    ...(thresholds === undefined ? {} : { thresholds }),
    ...(licenses === undefined ? {} : { licenses }),
    ...(weights === undefined ? {} : { weights }),
    ...(aspectWeights === undefined ? {} : { aspectWeights }),
    ...(concurrency === undefined ? {} : { concurrency }),
    ...(aspectTimeoutMs === undefined ? {} : { aspectTimeoutMs }),
    ...(aiAspectTimeoutMs === undefined ? {} : { aiAspectTimeoutMs }),
    ...(aspectTimeouts === undefined ? {} : { aspectTimeouts }),
    ...(securityScoreCap === undefined ? {} : { securityScoreCap }),
  };
}
