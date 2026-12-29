import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { knownTokens } from '@vultisig/core-chain/coin/knownTokens'
import {
  detectInvoice,
  draftAssets,
} from './core/ui/vault/swap/magic/invoice.ts'
import { key } from './core/ui/vault/swap/magic/plan.ts'
import {
  focusInvoice,
  invoiceCurrent,
  scanInvoice,
} from './core/ui/vault/swap/magic/scanInvoice.ts'

const address = '0x74aab10000000000000000000000000000000001'
const other = address.slice(0, -1) + '2'
const sol = '9xQeWvG816bUx9EPjHmaT23yvVMkUZ7kxvFqMZsHd5EK'
const btc = '1BoatSLRHtKNngkdXEeobR76b53LETtpyT'
const token = (chain, ticker) =>
  knownTokens[chain].find(c => c.ticker === ticker)
const coins = [
  chainFeeCoin.Ethereum,
  chainFeeCoin.Bitcoin,
  chainFeeCoin.Solana,
  token('Ethereum', 'USDC'),
  token('BSC', 'USDT'),
  token('Solana', 'USDC'),
].map(coin => ({ ...coin, address: 'own' }))
const [eth, bitcoin, , usdc, usdt, spl] = coins
const uri =
  'ethereum:' + usdc.id + '@1/transfer?address=' + address + '&uint256=12500000'
const invoice = 'Send exactly 12.50 USDC Network Ethereum Address ' + address
const page = (text, links = []) => ({
  rows: text.split('|').map((text, y) => ({ text, x: 10, y: y * 20 })),
  links,
  documentKey: 'one',
  media: false,
})
const read = (text = '', qr = [], links = []) =>
  detectInvoice(page(text, links), qr, coins)
const expected = { address, asset: key(usdc), value: '12.5' }

test('one invoice from visible rows, matching QR or URI', () => {
  assert.deepEqual(read(invoice), expected)
  assert.deepEqual(
    read('К оплате:|12,50|USDC|Сеть: Ethereum|' + address, [address]),
    expected
  )
  assert.deepEqual(read(invoice, [uri], [uri]), expected)
  assert.deepEqual(read('', [uri]), expected)
  assert.deepEqual(read('', [], [uri]), expected)
  assert.deepEqual(read('Invoice BNB Smart Chain USDT 1.20 ' + address), {
    address,
    asset: key(usdt),
    value: '1.2',
  })
})
test('exact amounts in native and token URIs', () => {
  assert.deepEqual(read('', ['ethereum:' + address + '@1?value=1.25e17']), {
    address,
    asset: key(eth),
    value: '0.125',
  })
  assert.deepEqual(read('', ['bitcoin:' + btc + '?amount=0.00000001']), {
    address: btc,
    asset: key(bitcoin),
    value: '0.00000001',
  })
  assert.deepEqual(
    read('', ['solana:' + sol + '?amount=9.000001&spl-token=' + spl.id]),
    { address: sol, asset: key(spl), value: '9.000001' }
  )
})
for (const [name, text, qr = [], links = []] of [
  ['no network', 'Pay 12 USDC ' + address],
  ['token standard alone', 'Pay 12 USDC ERC-20 ' + address],
  ['missing amount', 'Pay USDC Ethereum ' + address],
  ['missing recipient', 'Pay 1 USDC Ethereum'],
  ['two addresses', invoice + ' ' + other],
  ['two networks', invoice + ' BEP20'],
  ['two amounts', invoice + ' 12.51 USDC'],
  ['two currencies', invoice + ' or 12.50 USDT'],
  ['two QR codes', invoice, [address, other]],
  ['QR mismatch', invoice, [other]],
  ['unknown QR', invoice, ['https://example.test/']],
  ['wrong chain', invoice, [uri.replace('@1', '@56')]],
  ['wrong amount', invoice, [uri.replace('12500000', '12000000')]],
  ['wrong contract', invoice, [], [uri.replace(usdc.id, other)]],
  ['two links', '', [], [uri, 'bitcoin:' + btc + '?amount=1']],
  ['duplicate parameter', '', [uri + '&uint256=1']],
  ['arbitrary contract call', '', [uri.replace('transfer', 'approve')]],
  ['required reference', '', ['solana:' + sol + '?amount=1&reference=' + sol]],
  ['memo', invoice + ' Memo 123'],
  ['tag', invoice + ' Тег: 123'],
  ['expired', invoice + ' 00:00'],
  ['paid', invoice + ' Paid'],
  ['fee', 'Network fee 1 USDC Ethereum Address ' + address],
  ['minimum', 'Minimum deposit 10 USDC Ethereum ' + address],
  ...['0', '-5', '1,000', '1 000', '0.0000001', '1e3', '10 USD', '1.2.3'].map(
    a => [a, invoice.replace('12.50', a)]
  ),
])
  test('manual fallback: ' + name, () =>
    assert.equal(read(text, qr, links), undefined)
  )
