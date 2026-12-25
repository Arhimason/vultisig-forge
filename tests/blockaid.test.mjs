// No network, vault, private keys, signature or broadcast.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initWasm } from '@trustwallet/wallet-core'
import { chainFeeCoin } from '@vultisig/core-chain/coin/chainFeeCoin'
import { knownTokens } from '@vultisig/core-chain/coin/knownTokens'
import { getTxBlockaidSimulation } from '@vultisig/core-chain/security/blockaid/tx/simulation'
import { getTxBlockaidValidation } from '@vultisig/core-chain/security/blockaid/tx/validation'
import { getEvmSigningInputs } from '@vultisig/core-mpc/keysign/signingInputs/resolvers/evm'
import { getBlockaidTxSimulationInput } from '@vultisig/core-mpc/security/blockaid/tx/simulation/input'
import { getBlockaidTxValidationInput } from '@vultisig/core-mpc/security/blockaid/tx/validation/input'
import { toCommCoin } from '@vultisig/core-mpc/types/utils/commCoin'
import { decodeFunctionData, erc20Abi, parseUnits } from 'viem'

const walletCore = await initWasm()
const sender = '0x0000000000000000000000000000000000000001'
const receiver = '0x0000000000000000000000000000000000000002'
const usdt = knownTokens.BSC.find(c => c.ticker === 'USDT')
const usdc = knownTokens.Ethereum.find(c => c.ticker === 'USDC')
const transfer = (asset, amount = '3') => ({
  coin: toCommCoin({ ...asset, address: sender }),
  toAddress: receiver,
  toAmount: String(parseUnits(amount, asset.decimals)),
  memo: '',
  blockchainSpecific: {
    case: 'ethereumSpecific',
    value: {
      nonce: 0n,
      gasLimit: '80000',
      maxFeePerGasWei: '1000000000',
      priorityFee: '0',
    },
  },
})

for (const [mode, build, request] of [
  ['validation', getBlockaidTxValidationInput, getTxBlockaidValidation],
  ['simulation', getBlockaidTxSimulationInput, getTxBlockaidSimulation],
]) {
  async function scan(t, payload) {
    let body
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.ok(url.endsWith('/evm/json-rpc/scan'))
      body = JSON.parse(init.body)
      return Response.json({ [mode]: {} })
    })
    await request(await build({ payload, walletCore }))
    assert.equal(body.data.method, 'eth_sendTransaction')
    assert.equal(body.chain, payload.coin.chain.toLowerCase())
    assert.equal(body.data.params.length, 1)
    const [tx] = body.data.params
    assert.equal(tx.from, sender)
    return tx
  }

  for (const [asset, value] of [
    [usdt, '3'],
    [usdc, '1.234567'],
  ]) {
    test(`${mode} matches the unsigned ${value} ${asset.ticker} transfer on ${asset.chain}`, async t => {
      const payload = transfer(asset, value)
      const tx = await scan(t, payload)
      const [input] = await getEvmSigningInputs({
        keysignPayload: payload,
        walletCore,
      })
      assert.equal(input.transaction.transfer, null)
      assert.equal(input.transaction.contractGeneric, null)
      const token = input.transaction.erc20Transfer
      assert.equal(tx.to, asset.id)
      assert.equal(tx.to, input.toAddress)
      const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data })
      assert.equal(decoded.functionName, 'transfer')
      assert.deepEqual(decoded.args, [receiver, BigInt(payload.toAmount)])
      assert.deepEqual(decoded.args, [
        token.to,
        BigInt('0x' + Buffer.from(token.amount).toString('hex')),
      ])
      assert.equal(tx.value, '0x0')
    })
  }

  test(`${mode} retains native BNB value`, async t => {
    const payload = transfer(chainFeeCoin.BSC)
    const tx = await scan(t, payload)
    assert.equal(tx.to, receiver)
    assert.equal(BigInt(tx.value), BigInt(payload.toAmount))
    assert.equal(tx.data, '0x')
  })

  test(`${mode} preserves contract call data`, async t => {
    const payload = { ...transfer(usdt, '0'), memo: '0x12345678' }
    const tx = await scan(t, payload)
    assert.equal(tx.to, receiver)
    assert.equal(tx.data, payload.memo)
    assert.equal(BigInt(tx.value), 0n)
  })

  test(`${mode} keeps the quoted swap value`, async t => {
    const quote = { tx: { to: receiver, value: '0x42', data: '0xabcdef' } }
    const swapPayload = { case: 'swapkitSwapPayload', value: { quote } }
    const tx = await scan(t, { ...transfer(usdt), swapPayload })
    assert.deepEqual(tx, { from: sender, ...quote.tx })
  })
}
