// End-to-end planning only. All HTTP, including prices, RPC and swap quotes,
// terminates in the disposable browser. Never open a signing prompt.
import {
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token'
import {
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { initWasm } from '@trustwallet/wallet-core'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { knownTokens } from '@vultisig/core-chain/coin/knownTokens'
import { getChainAddress } from '@vultisig/core-chain/publicKey/address/getChainAddress'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import {
  decodeFunctionData,
  encodeAbiParameters,
  parseAbi,
  parseAbiParameters,
  toHex,
} from 'viem'

import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'

// An empty BSC account, including ERC-20 balances read via Multicall3.
const abi = parseAbi([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success,bytes returnData)[])',
])
const bscRead = (data: `0x${string}`) => {
  const zero = toHex(0n, { size: 32 })
  if (!data?.startsWith('0x82ad56cb')) return zero
  const {
    args: [calls],
  } = decodeFunctionData({ abi, data })
  return encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [
    calls.map(() => [true, zero] as const),
  ])
}
process.env.TMPDIR = '/tmp'
const dir = resolve(process.argv[2])
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  locale: 'en-US',
  args: [
    '--disable-extensions-except=' + dir,
    '--load-extension=' + dir,
    '--no-first-run',
  ],
  viewport: { width: 375, height: 760 },
})
const page = await context.newPage()
page.setDefaultTimeout(15000)
const errors: string[] = []
page.on('pageerror', e => errors.push(e.message))
const magic = page.getByTestId('magic')
try {
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const url = new URL('index.html', worker.url()).href
  await context.route(/^https?:/, route => route.abort())
  await page.goto(url)
  await page.waitForFunction(() => document.body.innerText.trim().length > 5)
  const version = await page.evaluate(
    () => chrome.runtime.getManifest().version
  )
  const { vault, vaultId } = await createSeededVault({ name: 'Gas test' })
  const walletCore = await initWasm()
  const chainAddress = (
    chain: typeof chainFeeCoin.BSC.chain | typeof chainFeeCoin.Solana.chain
  ) =>
    getChainAddress({
      chain,
      walletCore,
      hexChainCode: vault.hexChainCode,
      publicKeys: vault.publicKeys,
    })
  const address = chainAddress(chainFeeCoin.BSC.chain)
  const sol = chainAddress(chainFeeCoin.Solana.chain)
  const token = knownTokens.BSC.find(c => c.ticker === 'USDT')!
  const stablecoins = knownTokens.Solana.filter(
    c => c.ticker === 'USDC' || c.ticker === 'USDT'
  )
  const coins = [
    ...stablecoins.map(c => ({ ...c, address: sol })),
    { ...chainFeeCoin.Solana, address: sol },
    { ...chainFeeCoin.BSC, address },
    { ...token, address },
  ]
  await worker.evaluate(data => chrome.storage.local.set(data), {
    currentVaultId: vaultId,
    hasFinishedOnboarding: true,
    latestInstalledVersion: version,
    latestMigration: 'removeDuplicateCoins',
    vaults: [
      {
        ...vault,
        lastPasswordVerificationTime: Date.now(),
        signers: [...vault.signers, 'Server-0000000000000001'],
      },
    ],
    vaultsCoins: { [vaultId]: coins },
  })
  await page.addLocatorHandler(
    page.getByText('Not now', { exact: true }),
    async () => {
      await page.getByText('Not now', { exact: true }).click()
    }
  )
  const fromPubkey = new PublicKey(sol)
  const toPubkey = new PublicKey(new Uint8Array(32).fill(2))
  const splAccounts = stablecoins.map(coin => ({
    pubkey: getAssociatedTokenAddressSync(
      new PublicKey(coin.id!),
      fromPubkey
    ).toBase58(),
    account: {
      owner: TOKEN_PROGRAM_ID.toBase58(),
      executable: false,
      lamports: 2039280,
      rentEpoch: 1,
      data: {
        program: 'spl-token',
        space: 165,
        parsed: {
          type: 'account',
          info: {
            mint: coin.id,
            owner: sol,
            tokenAmount: { amount: '2000000', decimals: coin.decimals },
          },
        },
      },
    },
  }))
  let scenario: 'normal' | 'costly' | 'unavailable' | 'tight' | 'split' =
    'normal'
  let fasterMint: string | undefined
  let depleted = false
  let requests = 0
  let sent = false
  await page.route(/^https?:/, async route => {
    const q = route.request()
    const { pathname, searchParams } = new URL(q.url())
    const json = (data: unknown) => route.fulfill({ json: data })
    if (pathname.includes('/simple/token_price/'))
      return json({ [token.id!.toLowerCase()]: { usd: 1 } })
    if (pathname.endsWith('/simple/price'))
      return json({
        solana: { usd: 60 },
        'usd-coin': { usd: 1 },
        binancecoin: { usd: 500 },
        tether: { usd: 1 },
      })
    const from = searchParams.get('fromToken')
    const spl =
      scenario === 'split' &&
      splAccounts.find(a => a.account.data.parsed.info.mint === from)
    if (pathname.endsWith('/v1/quote') && (from === 'SOL' || spl)) {
      requests++
      const n = BigInt(searchParams.get('fromAmount')!)
      const to = searchParams.get('toToken')
      const gas = to === 'BNB'
      if (
        (!gas && to?.toLowerCase() !== token.id!.toLowerCase()) ||
        (scenario === 'unavailable' && !gas) ||
        (scenario === 'tight' && gas && n < 2000000n)
      )
        return route.fulfill({
          status: 400,
          json: { code: 1002, message: 'No available quote' },
        })
      const value = spl ? n * 10n ** 12n : n * 60n * 10n ** 9n
      const output = gas
        ? (value * (scenario === 'costly' ? 15n : 97n)) / 50000n
        : (value * 998n) / 1000n
      const message = new TransactionMessage({
        payerKey: fromPubkey,
        recentBlockhash: toPubkey.toBase58(),
        instructions: [
          spl
            ? createTransferInstruction(
                new PublicKey(spl.pubkey),
                toPubkey,
                fromPubkey,
                n
              )
            : SystemProgram.transfer({ fromPubkey, toPubkey, lamports: n }),
        ],
      }).compileToV0Message()
      const data = Buffer.from(
        new VersionedTransaction(message).serialize()
      ).toString('base64')
      return json({
        transactionRequest: { data },
        estimate: {
          toAmount: String(output),
          executionDuration: gas
            ? 60
            : scenario === 'costly'
              ? undefined
              : from === fasterMint
                ? 35
                : 120,
          gasCosts: [{ amount: '5000' }],
          feeCosts: [
            {
              amount: '0',
              token: {
                address: spl ? from : '11111111111111111111111111111111',
                decimals: spl ? 6 : 9,
                chainId: 1151111081099710,
              },
            },
          ],
        },
      })
    }
    if (q.method() === 'POST') {
      const rpc = q.postDataJSON()
      const answer = ({
        method,
        id,
        params,
      }: {
        method: string
        id: string
        params?: { data: `0x${string}`; programId?: string }[]
      }) => {
        if (/^eth_send|^sendTransaction/.test(method)) sent = true
        const answers: Record<string, unknown> = {
          getBalance: {
            context: { slot: 1 },
            value: depleted
              ? 0
              : scenario === 'split'
                ? 65000000
                : scenario === 'tight'
                  ? 121666667
                  : 128333333,
          },
          getTokenAccountsByOwner: {
            context: { slot: 1 },
            value:
              scenario === 'split' &&
              params?.[1]?.programId === TOKEN_PROGRAM_ID.toBase58()
                ? splAccounts
                : [],
          },
          eth_getBalance: '0x0',
          eth_getTransactionCount: '0x0',
          eth_gasPrice: '0x2faf080',
          eth_estimateGas: '0x1d4c0',
          eth_chainId: '0x38',
        }
        const result =
          method === 'eth_call'
            ? bscRead(params![0].data)
            : (answers[method] ?? null)
        return { id, jsonrpc: '2.0', result }
      }
      if (Array.isArray(rpc) && rpc[0]?.method) return json(rpc.map(answer))
      if (rpc?.method) return json(answer(rpc))
    }
    return route.abort()
  })
  await page.reload()
  const shortcut = page.getByTestId('vault-action-magic')
  await shortcut.waitFor()
  const tab = await context.newPage()
  const recipient = '0x74aab10000000000000000000000000000000001'
  await tab.route('https://invoice.test/**', r =>
    r.fulfill({
      contentType: 'text/html',
      body:
        '<section>Invoice. Send exactly 7.000001 USDT. Network: BSC. <p>' +
        recipient +
        '</p></section>',
    })
  )
  await tab.goto('https://invoice.test/pay')
  await tab.bringToFront()
  await shortcut.evaluate(b => b.click())
  await magic.getByTestId('magic-invoice').waitFor()
  const auto = magic.locator('#magic-auto-sign')
  await auto.waitFor()
  const outcomes = (stage: string) =>
    worker.evaluate(async name => {
      const { forgeDiagnostics } =
        await chrome.storage.session.get('forgeDiagnostics')
      return forgeDiagnostics
        .filter((e: { stage: string }) => e.stage === name)
        .map((e: { result: string }) => e.result)
    }, stage)
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '7.000001')
  assert.equal(await magic.locator('textarea').inputValue(), recipient)
  assert.equal(await auto.isChecked(), true)
  assert.equal(await magic.getByRole('alert').count(), 0)
  assert.ok(requests > 0 && requests <= 8)
  const details = magic.getByTestId('magic-gas')
  const estimate = magic.getByTestId('magic-time')
  assert.equal(await estimate.innerText(), '~3m')
  const stepTimes = magic.locator('li small:first-child')
  assert.match(await stepTimes.first().innerText(), /~1m/)
  assert.match(await stepTimes.nth(1).innerText(), /~2m/)
  assert.match(await stepTimes.last().innerText(), /~10s/)
  const start = magic.getByText('Start route', { exact: true })
  const recalculate = magic.getByText('Recalculate', { exact: true })
  const invoice = magic.getByTestId('magic-invoice')
  assert.match(
    await magic.locator('li').first().innerText(),
    /Gas top-up.*\$0\.05/
  )
  await details.locator('summary').click()
  assert.match(await details.innerText(), /Wallet minimum · 0\.00089088 SOL/)
  assert.match(await details.innerText(), /Swap reserve · 0\.00001 SOL/)
  assert.ok(await magic.evaluate(el => el.scrollWidth <= el.clientWidth))

  // A disproportionate exchange loss disables automatic signing.
  requests = 0
  scenario = 'costly'
  await recalculate.click()
  await magic.getByText(/Expensive top-up/).waitFor()
  assert.equal(await estimate.innerText(), 'Unavailable')
  assert.match(await stepTimes.first().innerText(), /~1m/)
  assert.equal(await auto.isChecked(), false)
  assert.equal(await auto.isDisabled(), true)
  assert.match(await magic.getByRole('alert').innerText(), /Expensive top-up/)
  assert.ok(requests > 0 && requests <= 8)

  // Keep an explicit signing opt-out and a non-default buffer across a failed
  // quick search and the one-click switch to extended search.
  scenario = 'normal'
  await recalculate.click()
  await magic.locator('#magic-auto-sign:enabled').waitFor()
  await auto.uncheck()
  const buffer = magic.locator('label.buffer select')
  await buffer.selectOption('100')
  await magic.getByText('Allowed sources', { exact: true }).click()
  const bnb = magic
    .locator('label.source')
    .filter({ hasText: 'BNB' })
    .getByRole('checkbox')
  await bnb.uncheck()
  requests = 0
  scenario = 'unavailable'
  await magic.getByText('Compare routes', { exact: true }).click()
  const expand = magic.getByText('Try Extended search', { exact: true })
  await expand.waitFor()
  assert.equal(await estimate.count(), 0)
  assert.equal(await start.count(), 0)
  assert.match(await magic.innerText(), /Gas shortfall for this transfer.*BNB/)
  assert.ok(requests > 0 && requests <= 8)
  assert.ok(await magic.evaluate(el => el.scrollWidth <= el.clientWidth))

  // $7.30 in SOL. The $0.12 minimum excludes the micro probes, and $0.30
  // would crowd out the buffered invoice. Require a newly sized gas quote.
  requests = 0
  scenario = 'tight'
  await expand.click()
  await start.waitFor()
  assert.ok(requests > 0 && requests <= 30)
  assert.equal(
    await magic
      .getByRole('button', { name: 'Extended', exact: true })
      .getAttribute('aria-pressed'),
    'true'
  )
  assert.equal(await buffer.inputValue(), '100')
  assert.equal(await bnb.isChecked(), false)
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '7.000001')
  assert.equal(await magic.locator('textarea').inputValue(), recipient)
  assert.match(await invoice.innerText(), /invoice\.test/)
  assert.equal(await auto.isEnabled(), true)
  assert.equal(await auto.isChecked(), false)
  assert.match(
    await magic.locator('li').first().innerText(),
    /Gas top-up.*\$0\.1[2-9]/
  )
  assert.equal(await magic.getByRole('alert').count(), 0)
  assert.ok(await magic.evaluate(el => el.scrollWidth <= el.clientWidth))

  // A source spent elsewhere must stop the route before the gas purchase.
  const scope = 'forge.magic.' + vaultId
  const expectStop = async (reason: 'balance-changed' | 'quote-stale') => {
    await tab.bringToFront()
    await start.evaluate(button => button.click())
    await magic.getByText('Details changed. Recalculate the route.').waitFor()
    await page.waitForFunction(
      async code =>
        (await chrome.storage.session.get('forgeDiagnostics')).forgeDiagnostics
          .filter((e: { stage: string }) => e.stage === 'magic.prepare')
          .at(-1)?.result === code,
      reason
    )
    assert.deepEqual(
      await worker.evaluate(key => chrome.storage.session.get(key), scope),
      {}
    )
    assert.equal(await start.count(), 0)
    assert.equal(sent, false)
  }
  depleted = true
  await expectStop('balance-changed')
  depleted = false
  await magic.getByText('Compare routes', { exact: true }).click()
  await start.waitFor()
  assert.equal(await auto.isChecked(), false)

  // Let the quote expire while the invoice itself remains unchanged.
  // Starting a stale route must leave no pending step or signing prompt.
  await page.clock.setFixedTime(new Date(Date.now() + 6 * 60000))
  await expectStop('quote-stale')
  assert.deepEqual(await outcomes('magic.search'), [
    'automatic',
    'manual',
    'manual',
    'manual',
    'manual',
    'manual',
  ])
  // $3.90 in SOL and two $2 stablecoin balances. Both token swaps, the BNB
  // top-up and the final SOL swap need fees from the same Solana account.
  await page.clock.setFixedTime(new Date())
  scenario = 'split'
  requests = 0
  await magic.getByRole('button', { name: 'Quick', exact: true }).click()
  await magic.getByText('Compare routes', { exact: true }).click()
  await expand.waitFor()
  assert.equal(await start.count(), 0)
  assert.ok(requests > 0 && requests <= 8)
  requests = 0
  await expand.click()
  await start.waitFor()
  assert.ok(requests > 0 && requests <= 30)
  assert.equal(await auto.isChecked(), false)
  const legs = magic.locator('li')
  assert.equal(await legs.count(), 5)
  assert.equal(await estimate.innerText(), '~7m')
  const topup = await legs.first().innerText()
  assert.match(topup, /Gas top-up/)
  const swaps = (await legs.allInnerTexts()).slice(1, 4)
  assert.match(swaps.slice(0, 2).join(' '), /USDC · Solana/)
  assert.match(swaps.slice(0, 2).join(' '), /USDT · Solana/)
  assert.match(swaps[2], /SOL · Solana/)
  assert.match(await legs.last().innerText(), /7\.000001 USDT · BSC/)
  await details.locator('summary').click()
  const minimums = details.locator('.gas-row small').filter({
    hasText: 'Wallet minimum',
  })
  assert.deepEqual(await minimums.allInnerTexts(), [
    'Wallet minimum · 0.00089088 SOL',
  ])
  assert.deepEqual(
    await worker.evaluate(key => chrome.storage.session.get(key), scope),
    {}
  )
  assert.ok(await magic.evaluate(el => el.scrollWidth <= el.clientWidth))
  // Change only a later swap source by one base unit, leaving the first
  // swap, both gas balances and the destination intact.
  const later = stablecoins.findIndex(c => !topup.includes(c.ticker))
  assert.ok(later >= 0)
  splAccounts[later].account.data.parsed.info.tokenAmount.amount = '1999999'
  await expectStop('balance-changed')

  // Two equally priced routes. Switching the faster quote must leave the
  // default source alone. Selecting a route uses its already loaded times.
  for (const account of splAccounts)
    account.account.data.parsed.info.tokenAmount.amount = '9000000'
  await magic.getByRole('button', { name: 'Quick', exact: true }).click()
  const chooser = magic.locator('select').filter({ hasText: '#1' })
  let firstSource: string | undefined
  for (const coin of stablecoins) {
    fasterMint = coin.id
    requests = 0
    const search = firstSource ? recalculate : magic.getByText('Compare routes')
    await search.click()
    await chooser.waitFor()
    assert.equal(await chooser.inputValue(), '0')
    const source = legs.nth(1).locator('b')
    firstSource ??= await source.innerText()
    assert.equal(await source.innerText(), firstSource)
    const count = requests
    assert.ok(count > 0 && count <= 8)
    const times = []
    for (const option of ['0', '1']) {
      await chooser.selectOption(option)
      const faster = (await source.innerText()).includes(coin.ticker)
      const time = await estimate.innerText()
      assert.equal(time, faster ? '~2m' : '~3m')
      times.push(time)
    }
    assert.equal(new Set(times).size, 2)
    assert.equal(requests, count)
    assert.equal(await auto.isChecked(), false)
  }
  // Opening Magic directly should also offer a draft. Reusing the same
  // origin and details on a different order cannot authorize its import.
  await page.evaluate(() => chrome.storage.local.remove('persistedView'))
  await page.reload()
  await shortcut.waitFor()
  await tab.locator('section').evaluate((el, to) => {
    el.textContent = 'Pay 7.000001 USDT to ' + to
  }, recipient)
  await tab.bringToFront()
  await shortcut.evaluate(b => b.click())
  const draft = magic.getByTestId('magic-draft')
  const network = draft.getByText('USDT · BSC', { exact: true })
  await network.waitFor()
  assert.equal(
    await draft.getByText('USDT · Solana', { exact: true }).count(),
    0
  )
  assert.ok(await magic.evaluate(el => el.scrollWidth <= el.clientWidth))
  await tab.evaluate(() => history.pushState(null, '', '/another-order'))
  await network.evaluate(b => b.click())
  await magic.getByText(/The invoice changed/).waitFor()
  assert.equal(await magic.locator('textarea').inputValue(), '')
  await magic.getByText('Read invoice from tab').evaluate(b => b.click())
  requests = 0
  await network.evaluate(b => b.click())
  await magic.getByText(/Draft only/).waitFor()
  assert.equal(await magic.locator('textarea').inputValue(), recipient)
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '7.000001')
  assert.equal(await invoice.count(), 0)
  assert.equal(requests, 0)
  await magic.getByText('Compare routes', { exact: true }).click()
  await start.waitFor()
  assert.ok(requests > 0)
  assert.equal(await auto.isDisabled(), true)
  assert.equal(await auto.isChecked(), false)
  assert.equal(await magic.getByText('Sign and pay').count(), 0)
  assert.deepEqual(
    await worker.evaluate(key => chrome.storage.session.get(key), scope),
    {}
  )
  console.log(
    'Draft bound to the original order. Route comparison is manual and Auto Fast Sign stays off'
  )
  assert.equal(sent, false)
  assert.deepEqual(errors, [])
  console.log(
    'Magic gas, fee warning, tight invoice, Extended retry, balance change, quote expiry, split funding and route timing OK'
  )
} finally {
  await context.close()
}
