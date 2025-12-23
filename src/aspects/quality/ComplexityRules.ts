export const complexityRules: Record<string, unknown> = {
  // Cyclomatic Complexity (ESLint Core)
  complexity: ['warn', { max: 10 }],

  // Cognitive Complexity (SonarJS)
  'sonarjs/cognitive-complexity': ['warn', 15],

  // Other Structural Constraints
  'max-depth': ['warn', 4],
  'max-params': ['warn', 4],
  'max-nested-callbacks': ['warn', 3],
  'max-statements': ['warn', 30],
  'max-lines': ['warn', 300],
  'max-lines-per-function': ['warn', 50],
};
