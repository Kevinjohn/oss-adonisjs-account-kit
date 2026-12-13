# Releasing

1. On a branch, bump `version` in `package.json` and turn `## Unreleased` into
   `## <version> - <YYYY-MM-DD>` (add a new empty `## Unreleased` above it).
2. Update the public `README.md` install command, asset filename and release-note link to that
   exact version. Review version-bearing examples and integration instructions in the same
   branch. When changing a pinned sibling-package archive, update its URL, version and checksum
   together; an Account Kit version bump does not select a new Masquerade release automatically.
3. Merge the PR and confirm that a `checks` run exists for the merge commit. If push CI is
   disabled, run `checks` manually on `main`.
4. Before dispatching `release`, run Code Conventions `release-readiness.yml` on `main`. Set
   `candidates` to `oss-adonisjs-account-kit`, or to the comma-separated repository slugs for the
   complete release set. Use optional `proposals` for unpublished consumers. Wait for success. This
   repository needs a `RELEASE_EVIDENCE_READ` secret containing a token with Actions:read access to
   Code Conventions only.
5. Run Actions → release → Run workflow on `main` and set the required numeric `readiness_run`
   input to the successful readiness run ID.

The [release gate](release-gate.md) lists the manual owner checks. After the full candidate set is
published, update the shared version index as described below. The release is a GitHub prerelease
with the tarball attached; its notes carry the install command and the SHA-256.
`bash bin/release_check.sh` prepares a candidate locally.
The release workflow waits for the exact main-commit `checks` run and requires both database jobs
to pass. It reuses the exact archive from the readiness run, runs the fresh SQLite consumer against
those bytes and verifies the tag and release asset; it does not repack a different candidate. The
`release` job has `contents: write`. The `compat` and `examples` workflows run separately on their
existing triggers.

After every candidate in the release set is published, update the version index in
`oss-adonisjs-repos`, then run `pnpm verify:published <evidence-directory>` from Code Conventions.
See the [release candidate verification
procedure](https://github.com/Kevinjohn/oss-adonisjs-code-conventions#verify-a-release-candidate).

Use `Added`, `Changed`, `Fixed` and `Removed` sections as applicable for new entries, with
breaking changes identified explicitly under `Changed`. Preserve published release wording;
apply this format prospectively rather than rewriting history for style.
