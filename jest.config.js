// Jest runs the UI checks: React components rendered in jsdom, with ui/api/devApi.js as the sample backend.
const nextJest = require('next/jest');

module.exports = nextJest({ dir: './ui' })({
  testEnvironment: 'jsdom',
  testMatch: ['<rootDir>/test/ui/**/*.test.js'],
  setupFiles: ['<rootDir>/test/ui/setup.js'],
});
