# Release gate and historical candidate evidence

Follow [Releasing](releasing.md) for the current GitHub release procedure. Before dispatching the
package release workflow, run Code Conventions `release-readiness.yml` on `main` with the package's
short repository slug in `candidates`, wait for success, and pass its numeric run ID as the required
`readiness_run` input. No cross-repository secret or personal access token is needed: the gate
downloads the public attested evidence bundle from Code Conventions and verifies its GitHub build
provenance attestation.

The release workflow waits for the exact main-commit `checks` run and requires both database jobs
to succeed. Its read-only `package` job reuses the archive produced by release readiness, runs the
fresh SQLite consumer against those bytes and verifies the archive digest before uploading the
artifact. It does not repack a different candidate. The `release` job verifies the downloaded
archive and notes, confirms the remote tag is absent, publishes, then verifies the created tag and
GitHub asset digest and notes. Only the `release` job has `contents: write`. The documentation site
build is a separate workflow gate.

The local release script checks that the version tag does not already exist, requires a dated
changelog section for that version and an empty Unreleased section, then builds and packs a local
working-tree candidate. It does not replace the shared readiness run or establish published
evidence.

After every candidate in the release set is published, update the version index in
`oss-adonisjs-repos`, then run `pnpm verify:published <evidence-directory>` from Code Conventions.
See the [release candidate verification
procedure](https://github.com/Kevinjohn/oss-adonisjs-code-conventions#verify-a-release-candidate).

Before running the release workflow, the owner performs any manual viewport, keyboard or other
checks outside the automated suites. Candidate test runs do not record those checks as completed.

## Reviewed starting baseline — 4 November 2026

The remediation review started at source `8a60eee1b6f2b5ccd9c9a74e9f488d6bbadcd3a5`, with
manifest and changelog version `0.2.0`. No archive hash or present check result is assigned to
that baseline here. Each later candidate needs its own source revision, actual consumed archive,
checksum and applicable check results. A version label alone does not identify its bytes.

## Historical second-alpha candidate — 22 October 2026

The [dated second-alpha record](verification.md#second-alpha-020-candidate) identifies archive
source `1ef240c72c4445482baf8f30b806b9128550d811` and SHA-256
`3c38c999a0d6eb6c5c17663b9c77ce99c87ccc6a0d7f0b9104742ea1d596d693`. It preserves the initial
test-source failure, correction, reruns and remaining owner checks. Keep its execution and
publication boundaries with that historical candidate.

## Upgrade and rollback

The historical record compared the published `0.1.1` tarball with its identified candidate and found all
313 files under `package/build/` byte-identical, including 14 configuration and migration
templates. That comparison applies only to those archives. Assess current upgrades against the
[current changelog](../../CHANGELOG.md), [usage](../guide/usage.md) and
[compatibility assessment](../reference/compatibility.md), including their configuration and
migration requirements.

Application policies, credentials and committed outbox entries remain application-owned during
an upgrade or rollback. A package rollback does not undo committed credential changes or
remove delivered or pending outbox work. Recover pending effects through the application's
existing outbox process and preserve consumed-proof boundaries.

The pre-`0.1.0` schema caveat is historical: unreleased migration stubs were squashed into the
final schema, so a database created from those earlier unreleased builds needs a reset rather
than an in-place upgrade. The dated verification record retains that context.

After a release is published, verify the advertised README install path in a fresh application
using the published bytes. Candidate archive tests establish their own inputs and do not
establish this post-publication install result.
