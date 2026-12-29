# ISI-8 · BSV Browser token frame replay

**LAB_SELF_TEST_ONLY** · [Wallet and overlay scope](../../../programs/ISI-8/0.1.0/README.md)

The [BSV Browser 1.8.1 source tests](https://github.com/bsv-blockchain/bsv-browser/blob/d25b8f275eb6fb2a58aef1d0f7652ae0e23d2f6a/__tests__/localpayVerify.test.ts#L495-L515) configure the optional Expo Mandala module with fixture endpoints and reject overlay requests. The [application configuration](https://github.com/bsv-blockchain/bsv-browser/blob/d25b8f275eb6fb2a58aef1d0f7652ae0e23d2f6a/app/_layout.tsx#L65) supplies no Mandala endpoints, so the live module is disabled in this revision.

The LocalPay test receiver checks the named output, the payment key, session asset, exact units and operator coverage. A decoy token output does not turn an ordinary receipt into a token payment. The application and admin protocol tests exercise distinct access paths.

The runner executes the wallet's own LocalPay verifier and vault guard suites, including 13 token-related checks within 200 total. It requires both complete suites and checks source revision, test names, package lock and [installed package bytes](inputs.json) before accepting the result. The [observed replay](observed.json) records the same outcome on both dependency sets. Compare the complete receipt when repeating the run with the same Node version.

## Reproduce

Use Node 24.22.1 and two disposable, clean checkouts of the linked public revision. In each checkout run the following commands.

```sh
npm ci --ignore-scripts --include=peer
node_modules/.bin/patch-package --error-on-fail
```

Keep the first checkout unchanged. In the second checkout only, replace four packages and the mobile client alias with fresh npm contents. Do not apply the SDK or mobile 2.x patches to these replacements. The following commands run from the second checkout and preserve the original dependencies in a new temporary directory.

```sh
set -eu
backup=$(mktemp -d)
for spec in sdk@4.4.0 templates@2.5.0 color-permission-module@0.4.0 wallet-toolbox-mobile@3.0.2
do
  name=${spec%@*}
  archive=$(npm pack --silent --ignore-scripts --pack-destination "$backup" "@bsv/$spec")
  target="node_modules/@bsv/$name"
  mv "$target" "$backup/$name"
  mkdir "$target"
  tar -xzf "$backup/$archive" --strip-components=1 -C "$target"
done
mv node_modules/@bsv/wallet-toolbox-client "$backup/wallet-toolbox-client"
cp -R node_modules/@bsv/wallet-toolbox-mobile node_modules/@bsv/wallet-toolbox-client
```

Run from the laboratory repository with absolute paths to the two checkouts and a new output file.

```sh
lane=infra/payments/onecolor-browser
node "$lane/run.mjs" "$CONTROL" "$UPGRADE" "$OUT"
cmp "$lane/observed.json" "$OUT"
```

The second run is an isolated compatibility probe. The installed Expo wallet wrapper and Mandala package declare narrower peer ranges. This probe leaves their integration, native builds and mobile release decisions open. It exercises no live operator, generic provider discovery, desktop-to-mobile transfer or user funds.
