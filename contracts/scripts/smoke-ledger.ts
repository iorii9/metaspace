import { createHash } from 'node:crypto';
import { Address, beginCell, internal, toNano } from '@ton/core';
import { MetaspaceLedger, storeCharge } from '../build/ledger_MetaspaceLedger.ts';
import { makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const walletOpened = client.open(wallet);
const ledger = client.open(await MetaspaceLedger.fromInit(wallet.address));
const opsJw = await import('./lib.ts').then((m) => m.jettonWalletOf(client, wallet.address));

const ROOM = 'qa-smoke.ton';
const AE = 10n ** 7n;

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
async function poll<T>(label: string, fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 60000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  while (Date.now() < deadline) {
    last = await fn();
    console.log(label, String(last));
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error(label + ' timed out');
}

const key = creditKey(ROOM, wallet.address);
console.log('ledger:', ledger.address.toString(), 'ops jw:', opsJw.toString());
console.log('before:', await ledger.getBalanceOf(key));

// 1. Charge 10 Æ into the QA room.
const charge = beginCell().store(storeCharge({ $$type: 'Charge', room: ROOM })).endCell();
const transfer = beginCell()
  .storeUint(0x0f8a7ea5, 32)
  .storeUint(0, 64)
  .storeCoins(10n * AE)
  .storeAddress(ledger.address)
  .storeAddress(wallet.address)
  .storeUint(0, 1)
  .storeCoins(toNano('0.1'))
  .storeBit(0)
  .storeSlice(charge.beginParse())
  .endCell();
let seqno = await walletOpened.getSeqno();
await walletOpened.sendTransfer({
  seqno,
  secretKey,
  messages: [internal({ to: opsJw, value: toNano('0.2'), bounce: true, body: transfer })]
});
await waitForSeqno(client, wallet, seqno);
await poll('balance after charge', () => ledger.getBalanceOf(key), (v) => v === 10n * AE);

// 2. Send one 1 Æ chat message.
seqno = await walletOpened.getSeqno();
await walletOpened.sendTransfer({
  seqno,
  secretKey,
  messages: [internal({
    to: ledger.address,
    value: toNano('0.05'),
    bounce: true,
    body: beginCell()
      .storeUint(0x53504348, 32)
      .storeStringRefTail(ROOM)
      .storeStringRefTail('ledger smoke test')
      .endCell()
  })]
});
await waitForSeqno(client, wallet, seqno);
await poll('balance after chat', () => ledger.getBalanceOf(key), (v) => v === 9n * AE);

// 3. Withdraw the remaining 9 Æ: 5% fee, 8.55 Æ returned.
const jettonBalance = async (address: Address) => (await client.runMethod(address, 'get_wallet_data')).stack.readBigNumber();
const opsJwBefore = await jettonBalance(opsJw);
seqno = await walletOpened.getSeqno();
await walletOpened.sendTransfer({
  seqno,
  secretKey,
  messages: [internal({
    to: ledger.address,
    value: toNano('0.25'),
    bounce: true,
    body: beginCell()
      .storeUint(0x53505744, 32)
      .storeStringRefTail(ROOM)
      .endCell()
  })]
});
await waitForSeqno(client, wallet, seqno);
await poll('balance after withdraw', () => ledger.getBalanceOf(key), (v) => v === 0n);
await new Promise((r) => setTimeout(r, 5000));
const opsJwAfter = await jettonBalance(opsJw);
console.log('ops Æ wallet delta:', opsJwAfter - opsJwBefore, 'units');
console.log('ledger:', ledger.address.toString({ bounceable: false }));
