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

Download **Update Forge** for Windows x64, Linux x64 or macOS (Intel or Apple Silicon). Keep the verified utility next to the `extension` folder. Finish active payments and close Chrome before running it. On launch it checks the signed release and automatically downloads and installs a newer version without prompting. It verifies the ZIP checksum and keeps the old folder as `previous-<tag>` for rollback. If the installed version is current or newer, it exits without downloading the ZIP.

If `extension` is missing, the utility installs Forge there. For a first installation, load that folder in Chrome as described above. Run with `--check` to check the signed release without installing anything. The utility updates the extension only. Replace older copies of the utility manually to get the prompt-free behavior.

## Pay with Magic

On supported HTTPS payment pages, click the purple **Pay with Magic** button to open the Chrome side panel alongside the invoice. Magic looks for invoices as soon as the page opens, even before you open the wallet. You can turn the button off under **Settings → Quick settings → Magic on payment pages**.

An amber **⚠ Check details in Magic** button opens a draft when the network or amount is unclear. Keep the payment tab active, compare the address and token with the invoice, then choose a network from the assets already in Wallet. Magic reads the page again before filling the form. If the amount is unclear, enter it yourself.

Once you import a draft, Magic stops tracking the page. Check the details again before choosing **Compare routes** and sign each step manually. Drafts never add assets to Wallet or enable Auto Fast Sign.

The purple button follows the route through checks, signing, swaps and network confirmation. **Check Magic** means the wallet needs your attention. Enter a password only in the extension. **Transfer confirmed** means the network confirmed the final transfer. Clearing the route leaves that button disabled on the same invoice. **Paid · NOWPayments** reflects the checkout’s own success step. After a reload, verify the order and transaction history before paying again.

**Automatically enable networks and assets for Magic** is on by default in **Settings → Quick settings**. After you click **Pay with Magic** and Forge verifies the invoice details, it adds any missing destination network and payment asset to Wallet. For a BSC USDT invoice, that can include both BNB and USDT. They stay in Wallet even if you cancel or no route is available. Adding them does not sign a transaction.

Turn this setting off to use only networks and assets already enabled. It applies across vaults in this Chrome profile. Visiting a page or opening Magic manually leaves Wallet unchanged. Magic uses the built-in asset list and the keys already available in the current vault. It skips hidden entries, unknown contracts and networks without a usable key.

If the button only appears after clicking the extension icon, check **Site access** in Chrome. Choose **On specific sites** and add the payment site. With **On click**, Chrome requires a click in each new tab. Forge uses the `scripting` permission to restore the button on already open pages when you grant access, install an update or restart Chrome.

You can also open **Magic** next to **Swap** in the wallet, including for QR-only invoices and when the page button is off. Magic fills in a verified invoice and starts comparing routes. It can also show a draft for review. Check the network, token, recipient and amount against the invoice.

If the form stays empty, keep the exact crypto amount and the full address in view on the payment tab and choose **Read invoice from tab**. This is useful after selecting a currency or waiting for the page to finish loading. Magic explains what it could not verify. Typing in the form takes priority over an unfinished read. If you opened Magic from a page button and the order changed, check the new order and click its button again.

On the supported NOWPayments checkout, Magic uses the exact crypto amount alongside the estimated fiat price. It treats the numeric **Payment ID** in the order toolbar as an order number only while the checkout is waiting for a deposit. A separate instruction to include a memo, tag or reference still blocks autofill. Check the merchant's instructions before paying. The page button works in the top-level HTTPS document and does not run on a saved HTML file.

**You can switch tabs after Magic automatically fills in a verified invoice.** Keep the side panel and the original payment tab open. Leave the payment details in view on that page. Before each step and again before signing, Magic checks the original document, even if another tab is active.

If the page is still loading or Chrome temporarily fails to take a screenshot, Magic retries the invoice check once. If payment pauses, use **Show payment tab** when offered. If you're already there, make sure the invoice is visible and choose **Recalculate** in Magic.

Completed steps stay in the route. Automatic signing stops when verification fails. If you closed or reloaded the page, or the invoice changed, check your transaction history and the merchant's payment status before starting over.

1. **Choose a goal.** Use **Pay an address** for a transfer without a memo or tag. Use **Top up my wallet** to set a target balance on your own address. For manual entry, add the destination asset and its network coin to Wallet first.
2. **Choose funding sources.** Under **Allowed sources**, exclude any assets you want to keep. **Quick** checks for a direct transfer and considers up to two swap sources. **Extended** can combine up to three assets or swap through the network coin. If Quick cannot complete the route, **Try Extended search** keeps your payment details, buffer and source choices.
3. **Compare routes.** Review the estimated cost and any gas top-up. The default buffer is 0.5% of the shortfall. In the example above, Magic aims to acquire 60.30 USDT to cover the missing 60. Any excess stays in your wallet.
4. **Start the route.** Keep Magic open while it tracks each step. Open **Route details** to see fees, elapsed times and transaction hashes.