test('reject untrusted assets, wrong precision and distant unrelated content', () => {
  for (const coin of [
    { ...usdc, id: other },
    { ...usdc, decimals: 18 },
    { ...usdc, address },
  ])
    assert.equal(detectInvoice(page(invoice), [], [coin]), undefined)
  const distant = page('Pay 12 USDC Ethereum|' + address)
  distant.rows[1].y = 1000
  assert.equal(detectInvoice(distant, [], coins), undefined)
})
test('bind re-check to the same tab, document, origin and exact payment', async () => {
  let snapshot = page(invoice)
  const tab = {
    id: 1,
    windowId: 1,
    url: 'https://example.test/pay?private',
    status: 'complete',
  }
  globalThis.chrome = {
    tabs: {
      query: async () => [tab],
      get: async () => tab,
      sendMessage: async () => snapshot,
    },
  }
  const goal = await scanInvoice(coins)
  assert.deepEqual(goal, {
    ...expected,
    source: {
      tab: 1,
      documentKey: 'one',
      origin: 'https://example.test',
      qr: false,
    },
  })
  assert.equal(await invoiceCurrent(goal, coins), true)
  snapshot = page(invoice.replace('12.50', '13'))
  assert.equal(await invoiceCurrent(goal, coins), false)
  snapshot = { ...page(invoice), documentKey: 'two' }
  assert.equal(await invoiceCurrent(goal, coins), false)
  snapshot = page(invoice)
  tab.id = 2
  assert.equal(await invoiceCurrent(goal, coins), false)
  tab.id = 1
  tab.url = 'https://other.test'
  assert.equal(await invoiceCurrent(goal, coins), false)
  let calls = 0
  chrome.tabs.sendMessage = async () =>
    calls++ ? page(invoice.replace(address, other)) : snapshot
  assert.equal(await scanInvoice(coins), undefined)
  delete globalThis.chrome
})

test('only rechecks can read the original inactive tab, never a different invoice', async () => {
  const tab = {
    id: 1,
    windowId: 8,
    url: 'https://shop.test/order',
    status: 'complete',
    active: true,
    frozen: false,
    discarded: false,
  }
  const otherTab = { ...tab, id: 2 }
  let snapshot = page(invoice)
  const messages: unknown[] = []
  const focus: unknown[] = []
  let captures = 0
  globalThis.chrome = {
    windows: { update: async (...args) => focus.push(args) },
    tabs: {
      query: async () => [tab.active ? tab : otherTab],
      get: async id => {
        assert.equal(id, tab.id)
        return tab
      },
      update: async (...args) => focus.push(args),
      captureVisibleTab: async () => {
        captures++
        throw Error('activeTab')
      },
      sendMessage: async (...args) => {
        messages.push(args)
        return snapshot
      },
    },
  }
  try {
    const goal = await scanInvoice(coins)
    assert.ok(goal)
    messages.length = 0
    tab.active = false
    assert.equal(
      await scanInvoice(coins, { tab: 1, documentKey: 'one' }),
      undefined
    )
    assert.equal(await invoiceCurrent(goal, coins), true)
    assert.deepEqual(
      messages,
      Array(2).fill([1, 'forge.magic.recheck:one', { frameId: 0 }])
    )
    for (const text of [
      invoice.replace(address, other),
      invoice.replace('12.50', '13'),
      invoice + ' Expired',
      invoice + ' Paid',
      invoice.replace('Ethereum', 'BSC'),
    ]) {
      snapshot = page(text)
      assert.equal(await invoiceCurrent(goal, coins), false)
    }
    snapshot = { ...page(invoice), media: true }
    await assert.rejects(invoiceCurrent(goal, coins), /tab-unavailable/)
    assert.equal(captures, 0)
    tab.active = true
    const textOnly = await scanInvoice(coins)
    assert.equal(captures, 1)
    tab.active = false
    assert.equal(await invoiceCurrent(textOnly, coins), true)
    await assert.rejects(
      invoiceCurrent(
        { ...textOnly, source: { ...textOnly.source, qr: true } },
        coins
      ),
      /tab-unavailable/
    )
    assert.equal(captures, 1)
    snapshot = page(invoice)
    for (const state of ['frozen', 'discarded']) {
      tab[state] = true
      await assert.rejects(invoiceCurrent(goal, coins), /tab-unavailable/)
      tab[state] = false
    }
    assert.deepEqual(focus, [])
    await focusInvoice(goal.source)
    assert.deepEqual(focus, [
      [1, { active: true }],
      [8, { focused: true }],
    ])
    tab.url = 'https://another.test/'
    await assert.rejects(focusInvoice(goal.source))
    assert.equal(focus.length, 2)
    chrome.tabs.get = async () => {
      throw Error('closed')
    }
    assert.equal(await invoiceCurrent(goal, coins), false)
  } finally {
    delete globalThis.chrome
  }
})

test('loading retries once on the original tab with fresh evidence', async () => {
  const tab = {
    id: 1,
    windowId: 1,
    url: 'https://invoice.test/pay',
    active: true,
    status: 'complete',
  }
  let snapshot = page(invoice)
  let loads = 0
  let reads = 0
  globalThis.chrome = {
    tabs: {
      query: async () => [tab],
      get: async id => {
        assert.equal(id, tab.id)
        return loads-- > 0 ? { ...tab, status: 'loading' } : tab
      },
      sendMessage: async () => {
        reads++
        return snapshot
      },
    },
  }
  try {
    const goal = await scanInvoice(coins)
    reads = 0
    loads = 1
    assert.equal(await invoiceCurrent(goal, coins), true)
    assert.equal(reads, 2)
    loads = 1
    snapshot = { ...page(invoice), documentKey: 'reloaded' }
    assert.equal(await invoiceCurrent(goal, coins), false)
    assert.equal(reads, 3)
    loads = 2
    await assert.rejects(invoiceCurrent(goal, coins), /loading/)
    assert.equal(loads, 0)
    assert.equal(reads, 3)
    loads = 1
    const task = new AbortController()
    const pending = invoiceCurrent(goal, coins, task.signal)
    task.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    assert.equal(reads, 3)
  } finally {
    delete globalThis.chrome
  }
})

