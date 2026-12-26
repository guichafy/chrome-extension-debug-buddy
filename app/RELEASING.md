# Releasing Debug Buddy

This doc describes how a new version of Debug Buddy reaches the Chrome Web Store. Tools involved: **semantic-release** (automatic versioning, release notes and GitHub Releases for qualifying changes on `main`), **chrome-webstore-upload-cli** (ZIP upload via the CWS API), and a custom **`lint:ext`** validator (Chrome MV3 manifest sanity check).

## Release contract

1. Merge a Conventional Commit through a [green PR](../docs/ci.md). The protected `main` branch has no bypass actors.
2. On a release-worthy change, semantic-release tags the integrated commit and publishes release notes, screenshots and `debug-buddy-x.y.z.zip` on GitHub. The runner stamps the version into the extension before building. Source files on `main` retain their development version.
3. The same workflow uploads the ZIP as a draft to the Chrome Web Store. Use **Publish to Chrome Web Store** to retry an upload from a GitHub Release.
4. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) and submit the draft for review.

## Step-by-step

### 1. Conventional Commits → automatic release

Every commit on `main` must follow [Conventional Commits](https://www.conventionalcommits.org/). Husky's `commit-msg` hook enforces this locally. If you squash-merge a PR, edit the squashed commit message to follow the convention before merging.

semantic-release decides whether to release based on the commits since the last `vx.y.z` tag. Mapping (configured in `app/.releaserc.json`):

| Commit type | Bump |
|---|---|
| `fix:`, `perf:`, `refactor:`, `revert:` | patch (`0.0.1` → `0.0.2`) |
| `feat:` | minor (`0.0.1` → `0.1.0`) |
| `feat!:` or `BREAKING CHANGE:` footer | major (`0.0.1` → `1.0.0`) |
| `docs:`, `style:`, `test:`, `build:`, `ci:`, `chore:` | no release |

If the commits since the last tag include only no-release types, the workflow exits cleanly with "no release published" — no version bump, no tag, no GitHub Release.

### 2. What the Release workflow does

1. Check out the full history and run `npm ci`. The PR already covered lint, types, unit tests, E2E, packaging, Semgrep and applicable performance tests.
2. Run `npx semantic-release`. The commit analyzer calculates the version from tags and Conventional Commits. When no version is due, the workflow exits before building or installing Chromium.
3. The exec plugin runs `scripts/prepare-release.sh` in the runner. It stamps the package, lockfile and manifest, builds once, validates MV3, creates the ZIP and runs the Playwright tests marked `@release` for visual evidence. A failed preparation prevents tagging.
4. The tag points to the original commit on `main`. The GitHub plugin publishes the notes, ZIP and evidence PNGs. The publish hook writes version and channel to `$GITHUB_OUTPUT`. Release notes live on GitHub. The checked-in changelog is historical.
5. For stable versions, `npm run publish:cws -- --artifact x.y.z` checks the archive integrity, extension name, MV3 format and version, then uploads those same bytes as a draft. A failed upload opens an issue linking to the run.

### 3. (One-time setup) Configure CWS secrets

Skip this section if it's already done. Secrets live in the **`ChromeStore` GitHub Environment** (Settings → Environments → ChromeStore → "Add environment secret"), not at the repo level. The workflow declares `environment: ChromeStore` to scope access. Required:

| Secret | What it is | How to get |
|---|---|---|
| `CWS_EXTENSION_ID` | The extension's CWS ID (long string in dashboard URL after `/detail/`) | https://chrome.google.com/webstore/devconsole |
| `CWS_PUBLISHER_ID` | Publisher ID required by the Chrome Web Store API v2 | Developer Dashboard → Publisher Settings |
| `CWS_CLIENT_ID` | OAuth2 client ID (type: **Desktop app**) for the CWS API | Google Cloud Console → APIs → Credentials |
| `CWS_CLIENT_SECRET` | OAuth2 client secret | Same place |
| `CWS_REFRESH_TOKEN` | Long-lived OAuth2 refresh token | Run `npx -y chrome-webstore-upload-keys` locally, follow the browser prompt; the terminal prints the token. Use the same Google account that owns the extension on the Web Store. |

Add each secret via GitHub → repo Settings → Environments → `ChromeStore` → New environment secret.

### 4. Publish to Chrome Web Store

The `Release` workflow creates the GitHub Release and immediately chains the Chrome Web Store draft upload in the same job (GitHub prevents `GITHUB_TOKEN`-created releases from triggering a separate `release: published` workflow). The "Submit for review" click stays manual on purpose — it gives a maintainer a chance to eyeball what's about to ship and Google's review queue cannot be aborted once submitted.

**Option A — Automatic on every release (default):**
1. Merge a Conventional Commit to `main`. The `Release` workflow runs.
2. When a new `stable` version is published, the same workflow uploads the GitHub Release ZIP as a draft.
3. Visit the [CWS Developer Dashboard](https://chrome.google.com/webstore/devconsole) → Debug Buddy → confirm the **Draft** column shows the new version → click **"Submit for review"**.
4. Wait for Google's review (1–48h). You receive an email when it's approved or rejected.

**Pre-releases are skipped.** The chained upload step checks `steps.release.outputs.release_channel == 'stable'`, so non-stable channels don't trigger CWS upload (Chrome Web Store rejects versions with suffixes anyway). Use `workflow_dispatch` on `publish-cws.yml` if you ever need to force-upload manually.

**On failure, an issue is opened.** If the auto-triggered run fails (token expired, network blip, validator regression, etc.), the workflow opens a `CWS publish falhou para vX.Y.Z` issue tagged with the run URL. Fix the underlying issue and re-trigger via `workflow_dispatch`. Requires `issues: write` permission on the workflow's `GITHUB_TOKEN` (declared in the workflow's `permissions` block).

**Environment approval (optional).** The job is scoped to the `ChromeStore` GitHub Environment. If the environment is configured with **Required reviewers** (Settings → Environments → ChromeStore), every run — including the automatic one after release — pauses until a maintainer approves it on the Actions UI. The `Deployment branches and tags` setting on the same environment should be restricted to `main` and the `v*.*.*` tag pattern to keep secrets out of feature-branch workflows.

**Option B — Manual workflow_dispatch (re-runs, hot-fixes):**
1. Actions tab → "Publish to Chrome Web Store" → "Run workflow".
2. Select `main` and enter the release version as `x.y.z`. The workflow downloads `debug-buddy-x.y.z.zip` from tag `vx.y.z`. A missing or mismatched asset fails the run. Releases through v0.15.1 predate ZIP attachments and require the local process below.
3. Toggle "Auto-publish to all users":
   - **Off (default):** Uploads as a draft (same as Option A). Visit the CWS dashboard to "Submit for review" manually.
   - **On:** Skips the draft step — goes straight to Google's review and auto-publishes once approved.
4. Click "Run workflow" and watch the action complete.

**Option C — Local CLI (for hot-patching or testing):**
1. Set the five `CWS_*` env vars in your shell (use a password manager, not `.env` checked into git).
2. In `app/`, use `npm run publish:cws -- --artifact x.y.z` with the downloaded release ZIP. Add `--publish` only for auto-publishing. For a legacy tag without a ZIP, check out its source with compatible packaging tooling, run `npm ci`, `npm run build` and `npm run package`, then verify the version and ZIP before uploading.

**Option D — Dry run (just build the ZIP, don't upload):**
```bash
cd app && npm run package
```
Produces `app/debug-buddy-x.y.z.zip` and exits. Useful for testing the ZIP contents, or for manual upload via the CWS dashboard if the API is having issues.

### 5. Verify

- The GitHub Release at `https://github.com/<owner>/<repo>/releases` shows the new tag and notes.
- https://chrome.google.com/webstore/detail/<id> shows the new version (may take minutes to propagate).
- Reload the extension locally (`chrome://extensions` → toggle off/on) and confirm the new version number in `chrome://extensions`.

## What the validator checks

`npm run lint:ext` (defined in `app/scripts/validate-extension.mjs`) runs in CI on every PR after `npm run build`, and during release packaging before tagging. Uploads of an existing release validate the ZIP directly. It validates:

- `dist/manifest.json` parses as JSON.
- `manifest_version === 3`.
- Required string fields: `name`, `version`, `description`.
- `background.service_worker` file exists in `dist/`.
- `options_page` and `side_panel.default_path` resolve under `dist/`.
- All icons in `icons` and `action.default_icon` exist.
- `web_accessible_resources` patterns match at least one file (warning if not).
- `version` matches Chrome Web Store's accepted format (1–4 dot-separated integers, no pre-release tags like `1.0.0-rc1`).
- `permissions` array contains only known Chrome MV3 permissions (warning-only — list updated as Chrome evolves).

It exits 0 on success (even with warnings) and 1 on errors. **Why custom?** Mozilla's `web-ext lint` only knows the Firefox WebExtensions schema and flags Chrome-only fields like `background.service_worker` as invalid. Google doesn't ship a Chrome-aware equivalent.

## Troubleshooting

- **Release workflow ran but didn't tag/release:** The push had only no-release commits (docs, chore, style, etc.). Check the workflow log for "no release published". To force a release, land a `fix:` or `feat:` commit (even a trivial one).
- **Release workflow failed at `git push`:** Check the workflow's write access to tags and notes. Keep the [branch rules](../docs/ci.md) in place.
- **`lint:ext` fails on release:** The PR CI step would have caught it; if it slipped through, fix the manifest issue and reland on a new fix commit.
- **CWS upload fails with `invalid_grant`:** The refresh token expired or was revoked. Regenerate via `npx -y chrome-webstore-upload-keys` (uses the same OAuth client) and update the `CWS_REFRESH_TOKEN` secret in the `ChromeStore` environment.
- **Workflow fails with "secret not found":** The `Publish to Chrome Web Store` job needs `environment: ChromeStore` set. Check that all five secrets (`CWS_EXTENSION_ID`, `CWS_PUBLISHER_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`) exist on that environment, not on repo-level Actions secrets.
- **Version mismatch between `package.json` and `manifest.json`:** Inspect `scripts/prepare-release.sh` and the packaged manifest. The development version in Git can differ from the published tag.
- **Need to roll back a release:** Chrome Web Store doesn't support deleting a published version. Best path: bump a patch version with the rollback as a `fix:` commit and republish. The bad version stays in the store but new installs get the patched one.
- **`workflow_dispatch` button doesn't appear:** Only repo collaborators with `Actions` write permission can trigger it. Ask a maintainer.
- **Two release workflow runs queued:** The `concurrency` group `release-${{ github.ref }}` ensures they serialize, not cancel. The second one will see no new commits and exit cleanly.

## File map

| File | Purpose |
|---|---|
| `.github/workflows/release.yml` | Auto-release on push to `main` |
| `.github/workflows/publish-cws.yml` | Manual upload to Chrome Web Store |
| `.github/workflows/ci.yml` | Lint/typecheck/build/lint:ext/test on PRs |
| `app/.releaserc.json` | semantic-release config |
| `app/scripts/sync-manifest-version.mjs` | Mirrors package.json version into manifest.json |
| `app/scripts/notify-release-published.mjs` | Signals `$GITHUB_OUTPUT` after semantic-release publishes |
| `app/scripts/validate-extension.mjs` | Chrome MV3 manifest validator |
| `app/scripts/publish-cws.mjs` | Build + ZIP + upload pipeline |
| `app/scripts/prepare-release.sh` | Stamp the build, validate the ZIP and capture evidence |
| `app/CHANGELOG.md` | Historical notes through v0.15.1 |
