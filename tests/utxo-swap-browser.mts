// Disposable profile. All requests intercepted. Stop on the quote screen.
import { initWasm } from '@trustwallet/wallet-core'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { getChainAddress } from '@vultisig/core-chain/publicKey/address/getChainAddress'
import { address } from 'bitcoinjs-lib'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'
process.env.TMPDIR = '/tmp'
const dir = process.argv[2]
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  args: [
    '--disable-extensions-except=' + dir,
    '--load-extension=' + dir,
    '--no-first-run',
    '--disable-background-networking',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
  viewport: { width: 420, height: 760 },
})
const page = await context.newPage()
page.setDefaultTimeout(30000)
const errors: string[] = []
page.on('pageerror', e => errors.push(e.message))
try {
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  await context.route(/^https?:/, r => r.abort())
  await page.goto(new URL('index.html', worker.url()).href)
  await page.waitForFunction(() => document.body.innerText.trim().length > 5)
  const version = await worker.evaluate(
    () => chrome.runtime.getManifest().version
  )
  const { vault, vaultId } = await createSeededVault({ name: 'Swap QA' })
  const walletCore = await initWasm()
  const coins = [chainFeeCoin.Litecoin, chainFeeCoin.Solana].map(c => ({
    ...c,
    address: getChainAddress({
      chain: c.chain,
      walletCore,
      hexChainCode: vault.hexChainCode,
      publicKeys: vault.publicKeys,
    }),
  }))
  const [ltc] = coins
  const target = address.toBase58Check(Buffer.alloc(20, 2), 48)
  const amounts: string[] = []
  const route = {
    routeId: 'test',
    providers: ['NEAR'],
    expectedBuyAmount: '0.224',
    fees: [],
  }
  await worker.evaluate(data => chrome.storage.local.set(data), {
    currentVaultId: vaultId,
    hasFinishedOnboarding: true,
    latestInstalledVersion: version,
    latestMigration: 'removeDuplicateCoins',
    vaults: [{ ...vault, lastPasswordVerificationTime: Date.now() }],
    vaultsCoins: { [vaultId]: coins },
  })
  await page.addLocatorHandler(
    page.getByText('Not now', { exact: true }),
    async () => {
      await page.getByText('Not now', { exact: true }).click()
    }
  )
  await page.route(/^https?:/, r => {
    const req = r.request()
    const path = new URL(req.url()).pathname
    const ok = json => r.fulfill({ json })
    if (path.includes('/simple/price'))
      return ok({ litecoin: { usd: 40 }, solana: { usd: 60 } })
    if (path.includes('/dashboards/address/'))
      return ok({
        data: {
          [ltc.address]: {
            utxo: [
              {
                value: 33269745,
                index: 0,
                block_id: 123,
                transaction_hash: '01'.padStart(64, '0'),
              },
            ],
          },
        },
      })
    if (path.endsWith('/stats'))
      return ok({ data: { suggested_transaction_fee_per_byte_sat: 1 } })
    if (path.endsWith('/v3/quote')) {
      const data = req.postDataJSON()
      amounts.push(data.sellAmount)
      return ok({ routes: [route] })
    }
    if (path.endsWith('/v3/swap'))
      return ok({
        ...route,
        targetAddress: target,
        depositAmount: amounts.at(-1),
      })
    if (path.includes('solana'))
      return ok({
        jsonrpc: '2.0',
        id: req.postDataJSON()?.id,
        result: { context: { slot: 2 }, value: 0 },
      })
    return r.abort()
  })
  await page.reload()
  await page.getByTestId('vault-action-swap').click()
  const field = page.getByTestId('swap-from-amount-input')

  const balance = page
    .getByTestId('swap-from-section')
    .getByText('0.33269745 LTC', { exact: true })
  const next = page.getByTestId('swap-continue')
  await balance.click()
  await expect(field).toHaveValue('0.33266278')
  await expect(next).toBeEnabled({ timeout: 15000 })
  await expect(
    page.getByText('SwapKit (NEAR)', { exact: true }).first()
  ).toBeVisible()
  expect([...new Set(amounts)]).toEqual(['0.33266278'])
  await field.fill('0.33269745')
  await expect(
    page
      .getByText('Not enough balance to pay the network fee', { exact: true })
      .first()
  ).toBeVisible({ timeout: 15000 })
  await expect(next).toBeDisabled()
  await expect(field).toHaveValue('0.33269745')
  await field.fill('0.31')
  await expect(next).toBeEnabled({ timeout: 15000 })
  expect(amounts.at(-1)).toBe('0.31')
  await expect(field).toHaveValue('0.31')
  expect(errors).toEqual([])
  console.log(
    'Market LTC to SOL: fee reserved before quote, full balance blocked, manual input preserved',
    version
  )
} finally {
  await context.close()
}
