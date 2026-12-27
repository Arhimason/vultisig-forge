import assert from 'node:assert/strict'
import test from 'node:test'
import { getBlockaidTxSimulationQuery } from './core/ui/chain/security/blockaid/tx/queries/blockaidTxSimulation.ts'
import { getBlockaidTxValidationQuery } from './core/ui/chain/security/blockaid/tx/queries/blockaidTxValidation.ts'
import {
  clearDiagnostics,
  diagnosticsReport,
  failureCode,
  observed,
  record,
} from './core/ui/forgeDiagnostics.ts'
import { scanInvoice } from './core/ui/vault/swap/magic/scanInvoice.ts'

let queue = Promise.resolve()
let storage: Record<string, unknown> = {}
const session = {
  get: async () => structuredClone(storage),
  set: async (data: typeof storage) => {
    storage = structuredClone(data)
  },
  remove: async (key: string) => {
    delete storage[key]
  },
}
Object.defineProperty(navigator, 'locks', {
  value: {
    request(_key: string, fn: () => Promise<unknown>) {
      const result = queue.then(fn)
      queue = result.then(
        () => {},
        () => {}
      )
      return result
    },
  },
})
Object.assign(globalThis, {
  chrome: {
    runtime: { id: 'fixture', getManifest: () => ({ version: '1.2.3.4' }) },
    storage: { session },
  },
})

test('scan failures, timeouts and HTTP errors stay distinct without exception text', async () => {
  assert.equal(
    failureCode(new Error('Blockaid could not complete the transaction scan')),
    'scan-error'
  )
  assert.equal(failureCode(new Error('Timeout')), 'timeout')
  assert.equal(failureCode({ status: 429, body: 'private' }), 'HTTP 429')
  assert.equal(failureCode({ status: 666 }), 'error')
  const error = new Error('Failed to fetch https://private.invalid/secret')
  await assert.rejects(
    observed('quote', 'Solana', async () => {
      throw error
    }),
    e => e === error
  )
  const value = { amount: 'private', address: 'secret' }
  assert.equal(
    await observed(
      'blockaid.scan',
      'BSC',
      async () => value,
      () => 'risk'
    ),
    value
  )
  const report = await diagnosticsReport()
  assert.match(report, /Solana quote network/)
  assert.match(report, /BSC blockaid.scan risk/)
  assert.doesNotMatch(
    report + JSON.stringify(storage),
    /private|secret|address|amount/
  )
})

test('invoice diagnostics explain tab failures without page or document data', async () => {
  await clearDiagnostics()
  const source = {
    tab: 582171,
    origin: 'https://private.invalid',
    documentKey: 'secret',
    qr: false,
  }
  const tab = { id: source.tab, url: source.origin + '/order', active: true }
  let state = {}
  const previous = globalThis.chrome
  globalThis.chrome = {
    ...previous,
    tabs: { get: async () => ({ ...tab, ...state }) },
  }
  try {
    for (const [flags, code] of [
      [{ status: 'loading' }, 'loading-active'],
      [{ status: 'loading', active: false }, 'loading-background'],
      [{ frozen: true }, 'tab-frozen'],
      [{ discarded: true }, 'tab-discarded'],
    ]) {
      state = flags
      await assert.rejects(scanInvoice([], source))
      assert.ok((await diagnosticsReport()).includes('magic.invoice ' + code))
    }
    state = { pendingUrl: source.origin + '/secret' }
    assert.equal(await scanInvoice([], source), undefined)
    assert.match(await diagnosticsReport(), /magic.invoice navigation/)
    assert.doesNotMatch(
      JSON.stringify(storage),
      /private|secret|order|\b582171\b/
    )
  } finally {
    globalThis.chrome = previous
  }
})

test('quote failures expose only known SDK categories', async () => {
  await clearDiagnostics()
  for (const [code, category] of [
    ['SWAP_AMOUNT_TOO_SMALL', 'amount-too-small'],
    ['SWAP_AMOUNT_BELOW_MINIMUM', 'amount-too-small'],
    ['SWAP_ALL_PROVIDERS_FAILED', 'providers-failed'],
    ['SWAP_NO_ROUTES_FOUND', 'unsupported-pair'],
    ['SWAP_TRADING_HALTED', 'trading-halted'],
    ['SWAP_private', 'error'],
  ]) {
    const error = Object.assign(new Error('private quote'), { code })
    await assert.rejects(
      observed('quote', 'Solana', async () => {
        throw error
      })
    )
    assert.match(
      await diagnosticsReport(),
      new RegExp('Solana quote ' + category)
    )
  }
  assert.doesNotMatch(JSON.stringify(storage), /SWAP_|private/)
})

