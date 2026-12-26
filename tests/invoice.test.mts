import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { knownTokens } from '@vultisig/core-chain/coin/knownTokens'
import { detectInvoice } from './core/ui/vault/swap/magic/invoice.ts'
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
