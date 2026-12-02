#!/bin/bash
# Runs the checks a change has to pass: type-checking, the tests and the build.
# Used by .github/workflows/build.yml and .gitlab-ci.yml, and can be run locally the same way.
# Expects the dependencies to be installed (npm ci). Does not run the live tests, they need a
# Claude login (npm run test:live).
set -euo pipefail
cd "$(dirname "$0")"

echo "== Type-checking"
npm run check

echo "== Tests"
npm test

echo "== Building the UI, the backend and the VS Code extension"
npm run build