**Estimated time** covers the selected route, including any gas top-up and the final transfer. Magic uses provider estimates for swaps and rough network timings for simple transfers. If a step has no estimate, the total shows **Unavailable**. You can still see the estimates for the other steps. Timing never affects route selection. Allow extra time for signing, route updates and the merchant's own processing.

The clock starts when Magic receives the first transaction hash. After each swap, Magic updates the remaining time using fresh quotes. If a step takes longer than expected, Magic tells you and keeps checking for confirmation. The receipt shows the time from the first broadcast until Magic observed the last confirmation, including any pauses in between.

**Smart gas** uses your existing balances first. If a network needs gas, Magic compares live top-up quotes and checks whether the rest of the route still fits. A gas swap can fund either the source network or the final transfer. When a gas top-up would leave too little for the invoice, Magic can reprice the buffered payment first and request a smaller gas quote with the remaining funds. When this vault has at least three confirmed sends or swaps with fees on that network in the last 30 days, Magic uses their median fee and frequency to compare offers. History stays local. It cannot trigger a top-up on its own.

Open **Gas reserves** to see what each network needs for swaps and the final transfer, plus the estimated balance left after the route. A single top-up can cover both a token swap and the payment on the same network. Unused gas stays in your wallet.

On Solana, Magic keeps one wallet minimum and estimates each swap from its instructions where available. Complex operations retain room for account creation. If you have USDC, USDT and SOL, **Extended** can swap the tokens first and use the SOL left after fees to cover the rest of the payment. On BSC, estimates can include token approvals and allowance resets.

The cost shown for a gas top-up includes the estimated exchange loss and the source network fee. If that cost reaches both 25% of the swap input and $0.01, Magic warns you and requires manual review. Check another funding source or recalculate before committing.

**If less arrives than quoted**, Magic checks the source transaction and the balance increase. Below 99%, Magic also needs a confirmed payout. For supported bridges it checks the provider and destination transaction. If the outcome is unclear after five minutes, automatic signing stops. **Check transaction again** checks the saved hashes. It cannot resend a payment or restart automatic signing.

Magic handles one active route per vault. If you close it, reopen Magic to resume tracking transactions with a saved hash. If signing was interrupted, check the transaction history before starting over. Clearing a route leaves submitted transactions in place.

### Auto Fast Sign

For eligible Fast Vault payments, **Sign and pay** authorizes the swaps and final transfer on the displayed route. Clear the checkbox to approve each step yourself. Secure Vault and transfers to your own wallet use manual approval.

| Payment value | Default selection |
| --- | --- |
| Up to and including $100 | On |
| Above $100 | Off, with the option to enable it for this payment |

The threshold controls the checkbox. You can change it in quick settings or disable Auto Fast Sign entirely. Magic shows the expected cost separately from the automatic signing limit of 3% of the payment plus $1. The unused allowance stays in your wallet. Actual costs can vary.

**Automatic top-ups** in quick settings controls how many extra swaps you allow for a confirmed shortfall in gas or payment tokens. The default is two per payment. Choose one for a single attempt or zero to require manual approval. Check the allowance shown before choosing **Sign and pay**. The amount and recipient of the final payment stay fixed.

All extra swaps together may exchange up to $0.50, with up to $0.05 in estimated additional losses and fees within the original cost limit. A payout below 99% also counts against that loss allowance. Each extra swap must use the same asset pair and provider, have its own gas already available and cover the outstanding shortfall with the selected buffer. A consecutive attempt requires a smaller shortfall. If the revised route exceeds your permission, review the new costs before signing manually.

During automatic signing, **Remember password for 6 hours** is checked by default. The saved password works across the entire Fast Vault, including actions outside Magic. Permission to sign automatically only lasts for the open route.

If Blockaid temporarily fails to scan a step during review, Magic retries the scan after 1, 2 and 4 seconds. A risk warning stops automatic signing immediately. If all attempts fail, Magic explains why it paused and leaves the step for manual review. Only the scan is retried.

## Troubleshooting

Choose the device count with the four buttons. The illustration follows your choice. Vault setup and backup work even when the illustration is blank. If WebGL 2 fails, Forge switches to a local, silent Canvas 2D renderer for the rest of the page session. A new extension page tries WebGL again.

For a local check, download [webgl-check.html](tests/webgl-check.html) and open it in the affected Chrome profile. This standalone page compares a default WebGL 2 context with the settings requested by Rive 2.34.2 and a simpler configuration. It does not load wallet code or send data. A successful check only describes that moment. Canvas 2D can omit some decorative mesh effects when WebGL is unavailable.

Open **Settings → Quick settings → Forge diagnostics** after a problem. Click **Refresh** to see new events, **Copy report** to copy the displayed text, or **Clear log** to remove the entries. For example, `blockaid.scan scan-error` means the scan could not finish, while `blockaid.scan risk` means Blockaid returned a warning.