test('Blockaid queries preserve the network and discard service details', async t => {
  await clearDiagnostics()
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/bitcoin/transaction-raw/scan'))
      return Response.json({ message: 'private RPC response' }, { status: 429 })
    if (url.endsWith('/solana/message/scan'))
      return Response.json({
        result: {
          validation: { result_type: 'Warning', description: 'private warning' },
        },
      })
    assert.ok(url.endsWith('/sui/transaction/scan'))
    return Response.json({ simulation: { details: 'private simulation' } })
  })
  const data = { payload: 'private transaction' }
  await assert.rejects(
    getBlockaidTxValidationQuery({ chain: 'Bitcoin', data }).queryFn(),
    { status: 429 }
  )
  const warning = await getBlockaidTxValidationQuery({
    chain: 'Solana',
    data,
  }).queryFn()
  assert.equal(warning?.description, 'private warning')
  const simulation = await getBlockaidTxSimulationQuery({
    chain: 'Sui',
    data,
  }).queryFn()
  assert.deepEqual(simulation, { details: 'private simulation' })
  const report = await diagnosticsReport()
  assert.match(report, /Bitcoin blockaid\.scan HTTP 429/)
  assert.match(report, /Solana blockaid\.scan risk/)
  assert.match(report, /Sui blockaid\.simulation ok/)
  assert.doesNotMatch(report + JSON.stringify(storage), /private/)
})

test('invalid stored fields and extra properties are never included in reports', async () => {
  const row = {
    time: 0,
    ms: 21,
    chain: 'Ethereum',
    stage: 'broadcast',
    result: 'HTTP 503',
    address: 'private',
  }
  storage.forgeDiagnostics = [
    null,
    row,
    { ...row, ms: -1 },
    { ...row, time: 9e15 },
    ...['time', 'ms', 'chain', 'stage', 'result'].map(field => ({
      ...row,
      [field]: 'private',
    })),
  ]
  const report = await diagnosticsReport()
  assert.equal(report.split('\n').length, 2)
  assert.match(report, /Ethereum broadcast HTTP 503 21ms$/)
  assert.doesNotMatch(report, /private/)
})

test('parallel updates keep the last 60 events and clear in order', async () => {
  await clearDiagnostics()
  record('review', 'BSC', 'waiting')
  for (let i = 0; i < 60; i++) record('credit', 'Solana', 'ok')
  const report = await diagnosticsReport()
  assert.equal(report.split('\n').length, 61)
  assert.doesNotMatch(report, /waiting/)
  await clearDiagnostics()
  assert.deepEqual(storage, {})
  assert.equal((await diagnosticsReport()).split('\n').length, 1)
})

test('unavailable storage does not change an operation or its error', async () => {
  const previous = session.get
  session.get = async () => {
    throw new Error('storage unavailable')
  }
  try {
    assert.equal(
      await observed(
        'budget',
        'Ethereum',
        async () => true,
        () => 'ok'
      ),
      true
    )
    const error = new Error('original')
    await assert.rejects(
      observed('fees', 'Ethereum', async () => {
        throw error
      }),
      e => e === error
    )
    await queue
  } finally {
    session.get = previous
  }
})

test('payment recovery only records the outcome of the wait or top-up', async () => {
  await clearDiagnostics()
  for (const result of [
    'sourceWait',
    'creditWait',
    'bridgeWait',
    'shortWait',
    'unknownWait',
  ] as const)
    record('confirmation', 'BSC', result)
  record('credit', 'BSC', 'shortfall')
  record('magic.correction', 'BSC', 'automatic')
  record('magic.correction', 'BSC', 'manual')
  const report = await diagnosticsReport()
  assert.equal(report.split('\n').length, 9)
  assert.match(report, /credit shortfall/)
  assert.match(report, /magic.correction automatic/)
  assert.match(report, /magic.correction manual/)
  for (const row of storage.forgeDiagnostics)
    assert.deepEqual(Object.keys(row).sort(), [
      'chain',
      'ms',
      'result',
      'stage',
      'time',
    ])
  await clearDiagnostics()
})

test('checkout filters report fixed reasons without the invoice, amount or address', async () => {
  await clearDiagnostics()
  let text = ''
  const previous = globalThis.chrome
  globalThis.chrome = {
    ...previous,
    tabs: {
      query: async () => [
        {
          id: 1,
          windowId: 2,
          url: 'https://private.invalid/',
          status: 'complete',
        },
      ],
      sendMessage: async () => ({
        rows: [{ text, x: 0, y: 0 }],
        media: false,
        links: [],
        documentKey: 'secret',
      }),
    },
  }
  try {
    for (const [label, code] of [
      ['Payment ID: 43434343', 'required-note'],
      ['Payment processing', 'not-payable'],
    ]) {
      text = label + ' Send 57.35 SOL to a private address'
      assert.equal(await scanInvoice([]), undefined)
      const report = await diagnosticsReport()
      assert.ok(report.includes('magic.invoice ' + code))
      assert.doesNotMatch(
        report + JSON.stringify(storage),
        /private|secret|43434343|57\.35|processing/
      )
    }
  } finally {
    globalThis.chrome = previous
  }
})