test('a capture retry rechecks the payment and never drops required QR evidence', async () => {
  const tab = {
    id: 1,
    windowId: 1,
    url: 'https://invoice.test',
    active: true,
    status: 'complete',
  }
  let captures = 0
  let text = invoice
  globalThis.chrome = {
    tabs: {
      query: async () => [tab],
      get: async () => tab,
      sendMessage: async () => ({ ...page(text), media: true }),
      captureVisibleTab: async () => {
        if (++captures === 2) {
          text = invoice.replace('12.50', '13')
          throw Error('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota exceeded')
        }
        if (captures === 4) throw Error('Image could not be captured.')
        throw Error('activeTab permission required')
      },
    },
  }
  try {
    const goal = await scanInvoice(coins)
    assert.equal(await invoiceCurrent(goal, coins), false)
    assert.equal(captures, 3)
    text = invoice
    const qr = { ...goal, source: { ...goal.source, qr: true } }
    assert.equal(await invoiceCurrent(qr, coins), false)
    assert.equal(captures, 5)
  } finally {
    delete globalThis.chrome
  }
})

test('a tab switch during a text read is safe, during QR capture it blocks signing', async () => {
  const tab = {
    id: 1,
    windowId: 1,
    url: 'https://invoice.test',
    status: 'complete',
    active: true,
  }
  let media = false
  let captures = 0
  globalThis.chrome = {
    tabs: {
      query: async () => [tab.active ? tab : { ...tab, id: 2 }],
      get: async () => ({ ...tab }),
      sendMessage: async () => {
        tab.active = false
        return { ...page(invoice), media }
      },
      captureVisibleTab: async () => {
        captures++
        throw Error('activeTab')
      },
    },
  }
  try {
    const goal = {
      ...expected,
      source: {
        tab: 1,
        documentKey: 'one',
        origin: 'https://invoice.test',
        qr: false,
      },
    }
    assert.equal(await invoiceCurrent(goal, coins), true)
    tab.active = true
    media = true
    await assert.rejects(invoiceCurrent(goal, coins), /tab-unavailable/)
    assert.equal(captures, 0)
    tab.active = true
    chrome.tabs.sendMessage = async () => ({ ...page(invoice), media })
    chrome.tabs.captureVisibleTab = async () => {
      tab.active = false
      throw Error('activeTab')
    }
    await assert.rejects(invoiceCurrent(goal, coins), /tab-unavailable/)
  } finally {
    delete globalThis.chrome
  }
})

const payment = [
  'Send 3 USDT',
  '28:35 left',
  'BNB Smart Chain (BEP20) on Binance. USDT contract ends in 97955.',
  'Address: ' + address,
  'Send exactly 3 USDT on BSC, or by a Binance internal transfer on BSC. Do not send this invoice on Polygon.',
  '3',
  'Copy amount',
  'Waiting for payment…',
  'Transaction reference, if confirmation is delayed',
  'Check payment',
].join('|')
const bsc = { address, asset: key(usdt), value: '3' }
const blocks = (...items: string[]) => ({
  ...page(''),
  rows: items.flatMap((text, group) =>
    page(text).rows.map(row => ({ ...row, group }))
  ),
})

const solPayment = [
  'Waiting for payment',
  'Send deposit',
  '19 : 10',
  'Amount',
  '~ $10',
  '0.16427358 SOL',
  'Address',
  sol,
  'With amount',
  'We recommend staying on this page until the payment is completed',
  'Fixed-rate payments require the exact amount and must be sent before the timer expires',
  'Payments below the minimum amount can’t be processed',
  'Completed payments are non-refundable',
].join('|')
const solGoal = { address: sol, asset: key(coins[2]), value: '0.16427358' }

test('separate fiat estimates and help text from the actual transfer amount', () => {
  for (const fiat of ['~ $10', '≈ €10.15', '≈ 10 USD', '$10.00', '10 EUR']) {
    const text = solPayment.replace('~ $10', fiat)
    assert.deepEqual(read(text), solGoal, fiat)
    assert.deepEqual(read(text, [sol]), solGoal)
    assert.deepEqual(
      read(text, ['solana:' + sol + '?amount=0.164273580']),
      solGoal
    )
    assert.equal(read(text, ['solana:' + sol + '?amount=0.2']), undefined)
    assert.equal(read(text, [other]), undefined)
  }
  assert.deepEqual(
    read('Amount|12.5 USDC|≈ $12.50|Ethereum|Address|' + address),
    expected
  )
  assert.deepEqual(
    read('К оплате|≈ 990 RUB|12,5 USDC|Сеть: Ethereum|Адрес|' + address),
    expected
  )
})
test('a fiat invoice plus a service fee does not obscure the transfer', () => {
  for (const price of [
    '10.00 USD + Noctapay fee',
    '€10 + processing fee',
    'Invoice: 12 GBP + service fee',
    '10 USD|+ provider fee',
  ]) {
    const text = [
      'Send 0.16427358 SOL',
      'Amount to send',
      '0.16427358 SOL',
      'Deposit address',
      sol,
      'Network',
      'Solana',
      'Invoice',
      price,
      'Send exactly the amount above to the address above.',
      'Waiting for payment…',
    ].join('|')
    assert.deepEqual(read(text, [sol]), solGoal, price)
    for (const conflict of ['1 SOL', '0.1 USDC', 'Memo 123', other, 'Paid'])
      assert.equal(read(text + '|' + conflict), undefined, conflict)
    assert.equal(read(text, [other]), undefined)
    assert.equal(read(text.replaceAll('0.16427358 SOL', 'SOL')), undefined)
  }
})
test('descriptive fee exceptions cannot remove a crypto amount or a network', () => {
  for (const suffix of [
    '10 USD + 0.1 SOL fee',
    '10 USD + Ethereum fee',
    '10 USD + USDT fee',
    '10 USD + fee: 0.5 SOL',
    '10 USD + fee|Pay 1 SOL',
  ])
    assert.equal(
      read('Send 0.16427358 SOL|' + sol + '|' + suffix),
      undefined,
      suffix
    )
})

