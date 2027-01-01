// Real SDK payloads, deterministic RPC, no keys or broadcast.
import { address as btcAddress } from 'bitcoinjs-lib'
import { getSwapMaxAmount } from './core/ui/vault/swap/swapMax.ts'
import { getTronBandwidthFee } from './core/ui/vault/swap/swapResources.ts'
import { initWasm } from '@trustwallet/wallet-core'
import { Chain } from '@vultisig/core-chain/Chain'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { bigIntToDecimalString } from '@vultisig/lib-utils/bigint/bigIntToDecimalString'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { getEvmRouterDepositFee } from '@vultisig/core-chain/tx/fee/evm/getEvmRouterDepositFee'
import { toCommCoin } from '@vultisig/core-mpc/types/utils/commCoin'
import { toFunctionSelector } from 'viem'
import {
  buildCheckedSwapPayload,
  checkSwapFunding,
} from './core/ui/vault/swap/swapFunding.ts'

await createRequire(import.meta.url)('i18next').init({
  lng: 'en',
  resources: { en: { translation: {} } },
})
const walletCore = await initWasm()
const address = '0x' + '11'.repeat(20)
const target = '0x' + '22'.repeat(20)
const token = '0x' + '33'.repeat(20)
const bnb = { ...chainFeeCoin[Chain.BSC], address }
const stable = { ...bnb, id: token, ticker: 'USDT', decimals: 6 }
const publicKey = { data: () => new Uint8Array(33).fill(2) }
const request = (amount: bigint, coin = bnb, extra = 0n) => ({
  fromCoin: coin,
  toCoin: {
    ...chainFeeCoin.Solana,
    address: '746t3AiqRPeXPCpapG7y2a2DbbkBCGVciCTDvXBHq9x9',
  },
  amount: bigIntToDecimalString(amount, coin.decimals),
  swapQuote: {
    requestedAmount: amount,
    quote: {
      general: {
        provider: 'swapkit',
        routeProvider: 'NEAR',
        dstAmount: '225000000',
        tx: {
          evm: {
            from: address,
            to: target,
            value: ((coin.id ? 0n : amount) + extra).toString(),
            gasLimit: 150000n,
            data: '0x',
          },
        },
      },
    },
  },
  vaultId: 'test',
  localPartyId: 'test',
  fromPublicKey: publicKey,
  toPublicKey: publicKey,
  libType: 0,
  walletCore,
})
const one = 10n ** 18n
const gasPrice = 1000000000n
const fee = (150000n * gasPrice * 11n) / 10n
let gas = one
let allowance = 0n
let available = 1000000n
const hex = (v: bigint) => '0x' + v.toString(16)
const rpc = ({ method, params, id }) => {
  const reply = result => ({ jsonrpc: '2.0', id, result })
  if (method === 'eth_getBlockByNumber')
    return reply({ baseFeePerGas: hex(gasPrice), transactions: [] })
  if (method === 'eth_feeHistory')
    return reply({
      oldestBlock: '0x1',
      baseFeePerGas: [hex(gasPrice)],
      reward: [['0x1']],
      gasUsedRatio: [0.5],
    })
  if (method === 'eth_getBalance') return reply(hex(gas))
  if (method === 'eth_getTransactionCount') return reply('0x1')
  if (method === 'eth_gasPrice') return reply(hex(gasPrice))
  if (method === 'eth_estimateGas') return reply(hex(100000n))
  if (method === 'eth_call') {
    const selector = params[0].data.slice(0, 10)
    const word = v => reply('0x' + v.toString(16).padStart(64, '0'))
    if (selector === toFunctionSelector('getL1Fee(bytes)'))
      return word(BigInt('0x' + params[0].data.slice(74, 138)))
    if (selector === toFunctionSelector('getOperatorFee(uint256)'))
      return word(3n)
    if (selector === toFunctionSelector('tokenRatio()')) return word(2n)
    if (selector === '0x70a08231') return word(available)
    if (selector === '0xdd62ed3e') return word(allowance)
    if (selector === '0x095ea7b3')
      return {
        jsonrpc: '2.0',
        id,
        error: { code: 3, message: 'execution reverted' },
      }
  }
  throw new Error('Unexpected RPC ' + method)
}
globalThis.fetch = async (req, init) => {
  const body = JSON.parse(init?.body ?? (await req.text()))
  return Response.json(Array.isArray(body) ? body.map(rpc) : rpc(body))
}

