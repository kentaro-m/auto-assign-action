module.exports = {
  clearMocks: true,
  moduleFileExtensions: ['js', 'ts'],
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/__tests__/dist/'],
  testRunner: 'jest-circus/runner',
  // Recent @octokit packages ship only ES modules, so Jest has to compile them.
  transform: {
    '^.+\\.(ts|js)$': ['ts-jest', { tsconfig: '__tests__/tsconfig.jest.json' }],
  },
  transformIgnorePatterns: [
    '/node_modules/(?!(@octokit|before-after-hook|content-type|json-with-bigint|universal-user-agent)/)',
  ],
}
