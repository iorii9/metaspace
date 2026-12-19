import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Address, beginCell, toNano } from '@ton/core';
import { Blockchain } from '@ton/sandbox';
import {
  MetaspaceLedger,
  storeCharge
} from '../build/ledger_MetaspaceLedger.ts';
import { MockJettonWallet } from '../build/mock_jetton_MockJettonWallet.ts';

const AE = 10n ** 7n;
const MASTER = Address.parse('0:' + 'ab'.repeat(32));
const ROOM = 'metaspace.ton';

function roomHash(room: string): bigint {
  return BigInt('0x' + createHash('sha256').update(room, 'utf8').digest('hex'));
}

function creditKey(room: string, user: Address): bigint {
  return BigInt('0x' + beginCell()
    .storeUint(roomHash(room), 256)
    .storeAddress(user)
    .endCell()
    .hash()
    .toString('hex'));
}

function speakKey(room: string, user: Address): bigint {
  return BigInt('0x' + beginCell()
    .storeUint(1, 8)
    .storeUint(roomHash(room), 256)
    .storeAddress(user)
    .endCell()
    .hash()
    .toString('hex'));
}

function chargeForwardPayload(room: string) {
  const charge = beginCell().store(storeCharge({ $$type: 'Charge', room })).endCell();
  return beginCell().storeBit(0).storeSlice(charge.beginParse()).endCell().beginParse();
}

async function main() {
  const blockchain = await Blockchain.create();
  blockchain.now = 1_000_000;
  const owner = await blockchain.treasury('owner');
  const user = await blockchain.treasury('user');
  const other = await blockchain.treasury('other');

  const ledger = blockchain.openContract(await MetaspaceLedger.fromInit(owner.address));
  const ledgerJw = blockchain.openContract(await MockJettonWallet.fromInit(ledger.address, MASTER));
  const userJw = blockchain.openContract(await MockJettonWallet.fromInit(user.address, MASTER));
  const ownerJw = blockchain.openContract(await MockJettonWallet.fromInit(owner.address, MASTER));

  // Deploy + set the ledger's own Æ wallet in one message.
  await ledger.send(owner.getSender(), { value: toNano('1') }, {
    $$type: 'SetJettonWallet',
    wallet: ledgerJw.address
  });
  assert.ok((await ledger.getJettonWalletAddress()).equals(ledgerJw.address));

  // Seed the user and the owner with Æ.
  await userJw.send(user.getSender(), { value: toNano('0.2') }, { $$type: 'MintTokens', amount: 100n * AE });
  await ownerJw.send(owner.getSender(), { value: toNano('0.2') }, { $$type: 'MintTokens', amount: 0n });

  // A charge below 10 Æ is refunded.
  await userJw.send(user.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer',
    queryId: 0n,
    amount: 5n * AE,
    destination: ledger.address,
    responseDestination: user.address,
    customPayload: null,
    forwardTonAmount: toNano('0.15'),
    forwardPayload: chargeForwardPayload(ROOM)
  });
  assert.equal(await userJw.getBalance(), 100n * AE, 'small charge refunded');
  assert.equal(await ledger.getBalanceOf(creditKey(ROOM, user.address)), 0n);

  // Charge 10 Æ: credited to (room, user).
  await userJw.send(user.getSender(), { value: toNano('0.35') }, {
    $$type: 'JettonTransfer',
    queryId: 1n,
    amount: 10n * AE,
    destination: ledger.address,
    responseDestination: user.address,
    customPayload: null,
    forwardTonAmount: toNano('0.15'),
    forwardPayload: chargeForwardPayload(ROOM)
  });
  const key = creditKey(ROOM, user.address);
  assert.equal(await ledger.getBalanceOf(key), 10n * AE, 'charge credited');
  assert.equal(await ledger.getBalanceOf(creditKey('other.ton', user.address)), 0n, 'credit is per room');

  // 1 Æ chat message is debited from the prepaid credit.
  await ledger.send(user.getSender(), { value: toNano('0.05') }, {
    $$type: 'Chat',
    room: ROOM,
    text: 'hello from TON Storage'
  });
  assert.equal(await ledger.getBalanceOf(key), 9n * AE, 'chat costs 1 Æ');

  // A stranger with no credit cannot chat.
  await ledger.send(other.getSender(), { value: toNano('0.05') }, {
    $$type: 'Chat',
    room: ROOM,
    text: 'I have no credit'
  });
  assert.equal(await ledger.getBalanceOf(creditKey(ROOM, other.address)), 0n);

  // Send the whole credit into a speaking lease: 9 Æ -> 9 minutes.
  await ledger.send(user.getSender(), { value: toNano('0.05') }, {
    $$type: 'Speak',
    room: ROOM
  });
  const sk = speakKey(ROOM, user.address);
  assert.equal(await ledger.getSpeakingUntil(sk), BigInt(1_000_000 + 9 * 60), '9-minute lease');
  assert.equal(await ledger.getBalanceOf(key), 0n, 'lease uses the whole credit');

  // Stop after 90 seconds: 7 unused whole minutes return to credit.
  blockchain.now = 1_000_090;
  await ledger.send(user.getSender(), { value: toNano('0.05') }, {
    $$type: 'StopSpeaking',
    room: ROOM
  });
  assert.equal(await ledger.getSpeakingUntil(sk), 0n, 'speaking cleared');
  assert.equal(await ledger.getBalanceOf(key), 7n * AE, 'unused minutes refunded');

  // Withdraw: 5% commission, 95% back to the user, fee to the owner.
  await ledger.send(user.getSender(), { value: toNano('0.25') }, {
    $$type: 'Withdraw',
    room: ROOM
  });
  assert.equal(await ledger.getBalanceOf(key), 0n, 'credit removed');
  assert.equal(await userJw.getBalance(), 90n * AE + (7n * AE * 9500n) / 10000n, '95% returned');
  assert.equal(await ownerJw.getBalance(), (7n * AE * 500n) / 10000n, '5% fee to owner');
  assert.equal(await ledgerJw.getBalance(), 10n * AE - 7n * AE, 'voice spend stays in the ledger');
  assert.equal(await ledger.getRevenue(), 3n * AE, '1 Æ chat + 2 Æ used speaking are revenue');

  // Owner sweeps only the earned revenue; user credit is already zero.
  await ledger.send(owner.getSender(), { value: toNano('0.15') }, { $$type: 'Sweep' });
  assert.equal(await ledger.getRevenue(), 0n, 'revenue cleared');
  assert.equal(await ownerJw.getBalance(), (7n * AE * 500n) / 10000n + 3n * AE, 'owner received revenue');
  assert.equal(await ledgerJw.getBalance(), 0n, 'ledger is empty after sweep');

  console.log('MetaspaceLedger: all checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
