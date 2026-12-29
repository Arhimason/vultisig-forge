// A new Chromium profile, a generated vault and intercepted HTTPS fixtures.
// Never load the checkout site, a saved page, or a real deposit address.
import { expect } from '@playwright/test'
import { initWasm } from '@trustwallet/wallet-core'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { knownTokens } from '@vultisig/core-chain/coin/knownTokens'
import { getChainAddress } from '@vultisig/core-chain/publicKey/address/getChainAddress'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import qrcode from 'qrcode-generator'

import { createSeededVault } from './clients/extension/tests/e2e/helpers/seeded-vault.ts'
import { detectInvoice } from './core/ui/vault/swap/magic/invoice.ts'
import { key } from './core/ui/vault/swap/magic/plan.ts'

const recipient = '746t3AiqRPeXPCpapG7y2a2DbbkBCGVciCTDvXBHq9x9'
const order = '1234567890'
const value = '0.16427358'
const qr = qrcode(0, 'M')
qr.addData(recipient)
qr.make()
const checkout = `<style>
  .invoice { width:min(100%,680px); margin:auto; font:14px/1.5 system-ui }
  .info {min-width:0; flex:1}
  .body,.copy,.header {display:flex;gap:12px}
  .copy {overflow:hidden; height:48px}
  .copy-text__box {overflow-wrap:anywhere}
  @media(max-width:600px) {.body{flex-direction:column}}
</style>
<main id="payment-page">
  <div class="invoice">
    <div class="transaction-status-item_active transaction-status__item_waiting">Waiting for payment</div>
    <span class="transaction-status__item_confirming">Processing payment</span>
    <span class="transaction-status__item_finished">Success!</span>
    <div class="invoice-toolbar__payment-id">
      <div class="copy-text__box" role="button">Payment ID: <span id="order">${order}</span></div>
    </div>
    <p>Send deposit</p><div id="timer">19 : 10</div>
    <div class="body">
      <div class="info">
        <div class="send-deposit-step__info-item_amount">
          <div class="header"><div>Amount</div><div>~ $10</div></div>
          <div role="button"><span id="amount">${value} SOL</span></div>
        </div>
        <div class="send-deposit-step__info-item_address">
          <div>Address</div>
          <div class="copy">
            <div role="button" class="copy-text__box" id="to">${recipient}</div>
            <button>Copy</button>
          </div>
        </div>
      </div>
      <div><button>Address</button><button>With amount</button>${qr.createSvgTag(4, 12)}</div>
    </div>
    <p>We recommend staying on this page until the payment is completed</p>
    <p>Payments below the minimum amount can’t be processed</p>
    <div id="warning"></div>
  </div>
  <footer>Information about payment processing features.</footer>
</main>`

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
  viewport: { width: 1100, height: 780 },
})
try {
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  await context.route(/^https?:/, route => route.abort())
  const wallet = await context.newPage()
  await wallet.goto(new URL('index.html', worker.url()).href)
  await wallet.waitForFunction(() => document.body.innerText.trim().length > 5)
  const { vault, vaultId } = await createSeededVault({ name: 'Invoice QA' })
  const walletCore = await initWasm()
  const sol = {
    ...chainFeeCoin.Solana,
    address: getChainAddress({
      chain: chainFeeCoin.Solana.chain,
      walletCore,
      hexChainCode: vault.hexChainCode,
      publicKeys: vault.publicKeys,
    }),
  }
  await worker.evaluate(data => chrome.storage.local.set(data), {
    currentVaultId: vaultId,
    hasFinishedOnboarding: true,
    latestInstalledVersion: await worker.evaluate(
      () => chrome.runtime.getManifest().version
    ),
    latestMigration: 'removeDuplicateCoins',
    vaults: [vault],
    vaultsCoins: { [vaultId]: [sol] },
  })
  await wallet.reload()
  await wallet.getByTestId('vault-action-magic').waitFor()
  const tab = await context.newPage()
  const button = tab.locator('[data-vultisig-magic]')
  const read = () =>
    wallet.evaluate(async () => {
      const [active] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      })
      return chrome.tabs.sendMessage(active.id!, 'forge.magic.invoice', {
        frameId: 0,
      })
    })
  const show = async (body: string, origin = 'https://example.test') => {
    await tab.route(origin + '/checkout', r =>
      r.fulfill({ contentType: 'text/html; charset=utf-8', body })
    )
    await tab.goto(origin + '/checkout')
    await tab.unroute(origin + '/checkout')
  }
  const expectBill = async () => {
    await expect(button).toHaveCount(1)
    await expect(button).toBeVisible()
    const snapshot = await read()
    assert.deepEqual(detectInvoice(snapshot, [], [sol]), {
      address: recipient,
      asset: key(sol),
      value,
    })
    return snapshot
  }
  await show(checkout, 'https://nowpayments.io.example.test')
  assert.equal(detectInvoice(await read(), [], [sol]), undefined)
  await tab.waitForTimeout(750)
  assert.equal(await button.count(), 0)
  await show(checkout, 'https://nowpayments.io')
  const initial = await expectBill()
  assert.ok(initial.ticket && initial.media)
  const cdp = await context.newCDPSession(tab)
  const checkoutButton = async (name: string, disabled: boolean) => {
    await expect
      .poll(async () => {
        const { nodes } = await cdp.send('Accessibility.getFullAXTree')
        const match = nodes.find(
          n => n.role?.value === 'button' && n.name?.value === name
        )
        return (
          match &&
          !!match.properties?.find(p => p.name === 'disabled')?.value.value
        )
      })
      .toBe(disabled)
  }
  await checkoutButton('Pay with Magic', false)
  assert.ok(!JSON.stringify(initial).includes(order))
  assert.deepEqual(detectInvoice(initial, [recipient], [sol]), {
    address: recipient,
    asset: key(sol),
    value,
  })
  assert.equal(
    detectInvoice(initial, ['solana:' + recipient + '?amount=1'], [sol]),
    undefined
  )
  assert.equal(await tab.locator('.copy [data-vultisig-magic]').count(), 0)
  // A future step may scroll into view before the active waiting label.
  const waiting = tab.locator('.transaction-status__item_waiting')
  await waiting.evaluate(el => el.setAttribute('hidden', ''))
  assert.equal((await expectBill()).ticket, initial.ticket)
  await waiting.evaluate(el => el.removeAttribute('hidden'))
  for (const width of [390, 1100]) {
    await tab.setViewportSize({ width, height: 780 })
    await expect(button).toBeInViewport({ ratio: 1 })
    assert.ok((await button.boundingBox())!.width > 250)
    assert.ok(
      await tab.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    )
  }
  await tab.locator('#timer').evaluate(el => {
    el.textContent = '18 : 59'
  })
  assert.equal((await read()).ticket, initial.ticket)
  await tab.locator('#order').evaluate(el => {
    el.textContent = '2222222222'
  })
  const changed = await expectBill()
  assert.notEqual(changed.documentKey, initial.documentKey)
  assert.notEqual(changed.ticket, initial.ticket)
  for (const warning of [
    'Memo required',
    'Include Payment ID in transfer',
    'Reference: 42',
    'Tag: 42',
    'Invoice expired',
    'Payment received',
    '00 : 00',
  ]) {
    await tab.locator('#warning').evaluate((el, text) => {
      el.textContent = text
    }, warning)
    await expect(button).toHaveCount(0)
    assert.equal(
      detectInvoice(await read(), [recipient], [sol]),
      undefined,
      warning
    )
    await tab.locator('#warning').evaluate(el => {
      el.textContent = ''
    })
    await expectBill()
  }
  // Future steps are visible even on an unpaid order. Only a unique active
  // status on the checkout host is a receipt. Neither state is a new invoice.
  const activate = (name: string) =>
    tab.evaluate(name => {
      const active = 'transaction-status-item_active'
      document.querySelector('.' + active)!.classList.remove(active)
      document
        .querySelector('.transaction-status__item_' + name)!
        .classList.add(active)
    }, name)
  await activate('confirming')
  await checkoutButton('NOWPayments processing…', true)
  assert.equal((await read()).ticket, undefined)
  await tab.locator('.body').evaluate(el => el.remove())
  await activate('finished')
  await checkoutButton('Paid · NOWPayments', true)
  const receipt = await read()
  assert.equal(receipt.ticket, undefined)
  assert.equal(detectInvoice(receipt, [recipient], [sol]), undefined)
  await tab.locator('.transaction-status__item_finished').evaluate(el => {
    el.setAttribute('hidden', '')
  })
  await expect(button).toHaveCount(0)
  await show(checkout, 'https://nowpayments.io.example.test')
  await activate('finished')
  assert.equal((await read()).ticket, undefined)
  await expect(button).toHaveCount(0)
  // A second payment block or an instruction in the toolbar must fail closed.
  for (const body of [
    checkout.replace(order, 'Include this number'),
    checkout.replace('Processing payment', 'Payment received'),
    checkout.replace(
      '<p>Send deposit',
      '<div class="invoice-toolbar__payment-id"><div hidden class="copy-text__box">Payment ID: 456</div></div><p>Send deposit'
    ),
    checkout.replace(
      '<p>Send deposit',
      '<div class="send-deposit-step__info-item_address"></div><p>Send deposit'
    ),
    checkout + '<p>Payment ID: 456</p>',
  ]) {
    await show(body, 'https://nowpayments.io')
    const page = await read()
    assert.equal(
      detectInvoice(page, ['solana:' + recipient + '?amount=' + value], [sol]),
      undefined
    )
    assert.equal(page.ticket, undefined)
  }
  await show(checkout, 'https://nowpayments.io')
  await expectBill()
  await tab
    .locator('.transaction-status-item_active')
    .evaluate(el => el.classList.remove('transaction-status__item_waiting'))
  await expect(button).toHaveCount(0)
  assert.equal(
    detectInvoice(await read(), ['solana:' + recipient + '?amount=1'], [sol]),
    undefined
  )
  console.log(
    'Checkout metadata, order changes, payment status, QR disagreement and layout OK'
  )

  // A copy action is a sibling, not part of the recipient or amount.
  // The digits and the status in an unrelated receipt can look like a price.
  const topUp = `<section>
    <h2>Send ${value} SOL</h2><span>19:10 left</span>
    <dl>
      <dt>Amount to send</dt><dd><span>${value} SOL</span><button>Copy</button></dd>
      <dt>Deposit address</dt><dd><span>${recipient}</span><button>Copy</button></dd>
      <dt>Network</dt><dd>Solana</dd>
      <dt>Invoice</dt><dd>10.00 USD + Noctapay fee</dd>
      <dt>Coins you get</dt><dd>250 coins</dd>
    </dl>
    <p>Send exactly the amount above to the address above, on the Solana network.</p>
    <p>Waiting for payment…</p>
    <label>Transaction reference, if confirmation is delayed</label>
  </section>
  <section id="history"><div><span>1,250  coins</span><span style="display:block;margin-top:10px">Expired</span></div></section>`
  await show(topUp)
  const deposit = await expectBill()
  assert.ok(deposit.ticket && !deposit.draft)
  assert.deepEqual(detectInvoice(deposit, [recipient], [sol]), {
    address: recipient,
    asset: key(sol),
    value,
  })
  assert.equal(detectInvoice(deposit, [sol.address], [sol]), undefined)
  await tab.locator('#history').evaluate(el => el.remove())
  assert.equal((await expectBill()).ticket, deposit.ticket)
  await tab.locator('h2').evaluate(el => el.remove())
  await expectBill()
  console.log(
    'Top-up amount, copy buttons, fee description and receipt history OK'
  )

  for (const [description, amount] of [
    ['Pay approximately 0.15 SOL', ''],
    ['Send ~0.15 SOL', ''],
    ['Оплатите около 0,15 SOL', ''],
    ['Send SOL to this address', ''],
    ['К оплате SOL', ''],
    ['Wallet address · SOL', ''],
    ['Адрес для перевода SOL', ''],
    ['Send SOL · Time left 19:42', ''],
    ['Total due: 0.15 SOL', '0.15'],
    ['Итого 0,15 SOL', '0.15'],
    ['0.15 SOL · Copy', '0.15'],
    ['Wallet address · ≈ 0.15 SOL', ''],
    ['Send 0.15 SOL + service fee', ''],
    ['Top up with SOL', ''],
    ['Deposit address · SOL', ''],
    ['0.15 SOL', '0.15'],
    ['Payment amount: approximately 0.15 SOL', ''],
    ['Invoice · 0.15 SOL · or 0.2 SOL', ''],
    ['Сумма к оплате ≈ 0,15 SOL', ''],
    ['Payment amount: ≈ 0.15 SOL', ''],
    ['Amount to send: 0.15 SOL · Network fee: 0.01 SOL', ''],
    ['Amount: 0.15 SOL · Balance: 1 SOL', ''],
    ['Wallet address · 0.15 SOL', '0.15'],
  ]) {
    await show(
      '<section><p>' +
        description +
        '</p><code>' +
        recipient +
        '</code></section>'
    )
    await checkoutButton('Check details in Magic', false)
    const current = await read()
    assert.ok(current.ticket)
    assert.equal(current.draft?.address, recipient, description)
    assert.equal(current.draft?.ticker, 'SOL', description)
    assert.equal(current.draft?.value, amount, description)
    assert.equal(detectInvoice(current, [], [sol]), undefined)
  }
  await show('<section>Pay 3 USDC<code>' + recipient + '</code></section>')
  await checkoutButton('Check details in Magic', false)
  assert.equal((await read()).draft.ticker, 'USDC')
  const receiverForDraft = '0x74aab10000000000000000000000000000000001'
  for (const [description, ticker, amount] of [
    ['Transfer USDT via BEP-20', 'USDT', ''],
    ['Pay USDC (ERC20)', 'USDC', ''],
    ['Отправьте USDT по сети BEP-20', 'USDT', ''],
    ['Send USDC on Ethereum · Time left 19:42', 'USDC', ''],
    ['Wallet address · USDC', 'USDC', ''],
    ['Pay 0.25 LINK on Ethereum', 'LINK', '0.25'],
    ['Send 3 USDS on Base', 'USDS', '3'],
  ]) {
    await show(
      '<section><p>' +
        description +
        '</p><code>' +
        receiverForDraft +
        '</code></section>'
    )
    await checkoutButton('Check details in Magic', false)
    const offer = await read()
    assert.deepEqual(
      offer.draft,
      { address: receiverForDraft, ticker, value: amount },
      description
    )
    assert.ok(offer.ticket)
    assert.equal(detectInvoice(offer, [], [sol]), undefined)
  }
  await show(
    '<section><p>Pay 3 USDC · Chain: ETH</p><code>' +
      receiverForDraft +
      '</code></section>'
  )
  await checkoutButton('Pay with Magic', false)
  assert.equal((await read()).draft, undefined)
  await show('<p>Pay 3 USDC</p><code>' + receiverForDraft + '</code>')
  await checkoutButton('Check details in Magic', false)
  const draft = await read()
  assert.equal(draft.draft?.value, '3')
  await tab
    .locator('p')
    .evaluate(el => (el.textContent = 'Pay 3 USDC on Ethereum'))
  await checkoutButton('Pay with Magic', false)
  assert.notEqual((await read()).ticket, draft.ticket)
  await tab
    .locator('p')
    .evaluate(el => (el.textContent = 'Pay 3 USDC · Network: ETH'))
  await checkoutButton('Pay with Magic', false)
  assert.equal((await read()).draft, undefined)
  await tab
    .locator('p')
    .evaluate(el => (el.textContent = 'Pay 3 USDC on Ethereum or Polygon'))
  await checkoutButton('Check details in Magic', false)
  assert.equal((await read()).draft.value, '3')
  await tab
    .locator('p')
    .evaluate(el => (el.textContent = 'Pay 3 USDC · BSC or ERC-20'))
  await checkoutButton('Check details in Magic', false)
  assert.equal((await read()).draft.value, '3')
  await show(
    '<section>Pay 0.16427358 SOL<button><span>' +
      recipient +
      '</span><span>Copy</span></button></section>'
  )
  await expectBill()
  // Inserting Magic between the address and Copy used to change the
  // destination on the next scan. A copy confirmation is the same bill.
  for (const field of [`<span>${recipient}</span>`, recipient]) {
    await show(
      `<section>Pay ${value} SOL<div>${field}<button><i>Copy</i></button></div></section>`
    )
    const original = await expectBill()
    assert.ok(original.ticket)
    assert.equal(await tab.locator('div [data-vultisig-magic]').count(), 0)
    await tab.locator('button i').evaluate(el => (el.textContent = 'Copied'))
    assert.equal((await expectBill()).ticket, original.ticket)
    assert.equal((await expectBill()).ticket, original.ticket)
  }
  await show(
    '<p>Amount to send: ' +
      value +
      ' SOL</p><section>Deposit address<code>' +
      recipient +
      '</code></section>'
  )
  await expectBill()
  for (const note of [
    'Network fee: 0.0002 ETH',
    'Balance: 12 ETH',
    'Комиссия 0.0002 ETH',
    'Комиссия сети: 0.0002 ETH',
    'Gas: 0.0002 ETH',
  ]) {
    await show(
      '<section>Pay 3 USDC on Ethereum<p>' +
        note +
        '</p><code>' +
        receiverForDraft +
        '</code></section>'
    )
    await checkoutButton('Check details in Magic', false)
    const fee = await read()
    assert.equal(fee.draft.ticker, 'USDC')
    assert.equal(fee.draft.value, '')
    assert.equal(detectInvoice(fee, [], [sol]), undefined)
  }
  for (const note of [
    'Pay 3 USDC on Ethereum. Do not use Ethereum',
    'Pay 3 USDC on Ethereum. Never send via ETH Network: Ethereum',
    'Pay 3 USDC on Ethereum. Do not send USDC.',
    'Pay 3 USD',
    'Send 3 EUR',
  ]) {
    await show(
      '<section>' + note + '<code>' + receiverForDraft + '</code></section>'
    )
    assert.equal((await read()).ticket, undefined)
    assert.equal(await button.count(), 0)
  }
  for (const note of [
    'Do not send less than 0.15 SOL',
    'Не отправляйте меньше 0.15 SOL',
    'Send 0.15 SOL. Never use Solana.',
    'Send 0.15 SOL. Do not send SOL.',
  ]) {
    await show(
      '<section><p>' + note + '</p><code>' + recipient + '</code></section>'
    )
    const snapshot = await read()
    assert.equal(snapshot.ticket, undefined, note)
    assert.equal(detectInvoice(snapshot, [], [sol]), undefined, note)
    assert.equal(await button.count(), 0, note)
  }
  for (const asset of ['USDC.e', 'USDC-USD', 'USDC/USD']) {
    await show(
      '<section>Deposit 1 ' +
        asset +
        ' on Ethereum<code>' +
        receiverForDraft +
        '</code></section>'
    )
    const current = await read()
    assert.equal(current.ticket, undefined, asset)
    assert.equal(await button.count(), 0, asset)
  }
  for (const stop of ['Expired', 'Memo required', 'Paid', 'Testnet']) {
    await show(
      '<section>Deposit address SOL ' + recipient + ' ' + stop + '</section>'
    )
    assert.equal((await read()).ticket, undefined)
    assert.equal(await button.count(), 0)
  }
  console.log(
    'Uncertain invoices use a distinct review button and never become ready silently'
  )

  // Turning off the page button leaves the explicit wallet reader available.
  await show(
    '<section>Pay 3 USDC<code>' + receiverForDraft + '</code></section>'
  )
  await checkoutButton('Check details in Magic', false)
  await worker.evaluate(() => chrome.storage.local.set({ magicOnPages: false }))
  await expect(button).toHaveCount(0)
  const manual = await read()
  assert.equal(manual.ticket, undefined)
  assert.deepEqual(manual.draft, {
    address: receiverForDraft,
    ticker: 'USDC',
    value: '3',
  })
  assert.equal(await button.count(), 0)
  await worker.evaluate(() => chrome.storage.local.set({ magicOnPages: true }))
  await checkoutButton('Check details in Magic', false)

  // The page and the wallet must both reject incomplete or misleading prices.
  await show('<p id="bill"></p><p>Address</p><code>' + recipient + '</code>')
  const bill = tab.locator('#bill')
  for (const markup of [
    'Payment $10 <span>SOL</span>',
    'Send USD 10 SOL',
    'Pay ¥10 SOL',
    'Pay 1/2 SOL',
    'Pay 1 SOL.e',
    'Pay SOL: 1 – 2',
    'Pay 1 SOL per hour',
    'Pay 1 SOL or 2 SOL',
    'Pay 0.1 SOL and 0.100000001 SOL',
    'Payment fee: 0.1 SOL',
    'Payment 0.1 SOL<span>&#x202e;</span>',
  ]) {
    await bill.evaluate((el, html) => {
      el.innerHTML = html
    }, markup)
    const snapshot = await read()
    assert.ok(snapshot)
    assert.equal(snapshot.ticket, undefined, markup)
    assert.equal(detectInvoice(snapshot, [], [sol]), undefined, markup)
    assert.equal(await button.count(), 0, markup)
  }
  await bill.evaluate((el, amount) => {
    el.innerHTML =
      'Pay <span>USD 10</span> <span>' +
      amount +
      ' SOL</span> <small>' +
      amount +
      '0 SOL</small>'
  }, value)
  await expectBill()
  console.log(
    'Shared amount checks reject fiat prices, ambiguous values and isolated text controls'
  )

  const label = '<p>Amount</p><b>' + value + ' SOL</b><p>Recipient address</p>'
  await show(label + '<textarea id="field" rows="2" cols="48"></textarea>')
  await tab.locator('#field').fill(recipient)
  await tab.waitForTimeout(750)
  assert.equal(await button.count(), 0)
  await tab.locator('#field').evaluate((el: HTMLTextAreaElement) => {
    el.readOnly = true
  })
  await expectBill()
  await tab.locator('#field').evaluate((el: HTMLTextAreaElement) => {
    el.value = ''
    el.dispatchEvent(new Event('input'))
  })
  await expect(button).toHaveCount(0)
  await show(
    label +
      '<code><span>' +
      recipient.slice(0, 22) +
      '</span><wbr><span>' +
      recipient.slice(22) +
      '</span></code>'
  )
  await expectBill()
  await tab
    .locator('code span')
    .first()
    .evaluate(el => {
      el.hidden = true
    })
  await expect(button).toHaveCount(0)
  await show(
    label +
      '<span style="pointer-events:none">' +
      recipient.slice(0, 14) +
      '<wbr>' +
      recipient.slice(14) +
      '</span>'
  )
  await expectBill()
  // A remaining fragment may still look like an entire address.
  await show(
    label +
      '<code><span hidden>' +
      recipient.slice(0, 4) +
      '</span><span>' +
      recipient.slice(4) +
      '</span></code>'
  )
  await tab.waitForTimeout(650)
  assert.equal(await button.count(), 0)
  // Chrome serializes a rejected snapshot as null.
  assert.equal(await read(), null)
  await show(
    '<a href="solana:' +
      recipient +
      '?amount=' +
      value +
      '&amp;reference=' +
      recipient +
      '">Open wallet</a>'
  )
  assert.equal((await read()).ticket, undefined)
  await show(
    '<a href="solana:' + recipient + '?amount=' + value + '">Open wallet</a>'
  )
  await expectBill()
  console.log(
    'Read-only fields, split addresses, hidden fragments and payment links OK'
  )

  // A wrapped inline address can have empty space at the centre of its box.
  const wrapped = `<style>
    code { font:16px/20px monospace; overflow-wrap:anywhere }
    section { width:360px }
  </style>
  <section><p>Send ${value} SOL</p><code>${recipient}</code></section>`
  await show(wrapped)
  const lines = await tab
    .locator('code')
    .evaluate(el => el.getClientRects().length)
  assert.equal(lines, 2)
  await expectBill()
  await tab.locator('code').evaluate(el => {
    const line = el.getClientRects()[1]
    const cover = document.createElement('div')
    Object.assign(cover.style, {
      position: 'fixed',
      top: line.top + 'px',
      left: line.left + 'px',
      width: line.width + 'px',
      height: line.height + 'px',
      background: 'white',
    })
    document.body.append(cover)
  })
  await expect(button).toHaveCount(0)
  assert.equal(await read(), null)
  await show(wrapped.replace('<code>', '<p>' + sol.address + '</p><code>'))
  const both = await read()
  assert.equal(
    both.rows.filter(r => [recipient, sol.address].includes(r.text)).length,
    2
  )
  assert.equal(both.ticket, undefined)
  assert.equal(detectInvoice(both, [], [sol]), undefined)
  assert.equal(await button.count(), 0)
  console.log('Wrapped addresses, covered lines and multiple destinations OK')

  for (const markup of [
    '0.<span>16427358</span> SOL',
    '<span>0</span><small>.16427358</small> SOL',
    '<span>0</span><span>,</span><span>16427358</span> SOL',
  ]) {
    await show(
      '<p>Payment amount</p><div>' +
        markup +
        '</div><code>' +
        recipient +
        '</code>'
    )
    await expectBill()
  }
  for (const markup of [
    '<p>0.</p><p>16427358 SOL</p>',
    '<span hidden>0.</span><span>16427358 SOL</span>',
    '<span>0.</span><span hidden>1</span><span>6427358 SOL</span>',
    '<span>0. </span><span>16427358 SOL</span>',
  ]) {
    await show(
      '<p>Payment amount</p><div>' +
        markup +
        '</div><code>' +
        recipient +
        '</code>'
    )
    const current = await read()
    assert.ok(!current || !detectInvoice(current, [], [sol]), markup)
    assert.equal(await button.count(), 0, markup)
  }
  console.log(
    'Exact split decimals kept, partial and disconnected prices rejected'
  )

  await show(
    label +
      '<code>' +
      recipient +
      '</code><aside hidden>' +
      '<i></i>'.repeat(7800) +
      '</aside>'
  )
  const large = await expectBill()
  assert.ok(large.ticket && large.ticket === (await read()).ticket)
  await tab
    .locator('aside')
    .evaluate(el => el.insertAdjacentHTML('beforeend', '<i></i>'.repeat(250)))
  await expect(button).toHaveCount(0)
  assert.equal(await read(), null)
  console.log('Large document stable, oversize document discarded as a whole')

  // The contract in a token transfer URI is not a second recipient.
  const usdc = knownTokens.Ethereum.find(asset => asset.ticker === 'USDC')!
  const receiver = '0x74aab10000000000000000000000000000000001'
  const payment =
    'ethereum:' +
    usdc.id +
    '@1/transfer?address=' +
    receiver +
    '&amp;uint256=12500000'
  await show('<b>Pay</b><code>' + payment + '</code>')
  await expect(button).toHaveCount(1)
  const token = { ...usdc, address: 'payer' }
  assert.deepEqual(detectInvoice(await read(), [], [token]), {
    address: receiver,
    asset: key(token),
    value: '12.5',
  })
  await show('<code>my' + payment + '</code>')
  assert.equal((await read()).ticket, undefined)

  // Generate valid recipients locally and use an unrelated payer. These
  // cases exercise discovery and parsing only, never opening a payment.
  for (const [network, description] of [
    ['Litecoin', 'Deposit 0.25 LTC'],
    ['Dogecoin', 'Pay 0.25 DOGE'],
    ['Bitcoin', 'Amount 0.25 BTC'],
    ['Ethereum', 'Send 0.25 ETH on Ethereum'],
    ['Tron', 'К оплате 0,25 TRX'],
    ['Arbitrum', 'Pay 0.25 ETH on Arbitrum One'],
    ['Base', 'Amount 0.25 ETH on Base'],
    ['Optimism', 'Amount ETH: 0.25 on Optimism'],
  ] as const) {
    const coin = { ...chainFeeCoin[network], address: 'payer' }
    const address = getChainAddress({
      chain: coin.chain,
      walletCore,
      hexChainCode: vault.hexChainCode,
      publicKeys: vault.publicKeys,
    })
    await show(
      '<p>' + description + '</p><p>Address</p><code>' + address + '</code>'
    )
    await expect(button).toHaveCount(1)
    const current = await read()
    assert.deepEqual(
      detectInvoice(current, [], [coin]),
      { asset: key(coin), address, value: '0.25' },
      network
    )
  }
  console.log('Plain EIP-681 and eight native payment formats OK')

  // No whitespace between nodes in body.textContent. Populate fields late
  // and check the live observer before asking the extension for a snapshot.
  await show(
    '<main><span>Amount</span><span>3</span><span>Currency</span><span id="ticker"></span><span>Network</span><span>BSC</span><span>Address</span><span>0x74aab10000000000000000000000000000000001</span></main>'
  )
  await tab.waitForTimeout(650)
  assert.equal(await button.count(), 0)
  await tab.locator('#ticker').evaluate(el => {
    el.textContent = 'USDT'
  })
  await expect(button).toHaveCount(1)
  const beforeAsset = (await read()).ticket
  assert.ok(beforeAsset)
  await tab.locator('#ticker').evaluate(el => {
    el.textContent = 'USDC'
  })
  const afterAsset = (await read()).ticket
  assert.ok(afterAsset && afterAsset !== beforeAsset)
  await show(
    '<p id="amount">Send SOL: ' + value + '</p><p>' + recipient + '</p>'
  )
  const beforeAmount = await expectBill()
  await tab.locator('#amount').evaluate(el => {
    el.textContent = 'Send SOL: 0.16427359'
  })
  const afterAmount = await read()
  assert.ok(afterAmount.ticket && afterAmount.ticket !== beforeAmount.ticket)
  assert.equal(detectInvoice(afterAmount, [], [sol])?.value, '0.16427359')
  console.log(
    'Late fields detected and both token and decimal changes invalidate the old click'
  )

  await show(checkout, 'https://nowpayments.io')
  await expectBill()
  await button.click()
  const form = () =>
    wallet.evaluate(() => {
      const root = chrome.extension
        .getViews()
        .find(
          w => w !== window && w.document.querySelector('[data-testid="magic"]')
        )?.document
      return {
        address: root?.querySelector<HTMLTextAreaElement>('textarea')?.value,
        value: root?.querySelector<HTMLInputElement>(
          'input[placeholder="0.00"]'
        )?.value,
        invoice: root?.querySelector('[data-testid="magic-invoice"]')
          ?.textContent,
      }
    })
  await expect.poll(form, { timeout: 20000 }).toMatchObject({
    address: recipient,
    value,
    invoice: expect.stringContaining('https://nowpayments.io'),
  })
  const session = JSON.stringify(
    await worker.evaluate(() => chrome.storage.session.get(null))
  )
  for (const secret of [recipient, order, value, 'nowpayments.io'])
    assert.ok(!session.includes(secret))
  console.log(
    'Click filled the SOL order in the extension side panel without signing'
  )
} finally {
  await context.close()
}