test('fiat labels cannot turn a price into the number of tokens', () => {
  for (const price of [
    'Due: 10 USD',
    'Payment $10',
    'Amount: USD 10',
    'Цена: 900 RUB',
  ]) {
    assert.deepEqual(
      read('Pay|' + price + '|0.16427358 SOL|Address|' + sol),
      solGoal,
      price
    )
    assert.equal(read('Pay|' + price + '|SOL|Address|' + sol), undefined, price)
  }
  for (const prefix of [
    'USD ',
    'EUR ',
    'GBP ',
    'JPY: ',
    'CAD ',
    'RUB ',
    '¥',
    '₹',
    '₩',
    '₴',
  ]) {
    const text = 'Pay ' + prefix + '10 SOL|Address|' + sol
    assert.equal(read(text), undefined, text)
    assert.equal(read(text, ['solana:' + sol + '?amount=10']), undefined, text)
  }
})

test('never infer a crypto amount from a fiat price, a minimum or a partial number', () => {
  for (const field of [
    'SOL',
    '12 USD SOL',
    '1|000 SOL',
    '≈ 1 SOL',
    '~1 SOL',
    '0.2 SOL|0.3 SOL',
    '1 SOL|Network fee: 0.1 SOL',
    'Minimum amount|1 SOL',
    '1 SOL|Maximum 2 SOL',
    '1.5e-2 SOL',
    '$1 SOL',
    '0,123 SOL',
    '1 SOL|0.2 USDT',
    '1 SOL|0.2SOL',
  ])
    assert.equal(
      read(solPayment.replace('0.16427358 SOL', field)),
      undefined,
      field
    )
})
test('required instructions, stopped payments and expired clocks still block recovery', () => {
  for (const extra of [
    'Payment ID: 1234567890',
    'Payment ID required',
    'Include the payment id',
    'memo: 123',
    'tag: 123',
    'Reference 555',
    'Destination tag',
    'Payment received',
    'Payment completed',
    'Payment failed',
    'Invoice expired',
    'Оплачен',
    'Оплачено',
    '00 : 00',
    '00 : 00 : 00',
    '00:00',
    'Testnet',
    other,
  ])
    assert.equal(read(solPayment + '|' + extra, [sol]), undefined, extra)
  for (const clock of ['00 : 00 : 30', '12 : 00 : 00', '19:10', '19 : 10']) {
    assert.deepEqual(read(solPayment.replace('19 : 10', clock)), solGoal)
  }
})
test('compact tickers, explicit network labels and standards agree on the asset', () => {
  assert.deepEqual(read('Send 0.16427358SOL to ' + sol), solGoal)
  assert.deepEqual(read('К оплате|12,50USDC|Сеть: ETH|' + address), expected)
  assert.deepEqual(
    read('Pay 12.50 USDC Network: ETH (ERC-20) ' + address),
    expected
  )
  assert.deepEqual(read('Send 3USDT on BEP 20 ' + address), bsc)
  assert.deepEqual(read('Pay 3 USDT Network: BNB Smart Chain ' + address), bsc)
  assert.deepEqual(read('Send 2 USDC|Network: SOL|Address: ' + sol), {
    address: sol,
    asset: key(spl),
    value: '2',
  })
  for (const text of [
    'Pay 3 USDT ERC20 ',
    'Pay 3 USDT on BEP20 or ERC20 ',
    'Pay 3 USDT Network: ETH BEP20 ',
    'Pay 3 USDT Network: SOL BEP-20 ',
    'Pay 3 USDT / 3 ETH BSC ',
    'Pay 3 USDT Network: BNB Smart Chain or Polygon ',
    'Pay 3 USDT Network: ETH or SOL ',
    'Pay 3 USDT BSC Never send on BSC ',
    'Pay 3 USDT Network: BNB Smart Chain Do not use BEP 20 ',
  ])
    assert.equal(read(text + address), undefined, text)
})

