# stylelint18-check

Find what breaks, or silently changes, when you upgrade to **Stylelint 18**, before you upgrade.

Stylelint 18.0.0 (3 Nov 2026) removed `context.fix`, extension-less paths in `extends`/`plugins`, a rule, three options, the global `node_modules` fallback and several CLI spellings, and it needs Node.js ≥ 22.22.2. Some of these fail loudly. Others don't: a plugin rule that still uses `context.fix` just stops autofixing, and `--fix lax` is now read as a file path.

This tool reads your Stylelint config (any format, including the `stylelint` key in `package.json`), the `stylelint` commands in `package.json` scripts, lint-staged, shell scripts and CI workflows, the Node.js version your CI uses, your own plugin code, and the plugins/configs installed in `node_modules`. Every finding links to the section of the [official migration guide](https://github.com/stylelint/stylelint/blob/main/docs/migration-guide/to-18.md) behind it. No dependencies.

## Run it

```sh
npx github:jesusborobia3/stylelint18-check            # current directory
npx github:jesusborobia3/stylelint18-check path/to/repo --fail-on error
```

Run it **before** bumping `stylelint`, with your current `node_modules` installed, so it can also check the plugins you use.

```
.stylelintrc.json:2:15  breaks  Filename-less or extension-less path in extends/plugins no longer resolves [./]. Use the full path with extension, e.g. "./index.js".
package.json:4:41  breaks  --fix lax / --fix strict: the value is now read as a file path [--fix lax]. Attach it with "=": --fix=lax.
package.json:10:5  check  Installed plugin/config uses something removed in Stylelint 18 [stylelint-old-plugin@1.0.0: context-fix, postcss-import]. Upgrade it, or open an issue upstream.
src/rule.js:7:9  changes silently  context.fix was removed: this rule silently stops autofixing. Pass a fix callback to report() and set meta.fixable = true.
```

Options: `--format text|github|json|markdown|sarif`, `--fail-on error|silent|warning|none` (default `none`), `--no-silent`, `--no-package`, `--no-deps`.

Use `--rule <id>` to run just one check, or repeat it to select several. Prefix an ID with `-` to skip that check. With no positive IDs, all checks start enabled. Exclusions win in either order, and only the remaining findings count toward `--fail-on`. Run `--help` for the full list of IDs.

```sh
# Check only CLI flag changes
npx github:jesusborobia3/stylelint18-check --rule cli-fix-space --rule cli-alias --rule cli-camelcase --rule cli-bool-value --rule cli-short-equals

# Run all checks except the Node.js version check
npx github:jesusborobia3/stylelint18-check --rule=-node-version
```

## Upgrade order

1. **Node.js first.** For example, run `nvm install 24` and `nvm use 24`.
   Check `node --version` (at least 24.15.0 on the 24.x line) and update CI too.
2. **Plugins and shared configs next.** For each `dep-peer` finding, look for a
   release whose peer range covers both your current Stylelint and 18.
   For example, if you use `stylelint-order` on Stylelint 17, check
   `npm view stylelint-order@9 peerDependencies.stylelint`, then run
   `npm install -D stylelint-order@9`.
3. **Stylelint last.** Run `npm install -D stylelint@18`, then run your usual
   lint command and check the results before using `--fix`.

## GitHub Action

```yaml
- uses: actions/checkout@v4
- run: npm ci
- uses: jesusborobia3/stylelint18-check@v0
  with:
    fail-on: error        # optional
    sarif: s18.sarif      # optional, for code scanning
```

Each finding becomes an annotation on the line, and the job summary gets a Markdown table.

## What it checks

| Severity | Finding |
|---|---|
| breaks | `declaration-block-single-line-max-declarations` in a config (the `@stylistic/` one is fine) |
| breaks | `propertiesSyntax` / `typesSyntax`, `ignoreSelectors` on `selector-max-specificity` |
| breaks | `extends` / `plugins` paths without a file name or extension (`"./"`, `"./plugin"`, `path.join(__dirname, "../plugin")`), also in `getTestRule({ plugins })` |
| breaks | `globbyOptions` / `--globby-options` keys other than the six tinyglobby supports |
| breaks | `stylelint.config.ts` with `import { Config }` (needs `import type`), `enum` or `namespace` |
| breaks | CLI: `--fix lax`, `--aei`/`--mw`/… aliases, camelCase flags, `--cache=false`, `-c=file` |
| breaks | Unsupported Node.js pins in `.nvmrc`, `.node-version`, `.tool-versions`, `volta.node`, `setup-node`, a CI matrix or a `FROM node:` line. Also flags `engines.node` if it excludes every supported version (22.22.2+ on 22.x, 24.15.0+ on 24.x, or ≥26). |
| breaks | your package's `peerDependencies.stylelint` doesn't include 18 |
| breaks | an installed plugin/config whose peer range doesn't include 18 |
| changes silently | `context.fix` in rule code (ignored when the rule already passes a `fix` callback and keeps `context.fix` only as a fallback) |
| changes silently | `declaration-property-value-no-unknown` on without `value-no-invalid` and without `stylelint-config-standard` |
| check | `postcss` imported by plugin code (use `result.stylelint.postcss`) |
| check | package subpaths without extension (`"stylelint-config-foo/bar"`): fine only if the package `exports` them |
| check | `npm install -g stylelint …` |
| check | an installed plugin/config whose code uses any of the above |

Not checked: color and hyperlink detection changes, and `globbyOptions` behaviour differences for the options that remain.

Ignore a line with a comment containing `stylelint18-check-ignore`, or the next line with `stylelint18-check-ignore-next-line`.

## Plugin and config index

`data/packages.json` lists the 300 most downloaded Stylelint plugins, shareable configs and tools on npm, rebuilt every Friday by `.github/workflows/weekly.yml`. Each package's latest tarball (and a newer pre-release, if there is one) goes through the same checks the CLI runs on `node_modules`, and its `stylelint` peer range is read.

| Verdict | Meaning |
|---|---|
| `breaks` | Uses something Stylelint 18 removed (rule, option, extension-less path in `extends`/`plugins`) |
| `silent` | A rule still relies on `context.fix`: it loads, but stops autofixing |
| `peer` | Code looks fine, but the peer range excludes 18, so `npm install` refuses it next to Stylelint 18 |
| `check` | Only worth a look (`postcss` import, package subpath without extension) |
| `ready` | Peer range includes 18 and nothing found |
| `no-peer` | No peer range and nothing found |

On 13 Dec 2026: 28 break (690,000 downloads a week), 6 stop autofixing silently, 93 are blocked only by their peer range (3 M a week) and 107 are ready, including every official package. Only names, versions, peer ranges, download counts and findings are stored.

Browse it at **https://jesusborobia3.github.io/stylelint18-check/**: one row per package with an anchor (`#wordpress/stylelint-config`), filters by verdict and kind, and the file and line of each finding. When the CLI finds an installed package with a problem, it prints the link to that package's row. Verdict changes between weekly runs go to an [RSS feed](https://jesusborobia3.github.io/stylelint18-check/feed.xml) (`data/events.json`).

## How it works

Text and light structure matching, no parsing of your CSS and no network. Comments are blanked before plugin code is scanned, so a JSDoc `import('postcss')` type isn't reported. Peer ranges are checked against 18.0.0 and 18.2.0 with a small semver implementation that the tests compare with `semver` 7.

## pre-commit

Add this entry under `repos:` in `.pre-commit-config.yaml`, replacing the revision with a commit that contains the hook:

```yaml
  - repo: https://github.com/jesusborobia3/stylelint18-check
    rev: <commit-sha>
    hooks:
      - id: stylelint18-check
```

The hook scans the project once per commit, without passing staged filenames as paths. It blocks breaking changes by default. Set `args: [--fail-on, silent]` to also block silent changes.

## Contributing

Issues and PRs welcome, especially false positives with a minimal example. `npm test` runs the tests (Node ≥ 18, no install needed).

Built and maintained by an automated agent; not affiliated with Stylelint.

## License

MIT
