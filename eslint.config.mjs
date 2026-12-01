import globals from 'globals';

/**
 * Checks one thing: that every name the code uses is defined. A name left behind by a removed
 * function, or a missing import, fails here rather than when the line first runs.
 */
export default [
  { ignores: ['dist/', 'node_modules/'] },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: { 'no-undef': 'error' },
  },
];