test('isolate current payment from presets, network options and old receipts', () => {
  const snapshot = blocks(
    'Balance 148 coins|USDT Polygon|Choose 5 USDT or 10 USDT',
    payment,
    'History|6 USDT Paid|10 USDT Expired'
  )
  assert.deepEqual(detectInvoice(snapshot, [address], coins), bsc)
  assert.deepEqual(detectInvoice(snapshot, [], coins), bsc)
  assert.equal(detectInvoice(snapshot, [other], coins), undefined)
})
test('do not discard other destinations or mandatory instructions outside the card', () => {
  for (const extra of [
    other,
    'Memo: 123',
    'Reference: 123',
    'Destination tag',
  ]) {
    assert.equal(
      detectInvoice(blocks(payment, extra), [address], coins),
      undefined
    )
  }
})
test('clock adjacent to ticker is not a second amount', () => {
  for (const time of ['28:35', '00:00:45', '12:01:00']) {
    assert.deepEqual(read(payment.replace('28:35', time)), bsc)
  }
  assert.equal(read(payment.replace('28:35', '00:00')), undefined)
  assert.equal(read(payment.replace('28:35', '00:00:00')), undefined)
})
test('network warnings cannot select or explicitly prohibit the intended chain', () => {
  assert.deepEqual(read(invoice + ' Do not use Polygon'), expected)
  assert.deepEqual(read(invoice + ' Не отправляйте через BSC'), expected)
  assert.equal(read(invoice + ' Never send on Ethereum'), undefined)
  assert.equal(
    read('Pay 12 USDC ' + address + ' Do not use Ethereum'),
    undefined
  )
  assert.equal(read(payment + ' or Polygon'), undefined)
})
test('ignore delayed confirmation form but keep required references and amount conflicts', () => {
  assert.deepEqual(read(payment), bsc)
  assert.equal(read(payment + ' Payment reference 332'), undefined)
  assert.equal(read(payment.replace('exactly 3', 'exactly 4')), undefined)
  assert.equal(read(payment + ' Expired'), undefined)
})
test('explicit amount takes precedence over labelled fees and limits', () => {
  assert.deepEqual(
    read(invoice + ' Network fee: 0.5 USDC Minimum deposit 1 USDC'),
    expected
  )
  assert.equal(read(invoice + ' Pay 13 USDC'), undefined)
})
test('capture permission fallback cannot remove previously verified QR evidence', async () => {
  const snapshot = { ...blocks(payment), media: true }
  const tab = {
    id: 1,
    windowId: 1,
    url: 'https://invoice.test',
    status: 'complete',
    active: true,
  }
  globalThis.chrome = {
    tabs: {
      query: async () => [tab],
      get: async () => tab,
      sendMessage: async () => snapshot,
      captureVisibleTab: async () => {
        throw new Error('activeTab permission required')
      },
    },
  }
  try {
    const goal = await scanInvoice(coins)
    assert.equal(goal?.value, '3')
    assert.equal(goal?.source.qr, false)
    assert.equal(
      await invoiceCurrent(
        { ...goal, source: { ...goal.source, qr: true } },
        coins
      ),
      false
    )
  } finally {
    delete globalThis.chrome
  }
})

test('invoice diagnostics distinguish missing assets and unclear networks', () => {
  const issues: string[] = []
  const issue = (code: string) => issues.push(code)
  assert.equal(detectInvoice(page(invoice), [], [eth], issue), undefined)
  assert.equal(
    detectInvoice(page('Pay 12 USDC ' + address), [], coins, issue),
    undefined
  )
  assert.equal(
    detectInvoice(page(invoice + ' BEP20'), [], coins, issue),
    undefined
  )
  assert.deepEqual(detectInvoice(page(invoice), [], coins, issue), expected)
  assert.deepEqual(issues, [
    'asset-unavailable',
    'network-unclear',
    'ambiguous',
  ])
})

test('missing assets come from the requested network and known contract', () => {
  const prepare = (link: string) =>
    detectInvoice(page('', [link]), [], [], undefined, {
      coins: [],
      addressFor: () => 'own',
    })?.enable
  assert.deepEqual(prepare(uri), [eth, usdc])
  assert.deepEqual(prepare('bitcoin:' + btc + '?amount=0.02'), [bitcoin])
  assert.deepEqual(prepare('solana:' + sol + '?amount=9&spl-token=' + spl.id), [
    { ...chainFeeCoin.Solana, address: 'own' },
    spl,
  ])
  assert.equal(prepare(uri.replace(usdc.id, other)), undefined)
})

test('a verified click prepares only the missing network and payment asset', async () => {
  const bnb = { ...chainFeeCoin.BSC, address: 'own' }
  const click = { tab: 1, documentKey: 'one', ticket: 'clicked' }
  const wallet = (coins, sender = 'own') => ({
    coins,
    addressFor: chain => (chain === 'BSC' ? sender : undefined),
  })
  let ticket = click.ticket
  let text = payment
  globalThis.chrome = {
    tabs: {
      query: async () => [
        { id: 1, windowId: 1, url: 'https://invoice.test', status: 'complete' },
      ],
      sendMessage: async () => ({ ...page(text), ticket }),
    },
  }
  const scan = active => scanInvoice(active, click, wallet(active))
  try {
    assert.equal(await scanInvoice([eth]), undefined)
    assert.equal(
      await scanInvoice([eth], click, wallet([eth], null)),
      undefined
    )
    assert.equal(
      await scanInvoice([eth], click, wallet([eth], address)),
      undefined
    )
    for (const hidden of [bnb, usdt]) {
      assert.equal(
        await scanInvoice(
          [eth],
          click,
          wallet([eth, { ...hidden, isHidden: true }])
        ),
        undefined
      )
    }
    assert.equal(
      await scanInvoice([bnb], click, wallet([bnb, { ...usdt, id: other }])),
      undefined
    )
    assert.deepEqual((await scan([eth]))?.enable, [bnb, usdt])
    assert.deepEqual((await scan([bnb]))?.enable, [usdt])
    assert.deepEqual((await scan([usdt]))?.enable, [bnb])
    const match = await scan([bnb, usdt])
    assert.equal(match?.enable, undefined)
    assert.equal(match?.asset, key(usdt))
    text = 'Send 3 BNB on BSC to ' + address
    assert.deepEqual((await scan([eth]))?.enable, [bnb])
    text = payment
    ticket = 'different'
    assert.equal(await scan([eth]), undefined)
  } finally {
    delete globalThis.chrome
  }
})

