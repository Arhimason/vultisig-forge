// Disposable profile. All requests intercepted. Stop before signing.
import { initWasm } from '@trustwallet/wallet-core'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { getChainAddress } from '@vultisig/core-chain/publicKey/address/getChainAddress'
import {
  parseEther,
  toHex,
  parseAbi,
  decodeFunctionData,
  encodeAbiParameters,
  parseAbiParameters,
} from 'viem'
import { address } from 'bitcoinjs-lib'
import { expect } from '@playwright/test'
import { chromium } from 'playwright'
import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'
process.env.TMPDIR = '/tmp'
const dir = process.argv[2]
const scenario = process.argv[3]
expect(['Litecoin', 'BSC', 'Limit']).toContain(scenario)
const bsc = scenario !== 'Litecoin'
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
  const coins = [
    bsc ? chainFeeCoin.BSC : chainFeeCoin.Litecoin,
    chainFeeCoin.Solana,
  ].map(c => ({
    ...c,
    address: getChainAddress({
      chain: c.chain,
      walletCore,
      hexChainCode: vault.hexChainCode,
      publicKeys: vault.publicKeys,
    }),
  }))
  const [source] = coins
  const target = bsc
    ? '0x' + '22'.repeat(20)
    : address.toBase58Check(Buffer.alloc(20, 2), 48)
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
  const abi = parseAbi([
    'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success,bytes returnData)[])',
  ])
  const wei = 10n ** 18n
  let gasPrice = 1000000000n
  const rpc = ({ id, method, params }) => {
    const reply = result => ({ jsonrpc: '2.0', id, result })
    if (method === 'eth_call') {
      const data = params[0].data
      if (data.startsWith('0x82ad56cb')) {
        const {
          args: [calls],
        } = decodeFunctionData({ abi, data })
        return reply(
          encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [
            calls.map(() => [true, toHex(wei, { size: 32 })] as const),
          ])
        )
      }
      return reply(toHex(0n, { size: 32 }))
    }
    if (method === 'eth_getBalance') return reply(toHex(wei))
    if (method === 'eth_getTransactionCount') return reply('0x1')
    if (method === 'eth_gasPrice') return reply(toHex(gasPrice))
    if (method === 'eth_estimateGas') return reply(toHex(100000n))
    if (method === 'eth_chainId') return reply('0x38')
    throw new Error('Unexpected RPC ' + method)
  }

  // Hold the first affordability check until after a manual edit.
  const blocked = Promise.withResolvers<void>()
  let checking = false
  await page.route(/^https?:/, async r => {
    const req = r.request()
    const path = new URL(req.url()).pathname
    const ok = json => r.fulfill({ json })
    if (scenario === 'Limit') {
      if (path.endsWith('/EnableAdvSwapQueue')) return r.fulfill({ body: '1' })
      if (path.endsWith('/inbound_addresses'))
        return ok([
          { chain: 'BSC', address: target },
          { chain: 'SOL', address: coins[1].address },
        ])
      if (path.endsWith('/quote/swap'))
        return ok({
          expected_amount_out: new URL(req.url()).searchParams.get('amount'),
        })
    }
    if (path.includes('/simple/price'))
      return ok({
        binancecoin: { usd: 40 },
        litecoin: { usd: 40 },
        solana: { usd: 60 },
      })
    if (path.includes('/dashboards/address/'))
      return ok({
        data: {
          [source.address]: {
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
    if (bsc && path.endsWith('/v3/swap'))
      return ok({
        ...route,
        targetAddress: target,
        tx: {
          from: source.address,
          to: target,
          gasLimit: '150000',
          value: parseEther(amounts.at(-1)!).toString(),
          data: '0x',
        },
      })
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
    if (bsc && path.includes('/evm/address/scan'))
      return ok({ result_type: 'Benign', features: [] })
    if (bsc && path.includes('/evm/json-rpc/scan'))
      return ok({ validation: { result_type: 'Benign' } })
    if (bsc && req.method() === 'POST' && req.postData()?.includes('eth_')) {
      const body = req.postDataJSON()
      if (amounts.length && req.postData()?.includes('eth_getBalance')) {
        checking = true
        await blocked.promise
      }
      return ok(Array.isArray(body) ? body.map(rpc) : rpc(body))
    }
    return r.abort()
  })
  await page.reload()
  await page.getByTestId('vault-action-swap').click()
  const field = page.getByTestId('swap-from-amount-input')

  const balance = page
    .getByTestId('swap-from-section')
    .getByText(bsc ? '1 BNB' : '0.33269745 LTC', { exact: true })
  const next = page.getByTestId('swap-continue')
  if (scenario === 'Limit') {
    blocked.resolve()
    await page.getByText('Limit', { exact: true }).first().click()
    await page.getByTestId('limit-execute-expand').waitFor()
    await balance.click()
    await expect(field).toHaveValue('0.99988')
    // The order costs 0.0001 BNB. Explain the deficit before asking for consent.
    await field.fill('0.999900000000000001')
    await page.getByTestId('limit-execute-expand').click()
    await page.getByTestId('limit-unit-asset').click()
    await page.getByTestId('limit-price-input').fill('1.2')
    await page.getByTestId('limit-place-order').click()
    await page.getByText('Swap overview', { exact: true }).first().waitFor()
    await expect(
      page.getByText(/0\.000000000000000001 BNB/).first()
    ).toBeVisible({ timeout: 15000 })
    await expect(page.getByText('Failed to load', { exact: true })).toHaveCount(
      0
    )
    const confirm = page.getByRole('checkbox', {
      name: 'The order details are correct',
    })
    await expect(confirm).not.toBeChecked()
    await page
      .getByText('The order details are correct', { exact: true })
      .click()
    await expect(confirm).toBeChecked()
    await expect(
      page.getByRole('button', { name: 'Sign Transaction', exact: true })
    ).toBeDisabled()
    console.log(
      'Limit shows the shortfall before consent and blocks signing',
      version
    )
  } else if (bsc) {
    await balance.click()
    await expect.poll(() => checking, { timeout: 15000 }).toBe(true)
    await expect(field).toHaveValue('0.99988')
    await expect(next).toBeDisabled()
    await field.fill('0.4')
    blocked.resolve()
    await expect(next).toBeEnabled({ timeout: 15000 })
    await expect(field).toHaveValue('0.4')
    expect(amounts.at(-1)).toBe('0.4')
    await balance.click()
    await expect(field).toHaveValue('0.999835', { timeout: 15000 })
    await expect(next).toBeEnabled({ timeout: 15000 })
    expect(amounts.at(-1)).toBe('0.999835')
    expect(amounts).not.toContain('1')
    await field.fill('0.9999')
    await expect(page.getByText(/0\.000065 BNB/).first()).toBeVisible({
      timeout: 15000,
    })
    await expect(next).toBeDisabled()
    await expect(field).toHaveValue('0.9999')
    await field.fill('0.9998')
    await expect(next).toBeEnabled({ timeout: 15000 })
    expect(amounts.at(-1)).toBe('0.9998')
    console.log(
      'Market BNB to SOL, delayed response, route correction and exact shortfall',
      version
    )

    // A new price invalidates the previous quote. Never silently resize a typed amount.
    const before = amounts.length
    gasPrice *= 2n
    await expect
      .poll(() => amounts.length, { timeout: 78000 })
      .toBeGreaterThan(before)
    await expect(page.getByText(/0\.00013 BNB/).first()).toBeVisible({
      timeout: 15000,
    })
    await expect(next).toBeDisabled()
    await expect(field).toHaveValue('0.9998')
    await balance.click()
    await expect(field).toHaveValue('0.99967', { timeout: 15000 })
    await expect(next).toBeEnabled({ timeout: 15000 })
    expect(amounts.at(-1)).toBe('0.99967')
    await next.click()
    await expect(
      page.getByText('Swap overview', { exact: true }).first()
    ).toBeVisible({ timeout: 15000 })
    console.log(
      'BNB price refreshed and corrected quote reached review',
      version
    )
  } else {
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
    console.log(
      'Market LTC to SOL: fee reserved before quote, full balance blocked, manual input preserved',
      version
    )
  }
  expect(errors).toEqual([])
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(-600), errors)
  throw error
} finally {
  await context.close()
}
