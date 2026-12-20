import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beginCell, toNano } from '@ton/core';
import { Blockchain } from '@ton/sandbox';
import { SpaceFactory, storeCreateSpace } from '../build/space_SpaceFactory.ts';
import { SpaceVault } from '../build/space_SpaceVault.ts';
import { MockJettonWallet } from '../build/mock_jetton_MockJettonWallet.ts';

const AE = 10n ** 7n;
const CREATE = 300n * AE;
const HOLD = 290n * AE;
const BURN = 10n * AE;
const MASTER = '0:' + 'ab'.repeat(32);

function domainHash(domain: string): bigint {
  return BigInt('0x' + createHash('sha256').update(domain, 'utf8').digest('hex'));
}

function transferPayload(domain: string) {
  const create = beginCell().store(storeCreateSpace({ $$type: 'CreateSpace', domain })).endCell();
  return beginCell().storeBit(0).storeSlice(create.beginParse()).endCell().beginParse();
}

async function main() {
  const blockchain = await Blockchain.create();
  const owner = await blockchain.treasury('owner');
  const creator = await blockchain.treasury('creator');
  const other = await blockchain.treasury('other');

  const masterAddr = (await import('@ton/core')).Address.parse(MASTER);
  const factory = blockchain.openContract(await SpaceFactory.fromInit(owner.address, masterAddr));
  const factoryJwInit = await MockJettonWallet.fromInit(factory.address, masterAddr);
  const factoryJw = blockchain.openContract(factoryJwInit);

  // Deploy factory and set its jetton wallet (address computed off-chain from the jetton master).
  await factory.send(owner.getSender(), { value: toNano('1') }, {
    $$type: 'SetJettonWallet',
    wallet: factoryJw.address
  });
  assert.ok((await factory.getJettonWalletAddress()).equals(factoryJw.address));

  // The jetton master returns unused gas after the burn as an `excess`
  // message. It must be accepted; otherwise the wallet shows a failed action.
  const excess = await other.send({
    to: factory.address,
    value: toNano('0.05'),
    body: beginCell().storeUint(0xd53276db, 32).storeUint(0, 64).endCell()
  });
  const excessTx = excess.transactions[0];
  assert.equal(excessTx.description.type, 'generic');
  const excessCp = excessTx.description.computePhase;
  assert.equal(excessCp.type, 'vm');
  assert.equal(excessCp.success, true, 'excess message is handled');

  // Creator's jetton wallet: deploy + mint 1000 Æ.
  const creatorJw = blockchain.openContract(await MockJettonWallet.fromInit(creator.address, masterAddr));
  await creatorJw.send(creator.getSender(), { value: toNano('0.2') }, { $$type: 'MintTokens', amount: 1000n * AE });
  assert.equal(await creatorJw.getBalance(), 1000n * AE);

  // Wrong amount (100 Æ) is refunded, no vault created.
  await creatorJw.send(creator.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer',
    queryId: 0n,
    amount: 100n * AE,
    destination: factory.address,
    responseDestination: creator.address,
    customPayload: null,
    forwardTonAmount: toNano('0.15'),
    forwardPayload: transferPayload('sunclock.ton')
  });
  assert.equal(await creatorJw.getBalance(), 1000n * AE, 'wrong amount refunded');
  assert.equal((await factory.getVault(creator.address, domainHash('sunclock.ton'))).active, false);

  // Correct creation: 300 Æ → 10 burned, 290 held; vault deployed.
  await creatorJw.send(creator.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer',
    queryId: 1n,
    amount: CREATE,
    destination: factory.address,
    responseDestination: creator.address,
    customPayload: null,
    forwardTonAmount: toNano('0.15'),
    forwardPayload: transferPayload('sunclock.ton')
  });
  assert.equal(await creatorJw.getBalance(), 700n * AE, 'creator paid 300 Æ');
  assert.equal(await factoryJw.getBalance(), HOLD, 'factory holds 290 Æ after burn');

  const hash = domainHash('sunclock.ton');
  const rec = await factory.getVault(creator.address, hash);
  assert.equal(rec.active, true);
  assert.equal(rec.domain, 'sunclock.ton');
  const vault = blockchain.openContract(SpaceVault.fromAddress(rec.vault));
  const info = await vault.getInfo();
  assert.equal(info.active, true);
  assert.equal(info.domain, 'sunclock.ton');
  assert.ok(info.creator.equals(creator.address));

  // Duplicate creation is refused and the 300 Æ is refunded.
  await creatorJw.send(creator.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer',
    queryId: 2n,
    amount: CREATE,
    destination: factory.address,
    responseDestination: creator.address,
    customPayload: null,
    forwardTonAmount: toNano('0.15'),
    forwardPayload: transferPayload('sunclock.ton')
  });
  assert.equal(await creatorJw.getBalance(), 700n * AE, 'duplicate refunded');
  assert.equal(await factoryJw.getBalance(), HOLD, 'hold unchanged');

  // A stranger cannot close the vault.
  await vault.send(other.getSender(), { value: toNano('0.05') }, { $$type: 'CloseVault' });
  assert.equal((await vault.getInfo()).active, true);

  // Creator closes the vault: 290 Æ returns, vault is inactive.
  await vault.send(creator.getSender(), { value: toNano('0.05') }, { $$type: 'CloseVault' });
  assert.equal((await vault.getInfo()).active, false);
  assert.equal((await factory.getVault(creator.address, hash)).active, false);
  assert.equal(await creatorJw.getBalance(), 990n * AE, '290 Æ refunded; 10 Æ burned');
  assert.equal(await factoryJw.getBalance(), 0n, 'hold released');

  // Second space for the keeper (force refund) path: owner closes, creator is refunded.
  await creatorJw.send(creator.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer',
    queryId: 3n,
    amount: CREATE,
    destination: factory.address,
    responseDestination: creator.address,
    customPayload: null,
    forwardTonAmount: toNano('0.15'),
    forwardPayload: transferPayload('test.ton')
  });
  const hash2 = domainHash('test.ton');
  const rec2 = await factory.getVault(creator.address, hash2);
  assert.equal(rec2.active, true);
  // Only the owner can force a refund.
  await factory.send(other.getSender(), { value: toNano('0.1') }, {
    $$type: 'ForceRefund',
    domainHash: hash2,
    creator: creator.address
  });
  assert.equal((await factory.getVault(creator.address, hash2)).active, true);
  await factory.send(owner.getSender(), { value: toNano('0.15') }, {
    $$type: 'ForceRefund',
    domainHash: hash2,
    creator: creator.address
  });
  assert.equal((await factory.getVault(creator.address, hash2)).active, false);
  assert.equal(await creatorJw.getBalance(), 980n * AE, 'force refund returned the hold');

  console.log('SpaceVault / SpaceFactory: all checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