test('a status is not a future checkout step without a verified waiting state', () => {
  for (const status of [
    'Waiting for payment|Processing payment|Success!',
    'Payment status: Processing',
    'Payment status: Successful',
    'Status: Confirmed',
    'Status:Processing',
    'Processing…',
    'В обработке',
    'Amount received: 0.01',
    'Payment processing',
    'Payment is processing',
    'Payment pending confirmation',
    'Transaction confirmed',
    'Transaction pending',
    'Waiting for confirmations',
    'Underpaid',
    'Overpaid',
    'Payment refunded',
    'Ожидание подтверждений',
    'Платёж получен',
    'Платёж обрабатывается',
  ])
    assert.equal(read(status + '|' + solPayment), undefined, status)
  const card = blocks(solPayment)
  assert.deepEqual(
    detectInvoice(
      {
        ...card,
        rows: [...card.rows, ...page('Payment processing features').rows],
      },
      [sol],
      coins
    ),
    solGoal
  )
  for (const note of ['Payment received', '00 : 00', 'Expired']) {
    const rows = [...page(note).rows, ...card.rows]
    assert.equal(detectInvoice({ ...card, rows }, [sol], coins), undefined)
  }
  assert.equal(
    detectInvoice(
      { ...page(solPayment), blocked: 'not-payable' },
      ['solana:' + sol + '?amount=1'],
      coins
    ),
    undefined
  )
})
test('prices, estimates, alternative assets and required comments are not instructions to send', () => {
  for (const text of [
    '1 SOL = 10 USD',
    'Approx. 1 SOL',
    'Pay approximately 1 SOL',
    'Send 2 SOL to receive 1 ABC',
    'Pay 1 SOL or 3 ABC',
    'Pay 1 SOL or 100 USD',
    'Pay 1 SOL|MemoID: 42',
    'Pay 1 SOL|Required comment',
    'Pay 1 SOL|Код платежа',
    'Pay 1.0 USDTe on BSC USDT',
    'Amount|1.5 USD|SOL',
  ])
    assert.equal(read(text + '|Address|' + sol), undefined, text)
  assert.equal(
    read('Send 3 USDT Do not use network: BSC ' + address),
    undefined
  )
  assert.deepEqual(read('Payment|Amount: ≈ $9.50|0.005 BTC|Address: ' + btc), {
    address: btc,
    asset: key(bitcoin),
    value: '0.005',
  })
  assert.deepEqual(read('Send 0.16427358 SOL (≈ $10) ' + sol), solGoal)
  assert.deepEqual(read('Pay 12.5 USDC Network:ETH ' + address), expected)
  assert.deepEqual(
    read('Solana payment|solana:' + sol + '?amount=0.16427358'),
    solGoal
  )
  assert.deepEqual(read(uri), expected)
})
test('the original button must still refer to the same invoice even for an enabled asset', async () => {
  const click = { tab: 1, documentKey: 'one', ticket: 'original' }
  let changesAfter = 0
  const issues = []
  const scan = () =>
    scanInvoice(coins, click, undefined, issue => issues.push(issue))
  globalThis.chrome = {
    tabs: {
      query: async () => [
        { id: 1, windowId: 1, url: 'https://invoice.test', status: 'complete' },
      ],
      sendMessage: async () => ({
        ...page(invoice),
        ticket: changesAfter-- > 0 ? 'original' : 'other',
      }),
    },
  }
  try {
    assert.equal(await scan(), undefined)
    changesAfter = 1
    assert.equal(await scan(), undefined)
    assert.deepEqual(issues, ['changed', 'changed'])
    changesAfter = 2
    assert.equal((await scan())?.address, address)
    assert.equal((await scanInvoice(coins))?.address, address)
  } finally {
    delete globalThis.chrome
  }
})