test('BNB full balance and an extra wei of call value cannot reach signing', async () => {
  const exact = request(one - fee)
  const result = await buildCheckedSwapPayload(exact)
  assert.equal(result.toAmount, (one - fee).toString())
  assert.equal(result.blockchainSpecific.value.gasLimit, '150000')
  assert.equal(result.blockchainSpecific.value.maxFeePerGasWei, '1100000000')
  await assert.rejects(buildCheckedSwapPayload(request(one)), /BNB/)
  await assert.rejects(
    buildCheckedSwapPayload(request(one - fee, bnb, 1n)),
    /0\.000000000000000001 BNB/
  )
  gas--
  try {
    await assert.rejects(buildCheckedSwapPayload(exact), /BNB/)
  } finally {
    gas = one
  }
})
test('an expired or mismatched quote is rejected before starting a swap', async () => {
  const stale = request(one - fee)
  stale.swapQuote.expiresAt = Date.now() - 1
  await assert.rejects(buildCheckedSwapPayload(stale), /swap_quote_expired/)
  const mismatched = request(one - fee)
  mismatched.swapQuote.requestedAmount++
  await assert.rejects(
    buildCheckedSwapPayload(mismatched),
    /swap_quote_expired/
  )
})

test('USDT can spend 100%, including approval, reset, and attached native value in the BNB budget', async () => {
  const input = request(available, stable, 10n)
  try {
    for (const [allowed, count] of [
      [available, 1n],
      [0n, 2n],
      [1n, 3n],
    ]) {
      allowance = allowed
      // Token approval is not yet available for simulation. The SDK inflates the route hint by 50%.
      gas = ((fee * 3n) / 2n) * count + 10n
      const result = await buildCheckedSwapPayload(input)
      assert.equal(result.toAmount, available.toString())
      assert.equal(result.blockchainSpecific.value.gasLimit, '225000')
      assert.equal(
        !!result.erc20ApprovePayload?.resetAllowanceFirst,
        count === 3n
      )
      gas--
      await assert.rejects(
        buildCheckedSwapPayload(input),
        /0\.000000000000000001 BNB/
      )
    }
    gas = one
    available--
    await assert.rejects(buildCheckedSwapPayload(input), /0\.000001 USDT/)
  } finally {
    gas = one
    allowance = 0n
    available = 1000000n
  }
})

test('every EVM network with a quote path prices a native maximum and keeps token units intact', async () => {
  const { EvmChain } = await import('@vultisig/core-chain/Chain')
  for (const chain of Object.values(EvmChain)) {
    const coin = { ...chainFeeCoin[chain], address }
    const max = await getSwapMaxAmount({ coin, balance: one })
    assert.ok(max < one && max > 0n, chain)
    assert.equal(await getSwapMaxAmount({ coin, balance: 1n }), 0n)
    assert.equal(
      await getSwapMaxAmount({ coin: { ...coin, id: token }, balance: one }),
      one
    )
  }
})

test('OP stack MAX includes the oracle surcharge before a quote exists', async () => {
  const coin = { ...chainFeeCoin.Base, address }
  const max = await getSwapMaxAmount({ coin, balance: one })
  const router = await getEvmRouterDepositFee(Chain.Base)
  assert.ok(one - max >= router.fee + 160n + 3n)
})

