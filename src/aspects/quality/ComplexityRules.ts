export const complexityRules: Record<string, unknown> = {
  // Cyclomatic Complexity (ESLint Core)
  // Cyclomatic Complexity (ESLint Core)
  complexity: ['warn', { max: 15 }],

  // Cognitive Complexity (SonarJS)
  'sonarjs/cognitive-complexity': ['warn', 20],

  // Other Structural Constraints
  'max-depth': ['warn', 4],
  'max-params': ['warn', 4],
  'max-nested-callbacks': ['warn', 3],
  'max-statements': ['warn', 50],
  'max-lines': ['warn', 500],
  'max-lines-per-function': ['warn', 100],
};
