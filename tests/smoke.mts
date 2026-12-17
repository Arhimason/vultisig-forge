// Run against a built extension and an ephemeral Chrome profile. No production vaults.
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'

// Keep Chrome's Unix socket below the path length limit on Linux.
process.env.TMPDIR = '/tmp'
const dir = resolve(process.argv[2] || 'clients/extension/dist')
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  args: [
    '--disable-extensions-except=' + dir,
    '--load-extension=' + dir,
    '--no-first-run',
  ],
  viewport: { width: 420, height: 760 },
})
const page = await context.newPage()
const errors: string[] = []
page.on('pageerror', e => errors.push(e.message))
page.setDefaultTimeout(30000)
try {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 15000 }))
  const url = new URL('index.html', worker.url()).href
  await context.route(/^https?:/, route => route.abort())
  await page.goto(url)
  await page.waitForFunction(() => document.body.innerText.trim().length > 5)
  const version = await page.evaluate(
    () => chrome.runtime.getManifest().version
  )
  console.log('Manifest', version, 'service worker and welcome screen loaded')
  const { vault, vaultId } = await createSeededVault({ name: 'Forge QA' })
  const address = '0x0000000000000000000000000000000000000001'
  const coins = [
    { ...chainFeeCoin.Ethereum, address, isNativeToken: true },
    {
      chain: 'Ethereum',
      address,
      ticker: 'USDC',
      decimals: 6,
      logo: 'usdc',
      priceProviderId: 'usd-coin',
      id: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      isNativeToken: false,
    },
  ]
  await worker.evaluate(data => chrome.storage.local.set(data), {
    currentVaultId: vaultId,
    hasFinishedOnboarding: true,
    latestInstalledVersion: version,
    latestMigration: 'removeDuplicateCoins',
    vaults: [vault],
    vaultsCoins: { [vaultId]: coins },
  })
  await page.addLocatorHandler(
    page.getByText('Not now', { exact: true }),
    async () => {
      await page.getByText('Not now', { exact: true }).click()
    }
  )
  await page.reload()
  await page.getByTestId('vault-action-swap').click()
  await page.getByTestId('advanced-swap-settings').click()
  for (const label of [
    'Slippage Tolerance',
    'Gas limit',
    'Use External Recipient',
  ]) {
    await page.getByText(label, { exact: true }).first().waitFor()
  }
  console.log('Advanced swap settings accessible without VULT')
  const openEditor = async () => {
    await page.evaluate(() => chrome.storage.local.remove('persistedView'))
    await page.reload()
    await page.getByTestId('settings-button').click()
    await page.getByText('Vault Settings', { exact: true }).click()
    await page.getByText('Advanced', { exact: true }).click()
    await page.getByText('Custom RPCs', { exact: true }).click()
    await page.getByText('Ethereum', { exact: true }).first().click()
  }
  await openEditor()
  const endpoint = 'https://forge-test.invalid/ethereum'
  await page.route(endpoint, route =>
    route.fulfill({ json: { jsonrpc: '2.0', id: 1, result: '0x1' } })
  )
  await page.getByPlaceholder('https://your-node.example').fill(endpoint)
  await page.getByText('Save RPC', { exact: true }).click()
  await page.waitForFunction(
    async url =>
      (await chrome.storage.local.get('customRpcOverrides')).customRpcOverrides
        ?.Ethereum === url,
    endpoint
  )
  await page.getByText('Custom RPCs', { exact: true }).first().waitFor()
  await openEditor()
  assert.equal(
    await page.getByPlaceholder('https://your-node.example').inputValue(),
    endpoint
  )
  console.log('Ethereum RPC editor, save and reload without VULT OK')
  assert.deepEqual(errors, [])
} catch (error) {
  console.error(
    'UI state:',
    (await page.locator('body').innerText()).slice(0, 650),
    errors
  )
  throw error
} finally {
  await context.close()
}
