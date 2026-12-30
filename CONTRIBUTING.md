# Contributing

## Pull requests

- Do not include `dist/` in a pull request. The release workflow builds it, and
  the `Check dist` workflow fails a pull request that changes it.
- Keep backward compatibility. Existing configuration files must keep working
  and keep producing the same result.
- Write dependency versions in `package.json` exactly, without `^` or `~`.

Before opening a pull request, run:

```bash
npm test
npm run format-check
```

To check the bundled action as well, run the commands below. This rewrites
`dist/`, so restore it afterwards.

```bash
npm run build
npm run package
npm run test:dist
git checkout -- dist
```

## Releasing (maintainers)

1. Open a pull request that changes the version in the usage example of
   `README.md` to the new version, and merge it.
2. Right after merging, run the `Release` workflow from `master` with the new
   version, such as `2.1.0`.

The README is updated first so that the release tag contains documentation that
matches its version.
