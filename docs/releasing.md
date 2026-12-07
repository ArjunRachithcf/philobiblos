# Releasing

A release is an image on GHCR pinned by its digest, then a tag on the commit that pins it. The image is built by CI
only, never on a laptop.

1. **The version.** `contracts/homerslab-app.yaml`'s `version:` and every `apps/*/package.json` and
   `packages/*/package.json` say `X.Y.Z`, and [CHANGELOG.md](../CHANGELOG.md) has its entry, all on `main`.
2. **Build and publish.** Actions → **release** → Run workflow on `main` with `version` = `X.Y.Z`
   (`gh workflow run release.yml -f version=X.Y.Z`). It refuses a version that is not `X.Y.Z`, does not match the
   manifest and the packages, is already tagged, or is already on GHCR; it never pushes `latest`. It builds
   linux/amd64 and linux/arm64 each on its own runner, pushes them by digest, runs `scripts/smoke.sh` against each
   pushed digest, and only then tags `ghcr.io/arjunrachithcf/philobiblos:X.Y.Z` (one index for both), with an SBOM,
   BuildKit's provenance and a GitHub build-provenance attestation.
3. **Take the digest** from the run's summary: `ghcr.io/arjunrachithcf/philobiblos:X.Y.Z@sha256:…`. Check it:
   `gh attestation verify oci://ghcr.io/arjunrachithcf/philobiblos@sha256:… -R ArjunRachithcf/philobiblos`.
   The first time only: the package is private when GHCR creates it; make it public (the package's settings → Change
   visibility) so households can pull it.
4. **Pin it** in a pull request: `image:` in `contracts/homerslab-app.yaml` and the default image of both services in
   `docker-compose.yml` (`${PHILOBIBLOS_IMAGE:-…}`) become that reference. Merge it once CI is green. (`docker compose
   up` then pulls it; a local `docker compose build` cannot tag a digest, so it takes `PHILOBIBLOS_IMAGE=philobiblos:dev`.)
5. **Tag** the merge commit: `git tag -a vX.Y.Z -m "Philobiblos X.Y.Z" <commit> && git push origin vX.Y.Z`.
   CI's `release-check` job (`scripts/check-release.sh`) must pass: no placeholders, the image pinned by digest, the
   tag equal to the manifest's version.
6. **GitHub release** from the tag, its notes the version's CHANGELOG entry:
   `gh release create vX.Y.Z --verify-tag --title "Philobiblos X.Y.Z" --notes-file <the entry>`.

A failed run publishes nothing under a tag: whatever the build pushed is an untagged digest. Fix, merge, run again.
A published version is never replaced; a fix is the next patch version.