test('OP stack separately prices approval calldata and reset on top of the swap', async () => {
  const fromCoin = { ...stable, chain: Chain.Base }
  const keysignPayload = {
    coin: toCommCoin({ ...fromCoin, hexPublicKey: '11'.repeat(33) }),
    toAmount: String(available),
    erc20ApprovePayload: {
      amount: String(available),
      resetAllowanceFirst: true,
    },
    blockchainSpecific: {
      case: 'ethereumSpecific',
      value: { gasLimit: '120000', maxFeePerGasWei: '10' },
    },
  }
  const input = {
    amount: available,
    fromCoin,
    fromPublicKey: publicKey,
    walletCore,
    keysignPayload,
  }
  try {
    // Oracle in this fixture charges a wei per byte and a 3 wei operator fee.
    gas = 3n * (120000n * 10n + 160n + 3n) + 2n * 68n
    await checkSwapFunding(input)
    gas--
    await assert.rejects(checkSwapFunding(input), /0\.000000000000000001 ETH/)
  } finally {
    gas = one
  }
})

test('native NEAR reserves live gas plus storage, credits locked funds and caps stale balances', async () => {
  const coin = { ...chainFeeCoin.Near, address: 'swap.testnet' }
  const cost = { send_sir: 1, send_not_sir: 2, execution: 3 }
  const runtime_config = {
    storage_amount_per_byte: '1000',
    min_gas_purchase_price: '50',
    transaction_costs: {
      action_receipt_creation_config: cost,
      action_creation_config: {
        transfer_cost: cost,
        create_account_cost: cost,
        add_key_cost: { full_access_cost: cost },
      },
    },
  }
  const responses = {
    query: { amount: '10000000', locked: '2000', storage_usage: 1000 },
    block: {
      header: {
        height: 123,
        hash: '1'.repeat(32),
        gas_price: '100',
        latest_protocol_version: 80,
      },
    },
    EXPERIMENTAL_protocol_config: { runtime_config },
  }
  globalThis.fetch = async (req, init) => {
    const body = JSON.parse(init?.body ?? (await req.text()))
    if (body.params?.request_type === 'view_access_key')
      return Response.json({
        id: body.id,
        jsonrpc: '2.0',
        result: { nonce: 1, permission: 'FullAccess' },
      })
    assert.ok(body.method in responses)
    return Response.json({
      id: body.id,
      jsonrpc: '2.0',
      result: responses[body.method],
    })
  }
  assert.equal(await getSwapMaxAmount({ coin, balance: 10000000n }), 9000000n)
  assert.equal(await getSwapMaxAmount({ coin, balance: 3000000n }), 2000000n)
  const swap = (amount: bigint) => {
    const input = request(amount, coin)
    input.fromPublicKey = { data: () => new Uint8Array(32).fill(1) }
    input.swapQuote.quote.general.tx = {
      transfer: { to: '2'.repeat(64), amount, memo: '' },
    }
    return buildCheckedSwapPayload(input)
  }
  assert.equal((await swap(9000000n)).toAmount, '9000000')
  await assert.rejects(swap(9000001n), { maximum: 9000000n })
})

test('network deposits use their own floors or live fee, never the display price', async () => {
  globalThis.fetch = async req => {
    const path = new URL(req.url ?? req).pathname
    if (path.endsWith('/thorchain/network'))
      return Response.json({ native_tx_fee_rune: '1999999' })
    if (path.endsWith('/osmosis/txfees/v1beta1/cur_eip_base_fee'))
      return Response.json({ base_fee: '0.04' })
    if (path.endsWith('/cosmos/base/node/v1beta1/config'))
      return Response.json({ minimum_gas_price: '0.001uatom' })
    throw Error('Unexpected request ' + path)
  }
  for (const [chain, fee] of [
    [Chain.Ton, 10000000n],
    [Chain.Sui, 3000000n],
    [Chain.THORChain, 1999999n],
    [Chain.MayaChain, 2000000000n],
    [Chain.Cosmos, 7500n],
    [Chain.Noble, 30000n],
    [Chain.Osmosis, 15000n],
    [Chain.Dydx, 2500000000000000n],
    [Chain.Terra, 7500n],
    [Chain.TerraClassic, 8497500n],
    [Chain.Akash, 200000n],
  ] as const) {
    const coin = { ...chainFeeCoin[chain], address }
    assert.equal(
      await getSwapMaxAmount({ coin, balance: one }),
      one - fee,
      chain
    )
    assert.equal(await getSwapMaxAmount({ coin, balance: fee }), 0n)
  }
  for (const chain of [
    Chain.Cardano,
    Chain.Bittensor,
    Chain.Polkadot,
    Chain.QBTC,
  ])
    assert.equal(
      await getSwapMaxAmount({
        coin: { ...chainFeeCoin[chain], address },
        balance: one,
      }),
      null,
      chain
    )
})

