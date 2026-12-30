// Tests for the bundled dist/index.js. Kept apart from `npm test` because they
// need a fresh `npm run build && npm run package`.
module.exports = {
  ...require('./jest.config'),
  testMatch: ['**/__tests__/dist/**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
}
