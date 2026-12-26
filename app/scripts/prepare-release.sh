#!/usr/bin/env bash
# Executado pelo semantic-release antes da tag. As alterações ficam no runner.
set -euo pipefail

unset GITHUB_TOKEN GH_TOKEN
version=${1:?Missing release version}
npm version --no-git-tag-version --allow-same-version "$version"
node scripts/sync-manifest-version.mjs "$version"
npm run build
npm run package
test -s "debug-buddy-$version.zip"

# As imagens devem mostrar a versão que será enviada à loja.
if [[ "$(uname -s)" == Linux ]]; then
	npx playwright install --with-deps chromium
	xvfb-run --auto-servernum npm run e2e -- --grep @release --forbid-only
else
	npm run e2e -- --grep @release --forbid-only
fi
