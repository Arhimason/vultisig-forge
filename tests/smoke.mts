// Run against a built extension and an ephemeral Chrome profile. No production vaults.
import {
  decodeFunctionData,
  encodeFunctionData,
  parseAbi,
  encodeAbiParameters,
  parseAbiParameters,
  toHex,
} from 'viem'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import qrcode from 'qrcode-generator'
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
  await page.route(/\/simple\/price/, route =>
    route.fulfill({ json: { ethereum: { usd: 1000 }, 'usd-coin': { usd: 1 } } })
  )
  await page.route(/\/1inch\//, route => {
    const amount = new URL(route.request().url()).searchParams.get('amount')
    if (!amount) return route.abort()
    return route.fulfill({
      json: {
        dstAmount: String(BigInt(amount) / 10n ** 9n),
        tx: {
          to: '0x111111125421ca6dc452d289314280a0f8842a65',
          from: address,
          value: amount,
          data: encodeFunctionData({
            abi: parseAbi([
              'function swap(address executor, (address srcToken, address dstToken, address srcReceiver, address dstReceiver, uint256 amount, uint256 minReturnAmount, uint256 flags) desc, bytes data) payable returns (uint256 returnAmount, uint256 spentAmount)',
            ]),
            functionName: 'swap',
            args: [
              address,
              {
                srcToken: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
                dstToken: coins[1].id,
                srcReceiver: address,
                dstReceiver: address,
                amount: BigInt(amount),
                minReturnAmount: BigInt(amount) / 10n ** 9n,
                flags: 0n,
              },
              '0x',
            ],
          }),
        },
      },
    })
  })
  // Local RPC fixture only, never reach signing.
  let tokenBalance = 0n
  let receiptReady = false
  const ethBalance = toHex(10n ** 18n, { size: 32 })
  const abi = parseAbi([
    'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success,bytes returnData)[])',
  ])
  const batch = (data: `0x${string}`) => {
    const {
      args: [calls],
    } = decodeFunctionData({ abi, data })
    return encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [
      calls.map(
        ({ callData }) =>
          [
            true,
            callData.startsWith('0x4d2301cc')
              ? ethBalance
              : toHex(tokenBalance, { size: 32 }),
          ] as const
      ),
    ])
  }
  await page.route(/\/eth\/?$/, async route => {
    const data = route.request().postDataJSON()
    const answer = ({
      id,
      method,
      params,
    }: {
      id: number
      method: string
      params?: { data?: `0x${string}` }[]
    }) => ({
      jsonrpc: '2.0',
      id,
      result:
        method === 'eth_getBlockByNumber'
          ? { baseFeePerGas: '0x3b9aca00', transactions: [], number: '0x1' }
          : method === 'eth_feeHistory'
            ? {
                baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'],
                gasUsedRatio: [0.1],
                oldestBlock: '0x1',
                reward: [['0x1']],
              }
            : method === 'eth_estimateGas'
              ? '0x10000'
              : method === 'eth_getTransactionReceipt'
                ? receiptReady
                  ? {
                      status: '0x1',
                      gasUsed: '0x5208',
                      effectiveGasPrice: '0x3b9aca00',
                      logs: [],
                      type: '0x2',
                    }
                  : null
                : method === 'eth_call'
                  ? params?.[0]?.data?.startsWith('0x82ad56cb')
                    ? batch(params[0].data)
                    : toHex(tokenBalance, { size: 32 })
                  : method === 'eth_getBalance'
                    ? '0xde0b6b3a7640000'
                    : method === 'eth_gasPrice'
                      ? '0x3b9aca00'
                      : method === 'eth_chainId'
                        ? '0x1'
                        : '0x0',
    })
    await route.fulfill({
      json: Array.isArray(data) ? data.map(answer) : answer(data),
    })
  })
  await page.reload()
  const magic = page.getByTestId('magic')
  const shortcut = page.getByTestId('vault-action-magic')
  const swap = page.getByTestId('vault-action-swap')
  await shortcut.waitFor()
  for (const width of [375, 420]) {
    await page.setViewportSize({ width, height: 760 })
    const left = await shortcut.boundingBox()
    const right = await swap.boundingBox()
    const purple = await shortcut.evaluate(
      el => getComputedStyle(el).backgroundColor
    )
    assert.equal(purple, 'rgb(121, 61, 224)')
    assert.notEqual(
      purple,
      await swap.evaluate(el => getComputedStyle(el).backgroundColor)
    )
    const end = await page.getByTestId('vault-action-receive').boundingBox()
    assert.ok(left && right && end)
    assert.ok(
      left.x + left.width <= right.x && left.y === right.y && end.y === left.y
    )
  }
  const recipient = '0x74aab10000000000000000000000000000000001'
  await shortcut.click({ trial: true })
  const invoiceTab = await context.newPage()
  await invoiceTab.route('https://invoice.test/**', route =>
    route.fulfill({
      contentType: 'text/html',
      body: `<section>Choose 5 USDC or 10 USDT on Polygon</section>
        <section><h1>Invoice</h1><p id="sum">Send exactly 0.125 ETH</p>
        <span>28:35 left</span><p>Network: Ethereum. Do not send this invoice on Polygon.</p>
        <div style="overflow-wrap:anywhere">${recipient}</div>
        <div hidden>Pay 2 USDC on Base</div><div id="code"></div>
        <label>Transaction reference, if confirmation is delayed<input></label></section>
        <section>History: 2 ETH Paid, 6 USDT Expired</section>`,
    })
  )
  await invoiceTab.goto('https://invoice.test/pay?private')
  const invoiceSession = await context.newCDPSession(invoiceTab)
  const invoiceLabel = (name: string) =>
    expect
      .poll(async () => {
        const { nodes } = await invoiceSession.send(
          'Accessibility.getFullAXTree'
        )
        return nodes.find(n => n.role?.value === 'button')?.name?.value
      })
      .toBe(name)
  const enter = async () => {
    await invoiceTab.bringToFront()
    await shortcut.evaluate(button => button.click())
    await magic.getByPlaceholder('0.00').waitFor()
  }
  const home = async () => {
    await page.evaluate(() => chrome.storage.local.remove('persistedView'))
    await page.reload()
    await shortcut.waitFor()
  }
  await enter()
  const detected = magic.getByTestId('magic-invoice')
  await detected.waitFor()
  assert.equal(
    await detected.innerText(),
    'Invoice from · https://invoice.test'
  )
  assert.equal(await magic.locator('textarea').inputValue(), recipient)
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '0.125')
  const launch = magic.getByText('Start route')
  await launch.waitFor()
  await invoiceLabel('Review route in Magic')
  const estimate = magic.getByTestId('magic-time')
  assert.equal(await estimate.innerText(), '~30s')
  const gasDetails = magic.getByTestId('magic-gas')
  assert.equal(await gasDetails.evaluate(el => el.hasAttribute('open')), false)
  await gasDetails.locator('summary').click()
  assert.match(await gasDetails.innerText(), /Send reserve · 0\.\d+ ETH/)
  assert.doesNotMatch(await gasDetails.innerText(), /Swap reserve/)
  await gasDetails.locator('summary').click()
  await invoiceTab
    .locator('#sum')
    .evaluate(el => (el.textContent = 'Pay 0.2 ETH'))
  await page.bringToFront()
  await launch.evaluate(button => button.click())
  await magic.getByText(/Could not verify this invoice/).waitFor()
  assert.equal(
    await page.getByRole('dialog', { name: /send overview/i }).count(),
    0
  )
  // An extension opened as a test tab lacks the toolbar gesture for activeTab.
  // Supply the fixture pixels only. The content script and ZXing run normally.
  const withQR = async (address: string) => {
    await home()
    const qr = qrcode(0, 'M')
    qr.addData(address)
    qr.make()
    await invoiceTab
      .locator('#code')
      .evaluate((el, svg) => (el.innerHTML = svg), qr.createSvgTag(5, 20))
    await invoiceTab.bringToFront()
    const pixels = await invoiceTab.screenshot()
    await page.evaluate(
      data => {
        chrome.tabs.captureVisibleTab = async () => data
      },
      'data:image/png;base64,' + pixels.toString('base64')
    )
    await enter()
  }
  await withQR(recipient)
  await detected.filter({ hasText: /QR/ }).waitFor()
  await launch.waitFor()
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '0.2')
  await page.bringToFront()
  await page.evaluate(() => {
    const capture = chrome.tabs.captureVisibleTab
    chrome.tabs.captureVisibleTab = async (...args) => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      })
      if (!tab.url?.startsWith('https://invoice.test/'))
        document.body.dataset.wrongCapture = 'yes'
      return capture(...args)
    }
  })
  await launch.click()
  await magic.getByText(/Payment paused/).waitFor()
  assert.equal(
    await page.locator('body').getAttribute('data-wrong-capture'),
    null
  )
  await magic.getByText('Show payment tab').click()
  await page.waitForFunction(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    return tab.url?.startsWith('https://invoice.test/')
  })
  const recalculate = magic.getByRole('button', {
    name: 'Recalculate',
    exact: true,
  })
  await invoiceLabel('Paused · Check Magic')
  await recalculate.evaluate(el => el.click())
  await launch.waitFor()
  await invoiceLabel('Review route in Magic')
  // A failed capture while still on the invoice must not suggest switching tabs.
  await page.evaluate(() => {
    const capture = chrome.tabs.captureVisibleTab
    let failures = 0
    chrome.tabs.captureVisibleTab = async (...args) => {
      if (++failures <= 2) throw Error('Image could not be captured.')
      return capture(...args)
    }
  })
  await launch.evaluate(el => el.click())
  await magic
    .getByRole('alert')
    .filter({ hasText: /could not read the invoice/ })
    .waitFor()
  assert.equal(await magic.getByText('Show payment tab').count(), 0)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await recalculate.evaluate(el => el.click())
  await launch.waitFor()
  // Chrome sets the entire tab to loading while a subframe is pending.
  const widget = Promise.withResolvers<void>()
  await invoiceTab.route('https://invoice.test/widget', async route => {
    await widget.promise
    await route.fulfill({ contentType: 'text/html', body: 'widget' })
  })
  await invoiceTab.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.src = '/widget'
    document.body.append(frame)
  })
  await page.waitForFunction(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    return (
      tab.url?.startsWith('https://invoice.test/') && tab.status === 'loading'
    )
  })
  try {
    await launch.evaluate(el => el.click())
    await page.waitForFunction(
      async () => {
        const { forgeDiagnostics } =
          await chrome.storage.session.get('forgeDiagnostics')
        return forgeDiagnostics?.some(
          row => row.stage === 'magic.invoice' && row.result === 'retryable'
        )
      },
      null,
      { polling: 40, timeout: 4500 }
    )
  } finally {
    widget.resolve()
  }
  await page.getByRole('dialog', { name: /send overview/i }).waitFor()
  await invoiceLabel('Confirm in Magic')
  await page.waitForFunction(async () => {
    const { forgeDiagnostics } =
      await chrome.storage.session.get('forgeDiagnostics')
    return forgeDiagnostics.some(
      row =>
        row.stage === 'magic.recheck' && row.result === 'ok' && row.ms >= 1000
    )
  })
  const { forgeDiagnostics } = await worker.evaluate(() =>
    chrome.storage.session.get('forgeDiagnostics')
  )
  const checks = forgeDiagnostics.map(row => row.stage + ' ' + row.result)
  assert.ok(checks.includes('magic.qr inactive'))
  assert.ok(checks.includes('magic.qr capture-failed'))
  assert.ok(checks.includes('magic.invoice loading-active'))
  assert.doesNotMatch(
    JSON.stringify(forgeDiagnostics),
    /invoice\.test|Image could not be captured/
  )
  await worker.evaluate(
    k => chrome.storage.session.remove(k),
    'forge.magic.' + vaultId
  )
  console.log(
    'QR paused off-tab, active capture errors stayed on the invoice, widget load recovered before review OK'
  )
  await withQR(recipient.slice(0, -1) + '2')
  // Allow the full 4.5 s scan deadline before asserting a negative result.
  await page.waitForTimeout(4600)
  assert.equal(await detected.count(), 0)
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '')
  assert.equal(await magic.locator('textarea').inputValue(), '')
  const reread = magic.getByRole('button', { name: 'Read invoice from tab' })
  const readAgain = async () => {
    await invoiceTab.bringToFront()
    await reread.evaluate(button => button.click())
  }
  await readAgain()
  await expect(magic.getByRole('status')).toContainText('recipient address')
  assert.equal(await detected.count(), 0)
  // The same QR rules apply when a missing network requires a draft.
  const instruction = invoiceTab.locator('#sum + span + p')
  const original = await instruction.innerText()
  await instruction.evaluate(el => (el.textContent = 'Choose a network'))
  await invoiceLabel('Check details in Magic')
  const conflict = await invoiceTab.screenshot()
  await readAgain()
  await expect(magic.getByRole('status')).toContainText('single payment')
  const draft = magic.getByTestId('magic-draft')
  assert.equal(await draft.count(), 0)
  await withQR(recipient)
  await expect(draft).toContainText(recipient)
  await page.evaluate(data => {
    chrome.tabs.captureVisibleTab = async () => data
  }, 'data:image/png;base64,' + conflict.toString('base64'))
  await draft.getByText('ETH · Ethereum').evaluate(button => button.click())
  await expect(magic.getByRole('status')).toContainText('The invoice changed')
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '')
  assert.equal(await magic.locator('textarea').inputValue(), '')
  await instruction.evaluate((el, text) => (el.textContent = text), original)
  console.log('A conflicting QR blocks both draft discovery and import')
  await invoiceTab.locator('#code').evaluate(el => el.replaceChildren())
  // Hold back a valid second read. Manual typing must win even if both
  // reads were correct and the user stays on the same payment page.
  await page.evaluate(() => {
    const query = chrome.tabs.query
    let queries = 0
    chrome.tabs.query = async (...args) => {
      const tabs = await query(...args)
      if (args[0]?.active && args[0]?.currentWindow && ++queries === 2) {
        chrome.tabs.query = query
        await new Promise<void>(resolve => {
          document.body.dataset.received = tabs[0]?.url?.startsWith(
            'https://invoice.test/'
          )
            ? 'yes'
            : 'no'
          document.addEventListener('continueRead', () => resolve(), {
            once: true,
          })
        })
        setTimeout(() => {
          document.body.dataset.delivered = 'yes'
        }, 0)
      }
      return tabs
    }
  })
  await readAgain()
  await expect(page.locator('body')).toHaveAttribute('data-received', 'yes')
  const manual = magic.getByPlaceholder('0.00')
  await manual.fill('0.31')
  await page.evaluate(() => document.dispatchEvent(new Event('continueRead')))
  await expect(page.locator('body')).toHaveAttribute('data-delivered', 'yes')
  assert.equal(await manual.inputValue(), '0.31')
  assert.equal(await detected.count(), 0)
  assert.equal(await reread.count(), 0)
  await manual.fill('')
  await readAgain()
  await detected.waitFor()
  assert.equal(await magic.getByPlaceholder('0.00').inputValue(), '0.2')
  assert.equal(await magic.locator('textarea').inputValue(), recipient)
  assert.equal(await reread.count(), 0)
  console.log(
    'Conflicting QR explained, original tab reread from the empty form'
  )
  await invoiceTab.close()
  await page.bringToFront()
  await home()
  console.log(
    'Purple Magic, active invoice, changed amount and matching/conflicting QR OK'
  )
  await shortcut.click()
  await magic.getByPlaceholder('0.00').waitFor()
  console.log('Magic left of Swap on home, direct entry at popup width OK')
  const quick = magic.getByRole('button', { name: 'Quick' })
  assert.equal(await quick.getAttribute('aria-pressed'), 'true')
  await magic.getByRole('button', { name: 'Extended' }).click()
  assert.equal(await quick.getAttribute('aria-pressed'), 'false')
  await quick.click()
  assert.equal(await magic.locator('select').last().inputValue(), '50')
  await magic.getByPlaceholder('0.00').fill('0.123456789012345678')
  const compare = magic.getByText('Compare routes')
  await magic.locator('textarea').fill('bad')
  await compare.click()
  await magic.getByRole('alert').waitFor()
  await magic.getByText('Top up my wallet').click()
  await compare.click()
  await magic.getByText('Your target balance is available.').waitFor()
  assert.equal(await estimate.count(), 0)
  await magic.getByText('Pay an address').click()
  await magic.locator('textarea').fill(recipient)
  await compare.click()
  const start = magic.getByText('Start route')
  const sendReview = page.getByRole('dialog', { name: /send overview/i })
  const swapReview = page.getByRole('dialog', { name: /swap overview/i })
  const scope = 'forge.magic.' + vaultId
  const reloadMagic = async () => {
    await page.evaluate(() => chrome.storage.local.remove('persistedView'))
    await page.reload()
    await page.getByTestId('vault-action-swap').click()
    await page.getByRole('tab', { name: /Magic/ }).click()
    await magic.waitFor()
  }
  await start.click()
  await sendReview.waitFor()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Sign Transaction' })
    .and(page.locator(':enabled'))
    .waitFor({ timeout: 30000 })

  assert.equal(await page.getByTestId('send-form').count(), 0)
  await reloadMagic()
  await magic.getByText('Route paused before signing.').waitFor()
  const timer = magic.getByRole('timer')
  assert.equal(await timer.count(), 0)
  await magic.getByText(recipient).waitFor()
  assert.match(await magic.innerText(), /0\.123456789012345678/)
  await magic.getByText('Clear this task').click()
  await magic.getByText('Clear this task ?').click()
  await compare.waitFor()
  console.log(
    'Magic direct payment review, invalid recipient and interrupted review OK'
  )
  await magic.getByTestId('coin-selector-trigger').click()
  await page.getByTestId('coin-option-USDC').click()
  await magic.getByPlaceholder('0.00').fill('100')
  await compare.click()
  await gasDetails.locator('summary').click()
  const gasText = await gasDetails.innerText()
  assert.equal(await estimate.innerText(), '~1m')
  assert.match(gasText, /Swap reserve · 0\.00055 ETH/)
  assert.match(gasText, /Send reserve · 0\.\d+ ETH/)
  assert.match(gasText, /Estimated balance after route ≈ 0\.89\d+ ETH/)
  assert.ok(await gasDetails.evaluate(el => el.scrollWidth <= el.clientWidth))
  await start.click()
  await swapReview.waitFor()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Sign Transaction' })
    .and(page.locator(':enabled'))
    .waitFor({ timeout: 30000 })

  assert.equal(await page.getByTestId('swap-form').count(), 0)
  assert.match(await swapReview.innerText(), /0\.1005\s*ETH/)
  // Bind the synthetic broadcast below to a real, subsequently inactive page.
  const bill = await context.newPage()
  await bill.route('https://invoice.test/token', route =>
    route.fulfill({
      contentType: 'text/html',
      body: `<section>Send exactly 100 USDC on Ethereum<p style="overflow-wrap:anywhere">${recipient}</p></section>`,
    })
  )
  await bill.goto('https://invoice.test/token')
  await bill.locator('[data-vultisig-magic]').waitFor()
  const source = await page.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const snapshot = await chrome.tabs.sendMessage(
      tab.id!,
      'forge.magic.invoice',
      { frameId: 0 }
    )
    return {
      tab: tab.id,
      documentKey: snapshot.documentKey,
      origin: 'https://invoice.test',
      qr: false,
    }
  })
  // Simulate a resumed broadcast in the disposable session only. No passwords,
  // signatures, live RPC or production hooks in the extension.
  const origin = Date.now()
  const at = (seconds: number) =>
    page.clock.setFixedTime(new Date(origin + seconds * 1000))
  const simulateBroadcast = async (digit: string, seconds: number) => {
    const entry = await worker.evaluate(
      async key => (await chrome.storage.session.get(key))[key],
      scope
    )
    assert.equal(entry.phase, 'review')
    await worker.evaluate(
      ({ key, entry }) => chrome.storage.session.set({ [key]: entry }),
      {
        key: scope,
        entry: {
          ...entry,
          goal: { ...entry.goal, source },
          phase: 'waiting',
          id: 'test-' + digit,
          leg: {
            ...entry.leg,
            sentAt: origin + seconds * 1000,
            hashes: ['0x' + digit.repeat(64)],
          },
        },
      }
    )
    await reloadMagic()
    return entry
  }
  await at(10)
  const trade = await simulateBroadcast('1', 0)
  assert.equal(trade.leg.input, '100500000000000000')
  assert.equal(trade.leg.credit.expected, '100500000')
  const waiting = magic.getByText(/Checking network confirmation/)
  await waiting.waitFor()
  assert.equal(await timer.innerText(), 'Remaining ~50s · Elapsed 00:10')
  // The swap is late, even with time left in the budget for the final send.
  await at(31)
  await timer.filter({ hasText: 'Taking longer than estimated' }).waitFor()
  assert.equal(
    await timer.innerText(),
    'Taking longer than estimated · Elapsed 00:31'
  )
  assert.equal(await magic.getByTestId('magic-total').count(), 0)
  const hasMotion = () =>
    magic
      .locator('header')
      .evaluate(header =>
        header
          .getAnimations({ subtree: true })
          .some(a => a.playState === 'running')
      )
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal(await hasMotion(), true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await hasMotion(), false)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.bringToFront()
  assert.equal(
    await page.evaluate(
      async id => (await chrome.tabs.get(id)).active,
      source.tab
    ),
    false
  )
  tokenBalance = 100500000n
  receiptReady = true
  await sendReview.waitFor({ timeout: 15000 })
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Sign Transaction' })
    .and(page.locator(':enabled'))
    .waitFor({ timeout: 30000 })

  receiptReady = false
  await at(55)
  const payment = await simulateBroadcast('2', 45)
  assert.equal(payment.leg.input, '100000000')
  assert.equal(payment.goal.address, recipient)
  assert.equal(payment.history.length, 1)
  assert.deepEqual(payment.goal.source, source)
  await bill.close()
  await waiting.waitFor()
  assert.equal(await timer.innerText(), 'Remaining ~20s · Elapsed 00:55')
  assert.equal(await hasMotion(), true)
  await magic.getByText('Transaction hash', { exact: true }).click()
  await magic.getByText('0x' + '2'.repeat(64), { exact: true }).waitFor()
  assert.equal(await magic.getByTestId('magic-total').count(), 0)
  receiptReady = true
  const total = magic.getByTestId('magic-total')
  await total.waitFor({ timeout: 12000 })
  assert.equal(await timer.count(), 0)
  await at(90)
  assert.match(await total.innerText(), /Elapsed 00:55/)
  await page.clock.setFixedTime(new Date())
  assert.equal(await hasMotion(), false)
  assert.match(await total.innerText(), /\$0\.042\s*·\s*0\.042%/)
  assert.equal(await magic.locator('details[open]').count(), 0)
  await magic.getByText(/Route details/).click()
  assert.match(await magic.innerText(), /00:31/)
  assert.match(await magic.innerText(), /00:10/)
  await magic
    .getByText(/Fees and transaction hashes/)
    .last()
    .click()
  await magic.getByText('Tx · 0x' + '2'.repeat(64)).waitFor()
  await magic.getByText('New route').click()
  await compare.waitFor()
  console.log(
    'Magic wallet picker, buffered swap, automatic payment review and collapsed cost receipt OK'
  )
  // Resume a second synthetic source transaction. The first five minutes
  // must never trigger another swap. Checking again only reads the saved hash.
  receiptReady = false
  await worker.evaluate(
    ({ key, entry }) => chrome.storage.session.set({ [key]: entry }),
    {
      key: scope,
      entry: {
        ...trade,
        id: 'less-than-quoted',
        phase: 'waiting',
        leg: {
          ...trade.leg,
          provider: '1inch',
          hashes: ['0x' + '3'.repeat(64)],
          credit: { ...trade.leg.credit, expected: '104300000' },
        },
      },
    }
  )
  await at(100)
  await reloadMagic()
  await waiting.waitFor()
  await at(410)
  const again = magic.getByText('Check transaction again')
  await again.waitFor()
  const saved = async () =>
    worker.evaluate(async k => (await chrome.storage.session.get(k))[k], scope)
  assert.equal((await saved()).phase, 'waiting')
  assert.equal((await saved()).leg.hashes[0], '0x' + '3'.repeat(64))
  receiptReady = true
  await again.click()
  await page.getByText('Review next step').waitFor()
  const recovered = await saved()
  assert.equal(recovered.history[0].received, '100500000')
  assert.equal(recovered.history[0].payoutConfirmed, true)
  assert.equal(recovered.leg.kind, 'send')
  assert.equal(recovered.leg.input, '100000000')
  assert.equal(recovered.goal.address, recipient)
  await page.getByText(/Route details/).click()
  await page.getByText(/Below quote/).waitFor()
  await page.getByText('Cancel', { exact: true }).click()
  await magic.getByText('Clear this task').click()
  await magic.getByText('Clear this task ?').click()
  await page.clock.setFixedTime(new Date())
  console.log(
    'Delayed confirmation, same-hash retry and short payout review OK'
  )
  await page.getByRole('tab', { name: /Market/i }).click()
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
  await worker.evaluate(() => chrome.storage.local.remove('customRpcOverrides'))
  // Fast Vault fixture. Stop at the real password dialog. All network responses are local.
  await worker.evaluate(
    vault =>
      chrome.storage.local.set({
        vaults: [
          {
            ...vault,
            lastPasswordVerificationTime: Date.now(),
            signers: [...vault.signers, 'Server-0000000000000001'],
          },
        ],
      }),
    vault
  )
  let verdict = 'Benign'
  let failures = 2
  let scans = 0
  await page.route(/\/evm\/json-rpc\/scan/, route => {
    scans++
    return route.fulfill({
      json: {
        validation: { result_type: scans <= failures ? 'Error' : verdict },
      },
    })
  })
  await home()
  await page.getByTestId('settings-button').click()
  const corrections = page.getByLabel('Magic top-ups')
  const limit = page.getByLabel('Magic USD')
  const savedLimits = () =>
    worker.evaluate(() =>
      chrome.storage.local.get(['magicCorrections', 'magicLimit'])
    )
  assert.equal(await corrections.inputValue(), '2')
  assert.equal(await limit.inputValue(), '100')

  // Deliver the previous write during a new edit. The other input proves
  // that React has rendered the update before we check the focused field.
  await corrections.fill('0')
  await worker.evaluate(() =>
    chrome.storage.local.set({ magicCorrections: 1, magicLimit: 90 })
  )
  await expect(limit).toHaveValue('90')
  await expect(corrections).toBeFocused()
  assert.equal(await corrections.inputValue(), '0')
  await corrections.press('Enter')
  await expect
    .poll(savedLimits)
    .toEqual({ magicCorrections: 0, magicLimit: 90 })
  await limit.fill('50.25')
  await worker.evaluate(() =>
    chrome.storage.local.set({ magicCorrections: 2, magicLimit: 75 })
  )
  await expect(corrections).toHaveValue('2')
  await expect(limit).toBeFocused()
  assert.equal(await limit.inputValue(), '50.25')
  await limit.press('Tab')
  await expect
    .poll(savedLimits)
    .toEqual({ magicCorrections: 2, magicLimit: 50.25 })
  for (const count of [1, 2, 0]) {
    await corrections.fill(String(count))
    await corrections.press('Enter')
  }
  await expect
    .poll(savedLimits)
    .toEqual({ magicCorrections: 0, magicLimit: 50.25 })
  await home()
  await page.getByTestId('settings-button').click()
  assert.equal(await corrections.inputValue(), '0')
  assert.equal(await limit.inputValue(), '50.25')
  await corrections.fill('3')
  await corrections.press('Enter')
  assert.equal(await corrections.inputValue(), '0')
  assert.equal((await savedLimits()).magicCorrections, 0)
  console.log('Top-up opt-out and USD edits survive storage updates and reload')
  for (const count of [0, 1, 2]) {
    await corrections.fill(String(count))
    await corrections.press('Enter')
    await expect.poll(savedLimits).toMatchObject({ magicCorrections: count })
  }
  await limit.fill('50')
  await limit.press('Enter')
  await expect
    .poll(savedLimits)
    .toEqual({ magicCorrections: 2, magicLimit: 50 })
  await home()
  await shortcut.click()
  await magic.locator('textarea').fill(recipient)
  const automatic = magic.locator('#magic-auto-sign')
  await magic.getByTestId('coin-selector-trigger').click()
  await page.getByTestId('coin-option-USDC').click()
  await magic.getByPlaceholder('0.00').fill('110')
  await compare.click()
  await automatic.check()
  const consent = magic.getByText(/Allow extra swaps for shortfalls/)
  await consent.waitFor()
  assert.match(await consent.innerText(), /up to 2.*\$0\.50.*\$0\.05/)
  await worker.evaluate(() => chrome.storage.local.set({ magicCorrections: 0 }))
  await consent.waitFor({ state: 'hidden' })
  assert.equal(await automatic.isChecked(), true)
  await worker.evaluate(() => chrome.storage.local.set({ magicCorrections: 2 }))
  await consent.waitFor()
  console.log('Top-up consent, shared caps and live opt-out OK')
  await home()
  await shortcut.click()
  await magic.locator('textarea').fill(recipient)
  await magic.getByPlaceholder('0.00').fill('0.051')
  await compare.click()
  await automatic.waitFor()
  assert.equal(await automatic.isDisabled(), false)
  assert.equal(await automatic.isChecked(), false)
  await automatic.check()
  await magic.getByText('Sign and pay', { exact: true }).waitFor()
  await magic.getByPlaceholder('0.00').fill('0.05')
  await compare.click()
  await automatic.waitFor()
  assert.equal(await automatic.isChecked(), true)
  assert.match(await magic.innerText(), /Auto Fast Sign cost limit\s*\$2\.50/)
  assert.doesNotMatch(await magic.innerText(), /Allow extra swaps/)
  await automatic.uncheck()
  await start.waitFor()
  await automatic.check()
  await magic.getByText('Sign and pay', { exact: true }).click()
  const modal = page.getByTestId('fast-vault-password-modal')
  await modal.waitFor()
  assert.equal(
    scans,
    3,
    'two transient scan errors must recover before the prompt'
  )
  assert.equal(await modal.getByRole('checkbox').isChecked(), true)
  await modal.getByText('Remember password for 6 hours').waitFor()
  assert.equal(
    (
      await worker.evaluate(
        async k => (await chrome.storage.session.get(k))[k],
        scope
      )
    ).phase,
    'review'
  )
  console.log(
    'Magic payment threshold, opt-out, Fast Sign password prompt and 6h default OK'
  )
  // Disposable cache entry, offline network. A missing price must stop
  // the rebuilt transaction before the signing flow is mounted.
  await home()
  await worker.evaluate(
    async ({ scope, vaultId }) => {
      await chrome.storage.session.remove(scope)
      await chrome.storage.session.set({
        fastVaultPasswordCache: {
          [vaultId]: {
            password: 'offline-fixture',
            expiresAt: Date.now() + 60000,
          },
        },
      })
    },
    { scope, vaultId }
  )
  await shortcut.click()
  await magic.locator('textarea').fill(recipient)
  await magic.getByPlaceholder('0.00').fill('0.051')
  await compare.click()
  await automatic.waitFor()
  assert.equal(await automatic.isChecked(), false)
  await start.click()
  const ready = page
    .getByRole('button', { name: 'Fast Sign', exact: true })
    .and(page.locator(':enabled'))
  await ready.waitFor()
  await page.waitForTimeout(450)
  assert.equal(await ready.isVisible(), true)
  assert.equal(await modal.count(), 0)
  assert.equal(
    (
      await worker.evaluate(
        async k => (await chrome.storage.session.get(k))[k],
        scope
      )
    ).phase,
    'review'
  )
  console.log(
    'Above threshold, unchecked waits for approval despite cached credential'
  )
  const openAutomatic = async () => {
    await home()
    await worker.evaluate(k => chrome.storage.session.remove(k), scope)
    await shortcut.click()
    await magic.locator('textarea').fill(recipient)
    await magic.getByPlaceholder('0.00').fill('0.051')
    await compare.click()
    await automatic.waitFor()
    assert.equal(await automatic.isChecked(), false)
    await automatic.check()
    scans = 0
  }
  await openAutomatic()
  failures = 0
  verdict = 'Warning'
  await magic.getByText('Sign and pay', { exact: true }).click()
  await page.getByText('Continue Anyway', { exact: true }).waitFor()
  assert.equal(scans, 1)
  assert.equal(await modal.count(), 0)
  console.log('Blockaid warning stops immediately without retry or password')
  await openAutomatic()
  verdict = 'Benign'
  failures = Infinity
  await magic.getByText('Sign and pay', { exact: true }).click()
  await page.getByText(/Auto Fast Sign stopped. Blockaid/).waitFor()
  await ready.waitFor()
  assert.equal(scans, 4)
  assert.equal(await modal.count(), 0)
  assert.equal(
    await worker.evaluate(
      async k => (await chrome.storage.session.get(k))[k].phase,
      scope
    ),
    'review'
  )
  console.log(
    'Persistent Blockaid failure stops before cached Fast Sign and explains why'
  )
  failures = 0
  await openAutomatic()
  let repriced = false
  await page.route(/\/simple\/price/, route => {
    repriced = true
    return route.fulfill({
      json: { 'usd-coin': { usd: 1 } },
    })
  })
  await magic.getByText('Sign and pay', { exact: true }).click()
  await page.getByText(/Automatic signing stopped/).waitFor()
  assert.ok(repriced)
  assert.equal(
    (
      await worker.evaluate(
        async k => (await chrome.storage.session.get(k))[k],
        scope
      )
    ).phase,
    'review'
  )
  console.log(
    'Cached prompt, rebuilt payload and missing-price stop before signing OK'
  )
  await home()
  await page.getByTestId('settings-button').click()
  await page.getByText('Forge diagnostics', { exact: true }).click()
  const report = page.getByTestId('forge-report')
  const snapshot = await report.innerText()
  assert.match(snapshot, /Ethereum blockaid.scan scan-error/)
  assert.match(snapshot, /Ethereum blockaid.scan risk/)
  for (const privateValue of [
    recipient,
    address,
    vaultId,
    'offline-fixture',
    'invoice.test',
  ]) {
    assert.ok(!snapshot.includes(privateValue))
  }
  // Keep the host clipboard untouched.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text: string) {
          document.body.dataset.copied = text
        },
      },
    })
  })
  await page.getByRole('button', { name: 'Copy report', exact: true }).click()
  await page.getByText('Copied', { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => document.body.dataset.copied),
    snapshot
  )
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.getByRole('button', { name: 'Clear log', exact: true }).click()
  await page.getByText('Log cleared', { exact: true }).waitFor()
  assert.equal((await report.innerText()).split('\n').length, 1)
  console.log(
    'Session diagnostics distinguish scan errors from risk, copy and clear OK'
  )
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