test('a unit price, range, pair or derivative must not become the amount or asset', () => {
  const rate = 'Rate: 1 SOL = 75 USD'
  assert.deepEqual(read(solPayment + '|' + rate), solGoal)
  for (const text of [
    rate,
    'Amount|5|' + rate,
    '0.5 SOL|Rate: 1 USDC = $1',
    '1 SOL/USD',
    '1 SOL.e',
    '1 SOL-USD',
    '1 SOL per month',
    '1 SOL per week',
    '1 SOL / day',
    'Rate: 1 SOL ≈ $100',
    'Rate:|1 SOL|=|$100',
    '1 SOL =|100 USD',
    'Up to 2 SOL',
    'At least 2 SOL',
    '< 2 SOL',
    '1.25 SOL USD',
    'Amount|1.25|CAD|SOL',
    'Amount|1.0 abc|Currency: SOL',
    '1_234 SOL',
    '1/2 SOL',
    '2×0.25 SOL',
    '1–2 SOL',
    '1 – 2 SOL',
    '1 to 2 SOL',
    'SOL: 1 – 2',
    'SOL: 1 to 2',
    'SOL: 1-2',
    '1 SOL|Do NOT send SOL',
    '1 SOL|Extra ID',
    '1 SOL|Destination ID',
    '1 SOL|Message required',
    '1 SOL|Include this code',
  ])
    assert.equal(read('Deposit|' + text + '|Address|' + sol), undefined, text)
  for (const text of [
    '3 USDC.e|Network: Ethereum',
    '3 USDT.e on BSC',
    '1.0usdte on BSC USDT',
    '1.0 usdte on BSC USDT',
    '3 USDT|Do not send USDT on BSC',
    '3 USDT|Never send to the BSC network',
    '3 USDT|Do NOT send via the BSC network',
    '3 USDT|Do not send to an address on BSC',
    '3 USDT|Network: BSC|Not BEP20',
  ])
    assert.equal(read('Pay ' + text + ' ' + address), undefined, text)
})
test('never parse either half of a decimal split across unrelated fields', () => {
  for (const fragment of [
    '0.|0125 SOL',
    '0|.|0125 SOL',
    '2,|021 SOL',
    '2|,|021 SOL',
    'SOL: 1|.50',
    'SOL: 1.|50',
    '0.|125SOL',
    '1,|234|.|50 SOL',
  ]) {
    const text = 'Deposit|' + fragment + '|Address|' + sol
    assert.equal(read(text), undefined, fragment)
    assert.equal(
      read(text, ['solana:' + sol + '?amount=125']),
      undefined,
      fragment
    )
  }
})
test('completed, in-progress and expired status variants invalidate a QR too', () => {
  const qr = 'solana:' + sol + '?amount=0.5'
  for (const status of [
    'You received',
    'Processing payment',
    'Payment|Processing',
    'Payment|Received',
    'Paid in part',
    'Payment in progress',
    'Payment detected',
    'Awaiting blockchain confirmations',
    'Expires in 0:00',
    'Платёж выполнен',
    'Платёж принят',
    'Pago confirmado',
    'Pagamento recebido',
  ])
    assert.equal(
      read(status + '|0.5 SOL|Address|' + sol, [qr]),
      undefined,
      status
    )
})
test('amount and token fields can be separate and network aliases need a label', () => {
  for (const text of [
    'Amount|3|Currency|USDT|Network|BSC|Address',
    'Coin|USDT|Network|BSC|Amount|3|Address',
    'Pay 3 USDT-BEP20',
    'Send 3USDT on BNB Chain',
    'Valor|3 USDT|Rede BSC|Endereço',
    'Importe|3 USDT|Red BSC|Dirección',
  ])
    assert.deepEqual(read(text + '|' + address), bsc, text)
  for (const text of [
    'Pay 3 USDT ETH',
    'Pay 3 USDT TRX',
    'Pay 3 USDT SOL',
    'Importe|3 USDT|No usar BSC|Dirección',
    'Valor|3 USDT|Não envie em BSC|Endereço',
  ])
    assert.equal(read(text + '|' + address), undefined, text)
  assert.deepEqual(read('Переведите 0.16427358 SOL на кошелёк ' + sol), solGoal)
  assert.deepEqual(read('Pay SOL: 0.16427358|' + sol), solGoal)
  assert.deepEqual(read('Amount|≈|$10.00|0.16427358 SOL|' + sol), solGoal)
})

test('review offers are stable manual drafts, never a verified payment or an asset enablement', async () => {
  const tab = {
    id: 9,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'https://checkout.test/secret',
  }
  const click = { tab: tab.id, documentKey: 'one', ticket: 'review' }
  const snapshot = {
    ...page('Pay 12 USDC|Address|' + address),
    ticket: click.ticket,
    draft: { address, value: '12', ticker: 'USDC' },
  }
  const wallet = {
    coins: [],
    addressFor: () => assert.fail('draft requested a new asset'),
  }
  let next = snapshot
  let calls = 0
  globalThis.chrome = {
    tabs: {
      query: async () => [tab],
      get: async () => tab,
      sendMessage: async () => (calls++ ? next : snapshot),
    },
  }
  try {
    const review = async (source = click) => {
      calls = 0
      let received
      const match = await scanInvoice(
        coins,
        source,
        wallet,
        (_, draft) => (received = draft)
      )
      assert.equal(match, undefined)
      return received
    }
    const draft = await review()
    assert.deepEqual(draft, {
      ...snapshot.draft,
      source: { ...click, origin: 'https://checkout.test', qr: false },
      assets: [key(usdc)],
    })
    assert.equal(calls, 2)
    assert.equal(await review({ ...click, ticket: 'old' }), undefined)
    assert.equal(
      await review({ ...click, origin: 'https://checkout.test', qr: false }),
      undefined
    )
    next = { ...snapshot, draft: { ...snapshot.draft, value: '13' } }
    assert.equal(await review(), undefined)
    next = { ...snapshot, ticket: 'different' }
    assert.equal(await review(), undefined)
    next = { ...snapshot, draft: undefined }
    assert.equal(await review(), undefined)
    next = snapshot
    delete snapshot.ticket
    assert.equal(await review(), undefined)
    let manual
    assert.equal(
      await scanInvoice(
        coins,
        undefined,
        wallet,
        (_, offer) => (manual = offer)
      ),
      undefined
    )
    assert.deepEqual(manual?.assets, [key(usdc)])
    assert.equal(manual?.source.ticket, undefined)
    snapshot.ticket = click.ticket
    assert.equal(
      await invoiceCurrent(
        {
          ...expected,
          source: { ...click, origin: 'https://checkout.test', qr: false },
        },
        coins
      ),
      false
    )
  } finally {
    delete globalThis.chrome
  }
})

