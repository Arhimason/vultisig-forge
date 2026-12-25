# Vultisig Forge

An experimental, unofficial fork of the [Vultisig Chrome extension](https://github.com/vultisig/vultisig-windows). Its main feature is **Magic**, a way to pay an invoice using assets you already hold across different networks.

Say you need to send 100 USDT on BSC. You have 40 USDT there and USDC on Solana. Magic looks for a way to cover the difference, checks whether you have enough BNB for gas, and shows the swaps, fees and final transfer together. You choose which assets it can use.

**[Download the latest release](https://github.com/Arhimason/vultisig-forge/releases/latest)** · [Pay with Magic](#pay-with-magic) · [Build from source](#build-from-source)

## Install in Chrome

1. Download the `vultisig-forge-…zip` asset from the latest release. The **Source code** archives contain the builder.
2. [Verify the download](#verify-a-download) and extract it into a permanent folder named `extension`. You should see `manifest.json` directly inside it.
3. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select that folder.

For a first look, use a separate Chrome profile and an empty test vault. Forge changes how payments are approved, and its automated tests use simulated transactions.

### Updates

Wallet checks GitHub for releases and caches the result for six hours. When a new version is available, a link opens the release notes. You decide when to install it.

Download **Update Forge** for Windows x64, Linux x64 or macOS (Intel or Apple Silicon). Keep the verified utility next to the `extension` folder. Finish any active payments, close Chrome and run the utility. It checks the release signature and archive checksum, installs the update in place and keeps the previous version for rollback. It can also handle the first installation.

## Pay with Magic

On supported HTTPS payment pages, click the purple **Pay with Magic** button to open the Chrome side panel alongside the invoice. Magic looks for invoices as soon as the page opens, even before you open the wallet. You can turn the button off under **Settings → Quick settings → Magic on payment pages**.

If the button only appears after clicking the extension icon, check **Site access** in Chrome. Choose **On specific sites** and add the payment site. With **On click**, Chrome requires a click in each new tab. Forge uses the `scripting` permission to restore the button on already open pages when you grant access, install an update or restart Chrome.

You can also open **Magic** next to **Swap** in the wallet. This works for QR-only invoices too. When Magic detects a single invoice, it fills in the details and starts comparing routes. Check the network, token, recipient and amount against the invoice. Keep the payment page visible until signing.

1. **Choose a goal.** Use **Pay an address** for a transfer without a memo or tag. Use **Top up my wallet** to set a target balance on your own address. Add the destination asset and its network coin to Wallet first.
2. **Choose funding sources.** Under **Allowed sources**, exclude any assets you want to keep. **Quick** checks for a direct transfer and considers up to two swap sources. **Extended** can combine several assets or swap through the network coin.
3. **Compare routes.** Review the estimated cost and any gas top-up. The default buffer is 0.5% of the shortfall. In the example above, Magic aims to acquire 60.30 USDT to cover the missing 60. Any excess stays in your wallet.
4. **Start the route.** Keep Magic open while it tracks each step. Open **Route details** to see fees and transaction hashes.

Magic handles one active route per vault. If you close it, reopen Magic to resume tracking transactions with a saved hash. If signing was interrupted, check the transaction history before starting over. Clearing a route leaves submitted transactions in place.

### Auto Fast Sign

For eligible Fast Vault payments, **Sign and pay** authorizes the swaps and final transfer on the displayed route. Clear the checkbox to approve each step yourself. Secure Vault and transfers to your own wallet use manual approval.

| Payment value | Default selection |
| --- | --- |
| Up to and including $100 | On |
| Above $100 | Off, with the option to enable it for this payment |

The threshold controls the checkbox. You can change it in quick settings or disable Auto Fast Sign entirely. Magic also checks prices and allows estimated swap costs and fees of up to 3% of the payment plus $1. Actual costs can vary.

During automatic signing, **Remember password for 6 hours** is checked by default. The saved password works across the entire Fast Vault, including actions outside Magic. Permission to sign automatically only lasts for the open route.

If Blockaid temporarily fails to scan a step during review, Magic retries the scan after 1, 2 and 4 seconds. A risk warning stops automatic signing immediately. If all attempts fail, Magic explains why it paused and leaves the step for manual review. Only the scan is retried.

## Troubleshooting

If the animated device selector cannot load, regular buttons appear after two seconds. You can continue from **Your vault setup** even when the animation is blank.

Open **Settings → Quick settings → Forge diagnostics** after a problem. Click **Refresh** to see new events, **Copy report** to copy the displayed text, or **Clear log** to remove the entries. For example, `blockaid.scan scan-error` means the scan could not finish, while `blockaid.scan risk` means Blockaid returned a warning.

The report shows the extension version and up to 60 recent events across vaults in this browser session. Each event includes the UTC time, network, step, result and elapsed time. Forge leaves out addresses, amounts, transaction hashes, passwords and raw service responses. The log stays in the extension until you clear it, reload the extension or restart the browser. Nothing is sent automatically.

## Other changes

- **Swaps** request a zero wallet fee. Network fees, provider fees and spreads still apply. Forge also adjusts LI.FI and SwapKit quotes from Solana.
- **Send and Swap** skip the two amount and address confirmation checkboxes. Manual signing and limit order review remain available.
- **Advanced settings** expose slippage, external recipients, EVM gas limits and custom RPCs.
- **Wallet** hides promotions and simplifies the settings menu. With separate balance totals, Earn data loads when you open Earn. The combined Wallet + DeFi view loads both immediately.

## Verify a download

Download `SHA256SUMS` and `SHA256SUMS.sig` from the same release as your ZIP or updater. Save the [Forge public key](updater/release.pub) as `release.pub`. On first use, confirm its fingerprint with the maintainer through a separate channel. Keep that copy for future releases.

Run these commands in the download folder with OpenSSL 3 and GNU coreutils. Look for a successful signature check and an `OK` next to the file you plan to use.

```sh
sha256sum release.pub
openssl pkeyutl -verify -pubin -inkey release.pub -rawin -in SHA256SUMS -sigfile SHA256SUMS.sig
sha256sum --check --ignore-missing SHA256SUMS
```

## Build from source

This repository contains the builder and a [series of patches](patches/README.md). Each build downloads the [pinned upstream revision](upstream.json), verifies the commit, applies the [backports](docs/backports.md) and installs dependencies using the upstream Yarn lockfile. SDK changes stay in the isolated build directory.

Tested on Linux with Bash, Git, Python 3.11+, Node.js 24 and Chromium system dependencies. The script can find Node 24 through NVM. It uses the upstream copy of Yarn 4 and installs Chromium in `.forge/browsers`. Allow several GB of disk space and network access to GitHub, npm and Playwright's CDN.

```sh
./build.sh check
./build.sh
python3 -B verify.py
```

The build runs focused tests, compiles the extension and opens it in disposable Chromium profiles. It replaces `dist` only after the checks pass. Load `dist/extension` in Chrome to use your local build.

| Path | Contents |
| --- | --- |
| `dist/extension/` | Unpacked Manifest V3 extension |
| `dist/vultisig-forge-v*.zip` | Extension archive with the manifest at the root |
| `dist/release.json` | Upstream revision, tool versions, patch hashes and archive checksum |
| `dist/SHA256SUMS` | ZIP checksum for `sha256sum -c SHA256SUMS` inside `dist` |
| `.forge/previous-dist/` | Previous successful build |
| `.forge/candidate/` | Trial build from `./build.sh trial --tag vX.Y.Z` |
| `.forge/conflict.json` | First patch conflict, if any |

Run `python3 -B -m unittest discover -s tests -v` to test the builder. Use `./build.sh --live` to request live swap quotes with synthetic addresses. Run `./build.sh stats` to see patch history and conflicts.

Further reading in Russian · [Validation results](docs/validation.md) · [Patch maintenance](docs/maintenance.md) · [Releases and rollback](docs/releases.md)

The upstream project is licensed under [Apache 2.0](LICENSE.upstream). See [NOTICE](NOTICE) for attribution and a summary of Forge changes.
