import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Address, beginCell, toNano } from '@ton/core';
import { Blockchain } from '@ton/sandbox';
import { MetaspaceMeter, storeCharge } from '../build/meter_MetaspaceMeter.ts';
import { MockJettonWallet } from '../build/mock_jetton_MockJettonWallet.ts';

const AE = 10n ** 7n;
const MASTER = Address.parse('0:' + 'ab'.repeat(32));
const ROOM = 'metaspace.ton';

function creditKey(room: string, user: Address): bigint {
  const hash = BigInt('0x' + createHash('sha256').update(room, 'utf8').digest('hex'));
  return BigInt('0x' + beginCell().storeUint(hash, 256).storeAddress(user).endCell().hash().toString('hex'));
}
function chargeForwardPayload(room: string) {
  const charge = beginCell().store(storeCharge({ $$type: 'Charge', room })).endCell();
  return beginCell().storeBit(0).storeSlice(charge.beginParse()).endCell().beginParse();
}

async function main() {
  const blockchain = await Blockchain.create();
  const owner = await blockchain.treasury('owner');
  const user = await blockchain.treasury('user');
  const other = await blockchain.treasury('other');

  const meter = blockchain.openContract(await MetaspaceMeter.fromInit(owner.address));
  const meterJw = blockchain.openContract(await MockJettonWallet.fromInit(meter.address, MASTER));
  const userJw = blockchain.openContract(await MockJettonWallet.fromInit(user.address, MASTER));
  const ownerJw = blockchain.openContract(await MockJettonWallet.fromInit(owner.address, MASTER));
  await meter.send(owner.getSender(), { value: toNano('1') }, { $$type: 'SetJettonWallet', wallet: meterJw.address });
  assert.ok((await meter.getJettonWalletAddress()).equals(meterJw.address));

  await userJw.send(user.getSender(), { value: toNano('0.2') }, { $$type: 'MintTokens', amount: 100n * AE });
  await ownerJw.send(owner.getSender(), { value: toNano('0.2') }, { $$type: 'MintTokens', amount: 0n });

  const key = creditKey(ROOM, user.address);
  await userJw.send(user.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer', queryId: 0n, amount: 10n * AE,
    destination: meter.address, responseDestination: user.address, customPayload: null,
    forwardTonAmount: toNano('0.15'), forwardPayload: chargeForwardPayload(ROOM)
  });
  assert.equal(await meter.getBalanceOf(key), 10n * AE, 'charge credited');

  async function debit(sender: any, userAddr: Address, amount: bigint, nonce: bigint) {
    await meter.send(sender, { value: toNano('0.05') }, {
      $$type: 'Debit', room: ROOM, user: userAddr, amount, nonce
    });
  }

  await debit(other.getSender(), user.address, 3n * AE, 1n);
  assert.equal(await meter.getBalanceOf(key), 10n * AE, 'non-operator debit ignored');

  await debit(owner.getSender(), user.address, 3n * AE, 1n);
  assert.equal(await meter.getBalanceOf(key), 7n * AE, 'operator debit');
  assert.equal(await meter.getRevenue(), 3n * AE, 'revenue tracks voice');
  assert.equal(await meter.getNonceOf(key), 1n, 'nonce stored');

  await debit(owner.getSender(), user.address, 3n * AE, 1n);
  assert.equal(await meter.getBalanceOf(key), 7n * AE, 'duplicate nonce is a no-op');
  assert.equal(await meter.getRevenue(), 3n * AE, 'duplicate nonce does not double-debit');

  await debit(owner.getSender(), user.address, 999n * AE, 2n);
  assert.equal(await meter.getBalanceOf(key), 7n * AE, 'cannot overdraw');

  // Fund the meter with jettons for the migrated balance, then grant it.
  await ownerJw.send(owner.getSender(), { value: toNano('0.2') }, { $$type: 'MintTokens', amount: 5n * AE });
  await ownerJw.send(owner.getSender(), { value: toNano('0.3') }, {
    $$type: 'JettonTransfer', queryId: 2n, amount: 5n * AE,
    destination: meter.address, responseDestination: owner.address, customPayload: null,
    forwardTonAmount: 0n, forwardPayload: beginCell().endCell().beginParse()
  });
  assert.equal(await meterJw.getBalance(), 15n * AE, 'meter funded with jettons');

  await meter.send(owner.getSender(), { value: toNano('0.05') }, {
    $$type: 'GrantCredit', room: ROOM, user: other.address, amount: 5n * AE
  });
  assert.equal(await meter.getBalanceOf(creditKey(ROOM, other.address)), 5n * AE, 'owner can migrate credit');
  await meter.send(other.getSender(), { value: toNano('0.05') }, {
    $$type: 'GrantCredit', room: ROOM, user: other.address, amount: 1n * AE
  });
  assert.equal(await meter.getBalanceOf(creditKey(ROOM, other.address)), 5n * AE, 'non-owner cannot grant');

  await meter.send(user.getSender(), { value: toNano('0.25') }, { $$type: 'Withdraw', room: ROOM });
  assert.equal(await meter.getBalanceOf(key), 0n, 'credit removed');
  assert.equal(await userJw.getBalance(), 90n * AE + (7n * AE * 9500n) / 10000n, '95% returned');
  assert.equal(await ownerJw.getBalance(), (7n * AE * 500n) / 10000n, '5% fee to owner');

  await meter.send(owner.getSender(), { value: toNano('0.15') }, { $$type: 'Sweep' });
  assert.equal(await meter.getRevenue(), 0n, 'revenue cleared');
  assert.equal(await ownerJw.getBalance(), (7n * AE * 500n) / 10000n + 3n * AE, 'owner received revenue');
  assert.equal(await meterJw.getBalance(), 5n * AE, 'granted credit remains backed');

  console.log('MetaspaceMeter: all checks passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