test('draft choices respect explicit networks, hidden tokens and contract identity', () => {
  const offer = (description, draftAddress = address) => ({
    ...page(description + '|Address|' + address),
    draft: { address: draftAddress, ticker: 'USDC', value: '1' },
  })
  const choices = [
    usdc,
    spl,
    { ...token('Base', 'USDC'), address: 'payer' },
    { ...usdc, isHidden: true },
    { ...usdc, id: other },
    { ...usdc, decimals: 15 },
  ]
  assert.deepEqual(draftAssets(offer('Pay 1 USDC'), choices), [
    key(usdc),
    key(choices[2]),
  ])
  assert.deepEqual(draftAssets(offer('Pay 1 USDC on Base'), choices), [
    key(choices[2]),
  ])
  assert.deepEqual(draftAssets(offer('Pay 1 USDC'), [{ ...usdc, address }]), [])
  assert.deepEqual(draftAssets(offer('Pay 1 USDC on Solana'), choices), [])
  assert.deepEqual(draftAssets(offer('Pay 1 USDC', other), choices), [])
  assert.deepEqual(draftAssets(offer('Pay 1 USDC | Memo 123'), choices), [])
  assert.deepEqual(draftAssets(offer('Pay 1 USDC | Expired'), choices), [])
})

test('review amounts and assets must agree with the visible card', () => {
  const draft = { address, ticker: 'USDC', value: '12' }
  const offer = (text: string) => ({
    ...page(text + '|Address|' + address),
    draft,
  })
  assert.deepEqual(draftAssets(offer('Pay 12 USDC'), coins), [key(usdc)])
  for (const text of [
    'Pay 2 USDC',
    'Pay 12 USDT',
    'Pay ~12 USDC',
    'Pay 12 USDC or 13 USDC',
    'Do not send 12 USDC',
  ]) {
    assert.deepEqual(draftAssets(offer(text), coins), [], text)
  }
  assert.deepEqual(
    draftAssets(offer('Pay 12 USDC'), [usdc, { ...eth, address }]),
    []
  )
})
test('a separate deposit address does not hide the amount and network in a neighbouring block', () => {
  const snapshot = blocks(
    'Amount to send|0.16427358 SOL',
    'Deposit address|' + sol
  )
  assert.deepEqual(detectInvoice(snapshot, [], coins), solGoal)
  assert.deepEqual(
    detectInvoice(
      blocks(
        'Amount to send|3 USDT|Network: BSC',
        'Deposit address|' + address
      ),
      [],
      coins
    ),
    bsc
  )
})

test('an incidental fee or balance cannot choose a second asset, imply a payment amount or trigger automatic payment', () => {
  for (const note of [
    'Network fee: 0.0002 ETH',
    'Balance: 12 ETH',
    'Комиссия 0.0002 ETH',
    'Комиссия сети: 0.0002 ETH',
    'Gas: 0.0002 ETH',
  ]) {
    const snapshot = page(
      'Pay 3 USDC on Ethereum|' + note + '|Address|' + address
    )
    assert.equal(detectInvoice(snapshot, [], coins), undefined)
    const draft = { address, ticker: 'USDC', value: '' }
    assert.deepEqual(
      draftAssets({ ...snapshot, draft }, coins),
      [key(usdc)],
      note
    )
    assert.deepEqual(
      draftAssets({ ...snapshot, draft: { ...draft, ticker: 'ETH' } }, coins),
      [],
      note
    )
    assert.deepEqual(
      draftAssets({ ...snapshot, draft: { ...draft, value: '3' } }, coins),
      [],
      note
    )
  }
})

test('a network alias following Chain is not a competing payment asset', () => {
  assert.deepEqual(read('Pay 12.5 USDC|Chain: ETH|' + address), expected)
  assert.deepEqual(read('Pay 12.5 USDC|Chain: SOL|' + sol), {
    address: sol,
    asset: key(spl),
    value: '12.5',
  })
})

test('a decimal point inside a negative instruction does not end the prohibition', () => {
  for (const text of [
    'Do not send less than 0.15 SOL',
    'Never pay more than 0.15 SOL',
    'Не отправляйте меньше 0.15 SOL',
    'Send 0.15 SOL. Never use Solana.',
    'Send 0.15 SOL. Do not send SOL.',
  ]) {
    assert.equal(read(text + '|' + sol), undefined, text)
  }
  assert.deepEqual(
    read('Send 0.16427358 SOL. Do not use Ethereum.|' + sol),
    solGoal
  )
})

test('review supports additional payment tickers only through existing trusted wallet tokens', () => {
  for (const [chain, ticker] of [
    ['Ethereum', 'LINK'],
    ['Base', 'USDS'],
  ]) {
    const c = { ...token(chain, ticker), address: 'payer' }
    const offer = {
      ...page('Pay 0.25 ' + ticker + ' on ' + chain + '|' + address),
      draft: { ticker, address, value: '0.25' },
    }
    assert.deepEqual(draftAssets(offer, [c]), [key(c)])
    assert.deepEqual(draftAssets(offer, coins), [])
    assert.deepEqual(draftAssets(offer, [{ ...c, id: other }]), [])
    assert.equal(detectInvoice(offer, [], [c]), undefined)
  }
})

test('draft networks exclude mismatched assets and keep visible alternatives', () => {
  const offer = (description, value = '1') => ({
    ...page(description + '|Address|' + address),
    draft: { address, ticker: 'USDC', value },
  })
  for (const asset of ['USDC.e', 'USDC-USD', 'USDC/USD'])
    assert.deepEqual(
      draftAssets(offer('Deposit 1 ' + asset + ' on Ethereum', ''), coins),
      [],
      asset
    )
  const base = { ...token('Base', 'USDC'), address: 'payer' }
  assert.deepEqual(
    draftAssets(offer('Pay 1 USDC on Base or ERC-20'), [...coins, base]),
    [key(usdc), key(base)]
  )
})