To compare two Magic attempts, clear the log, reload the payment page and try again. If no button appears, leave the invoice visible for five seconds. Open the report in the same browser session. The header shows the payment button and auto-enable settings and whether Chrome grants access to all HTTPS sites. A limited grant can still cover the current site.

| Event | What happened |
| --- | --- |
| `magic.page shown` | Forge found a candidate and displayed the button. |
| `magic.page ambiguous` or `filtered` | Multiple addresses or a safety filter prevented the suggestion. |
| `magic.page required-note` or `magic.invoice required-note` | Check for a memo, payment ID, destination tag or reference. Magic cannot include these instructions in a transfer. |
| `magic.page not-payable` or `magic.invoice not-payable` | The checkout may have expired, changed status or already received funds. Check the order and any recent transfers. |
| `magic.panel clicked` then `opened` | Chrome opened the panel and Forge saved the request. |
| `magic.invoice no-response` | Forge could not read the payment page. Check site access and return to the original tab. |
| `magic.invoice loading-active` or `loading-background` | Chrome was still loading the original tab. This can happen while a widget loads on a visible page. |
| `magic.invoice tab-frozen` or `tab-discarded` | Chrome froze or unloaded the original tab. Check whether the original invoice is still there. |
| `magic.invoice tab-missing`, `navigation` or `document-changed` | Magic could not find the original tab or verify the same page. Check the order and transaction history. |
| `magic.invoice retryable` or `magic.qr retryable` | The page was loading or Chrome could not capture it. Magic waits 1.2 seconds before checking again. |
| `magic.recheck` or `magic.presign` | The result and total duration of the invoice check before a route step or before signing. `ok` means the invoice matched. `timeout` means the 4.5-second limit expired. |
| `magic.qr inactive` | Magic needs the original tab in front to check its images. |
| `magic.qr capture-limit` or `capture-failed` | Chrome limited the screenshot rate or failed to capture the page. |
| `magic.qr access-denied` | Chrome denied screen capture. Visible text may still work. |
| `magic.network ok` | Magic added the network and its native coin to Wallet. |
| `magic.asset ok` | Magic added the payment token to Wallet. |
| `magic.asset disabled` | Automatic activation is off. Enable the network and asset manually or turn the setting on. |
| `magic.invoice network-unavailable` | The vault cannot use this network or its native coin is hidden. |
| `magic.asset expired` | The panel request was over 30 seconds old. Click the payment button again. |
| `magic.invoice asset-unavailable` | Check that the network and token are enabled. Magic could not select a unique supported asset. |
| `magic.invoice network-unclear` | The payment network could not be confirmed. |
| `credit shortfall` | The credited amount was below the quote. See Route details for the difference. |
| `confirmation sourceWait`, `bridgeWait`, `creditWait`, `shortWait` or `unknownWait` | Tracking paused pending network confirmation, a bridge payout, a balance increase, verification of a short payout or missing tracking data. |
| `magic.correction automatic` or `manual` | A top-up entered automatic review or a shortfall requires manual review. Signing and broadcast are tracked separately. |
| `magic.search automatic` | A detected invoice started route comparison. Signing is a separate step. |
| `quote amount-too-small` | The amount was below a provider minimum. Magic may still find another size. |
| `quote providers-failed` | No provider returned a usable quote for this attempt. |
| `quote unsupported-pair` or `trading-halted` | The pair was unsupported or trading was paused. |
| `route quote-stale`, `magic.prepare quote-stale` or `review quote-stale` | A quote expired or no longer matches the planned input. Recalculate the route before signing, even if the first step still looks valid. |
| `route no-route` | No complete route was found within the search limits. Check allowed sources and try Extended. |
| `rive.webgl2 context-lost` then `rive.canvas ok` | The graphics context was lost and the fallback loaded. |

The report shows the extension version and up to 60 recent events across vaults in this browser session. Each event includes the UTC time, network when known, step, result and elapsed time. Forge leaves out URLs, page text, QR contents, addresses, amounts, transaction hashes, passwords and raw service responses. The log stays in the extension until you clear it, reload the extension or restart the browser. Nothing is sent automatically.

## Other changes

- **Swaps** request a zero wallet fee. Network fees, provider fees and spreads still apply. Forge also adjusts LI.FI and SwapKit quotes from Solana.
- **Swap balance** fills the source amount after reserving network fees and any required account minimum. For tokens, you can use the entire token balance when the network coin covers gas and approvals. Market can lower an estimate once when a route costs more. It never changes a typed amount. If fees rise later, click the balance again or enter a smaller amount. Forge checks the deposit and funds again before signing.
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

This repository contains the builder and a [series of patches](patches/README.md). Each build downloads the [pinned upstream revision](upstream.json), verifies the commit, applies the [backports](docs/backports.md) and installs dependencies using the upstream Yarn lockfile. The Canvas patch pins its additional dependencies in the lockfile. A second immutable install verifies those dependencies and the builder checks that all staged patches remain intact. SDK changes stay in the isolated build directory.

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