test('TRON prices separate bandwidth pools, energy, activation, zero burn and native memo', async () => {
  const trxAddress = (n: number) =>
    btcAddress.toBase58Check(Buffer.alloc(20, n), 65)
  const fromCoin = { ...chainFeeCoin.Tron, address: trxAddress(1) }
  const usdt = { ...fromCoin, id: trxAddress(2), ticker: 'USDT' }
  const to = trxAddress(3)
  const swap = (coin, amount: bigint, memo?: string) => {
    const input = request(amount, coin)
    input.swapQuote.quote = {
      native: {
        swapChain: Chain.THORChain,
        inbound_address: to,
        expected_amount_out: '21000000',
        memo: memo ?? '',
        expiry: Math.floor(Date.now() / 1000) + 600,
        fees: {
          asset: 'SOL.SOL',
          affiliate: '0',
          outbound: '100',
          total: '100',
        },
      },
    }
    return buildCheckedSwapPayload(input)
  }
  let balance = 10000000
  let energy = 0
  let free = 1000
  let net = 0
  let active = true
  let memoFee = 1000000
  globalThis.fetch = async (req, init) => {
    const path = new URL(req.url ?? req).pathname
    const json = Response.json
    if (path.endsWith('/getaccountresource'))
      return json({ EnergyLimit: energy, freeNetLimit: free, NetLimit: net })
    if (path.endsWith('/getchainparameters'))
      return json({
        chainParameter: [
          { key: 'getEnergyFee', value: 100 },
          { key: 'getTransactionFee', value: 1000 },
          { key: 'getMemoFee', value: memoFee },
        ],
      })
    if (path.endsWith('/getaccount')) {
      const { address } = JSON.parse(init?.body ?? (await req.text()))
      return json(address === to && !active ? {} : { address, balance })
    }
    if (path.endsWith('/getnowblock'))
      return json({
        blockID: '01'.repeat(32),
        block_header: {
          raw_data: {
            timestamp: 1734567000000,
            version: 30,
            number: 1234,
            txTrieRoot: '01'.repeat(32),
            parentHash: '02'.repeat(32),
            witness_address: '41' + '03'.repeat(20),
          },
        },
      })
    if (path.endsWith('/triggerconstantcontract'))
      return json({ result: { result: true }, energy_used: 20000 })
    if (path.endsWith('/jsonrpc'))
      return json({ id: 1, jsonrpc: '2.0', result: hex(10000000n) })
    throw Error('Unexpected request ' + path)
  }
  assert.equal(
    await getSwapMaxAmount({ coin: fromCoin, balance: 10000000n }),
    9000000n
  )
  await swap(fromCoin, 10000000n)
  await assert.rejects(swap(fromCoin, 10000000n, 'memo'), /1 TRX/)
  memoFee = 2000000
  await assert.rejects(swap(fromCoin, 9000000n, 'memo'), /1 TRX/)
  active = false
  await assert.rejects(swap(fromCoin, 10000000n), /1\.1 TRX/)
  active = true
  balance = 1999999
  await assert.rejects(swap(usdt, 10000000n), /0\.000001 TRX/)
  energy = 20000
  balance = 0
  await swap(usdt, 10000000n)
  free = net = 200
  // Neither pool alone covers the signed envelope.
  await assert.rejects(swap(usdt, 10000000n), /TRX/)
  assert.equal(
    await getTronBandwidthFee({ address: fromCoin.address, bytes: 350 }),
    350000n
  )
  free = 350
  assert.equal(
    await getTronBandwidthFee({ address: fromCoin.address, bytes: 350 }),
    0n
  )
})
