import { createHash } from 'node:crypto';
import { Address, beginCell, internal, toNano } from '@ton/core';
import { MetaspaceLedger } from '../build/ledger_MetaspaceLedger.ts';
import { MetaspaceMeter } from '../build/meter_MetaspaceMeter.ts';
import { jettonWalletOf, makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const walletOpened = client.open(wallet);
const sender = walletOpened.sender(secretKey);

const AE = 10n ** 7n;
const ROOM = 'metaspace.ton';
const USER = Address.parse('0:6bfe14c3784a366822491e5b9a435b0f86273f816c9cfe104128cc5dea95f543');
const MIGRATE_UNITS = 573n * AE;
const MIGRATE_RAW = '0:8895f4bb726c5f5c9913f3529293627fc12a77bf622b6bbb38222f3ed5dea0b4';

const ledger = client.open(await MetaspaceLedger.fromInit(wallet.address));
const meter = client.open(MetaspaceMeter.fromAddress(Address.parse(MIGRATE_RAW)));
const opsJw = await jettonWalletOf(client, wallet.address);
const meterJw = await jettonWalletOf(client, meter.address);

console.log('ledger  ', ledger.address.toString({ bounceable: false }));
console.log('meter   ', meter.address.toString({ bounceable: false }));
console.log('ops jw  ', opsJw.toString({ bounceable: false }));
console.log('meter jw', meterJw.toString({ bounceable: false }));

const creditKey = (room: string, user: Address) => {
  const hash = BigInt('0x' + createHash('sha256').update(room, 'utf8').digest('hex'));
  return BigInt('0x' + beginCell().storeUint(hash, 256).storeAddress(user).endCell().hash().toString('hex'));
};
const key = creditKey(ROOM, USER);
console.log('old revenue:', await ledger.getRevenue(), 'new balance before:', await meter.getBalanceOf(key));

const oldRevenue = await ledger.getRevenue();
if (oldRevenue !== 610n * AE) throw new Error('unexpected old ledger revenue: ' + oldRevenue);
if (await meter.getBalanceOf(key) !== 0n) throw new Error('meter balance already migrated');

// 1. Sweep the old ledger revenue (610 Æ) to the ops Æ wallet.
let seqno = await walletOpened.getSeqno();
await ledger.send(sender, { value: toNano('0.2') }, { $$type: 'Sweep' });
await waitForSeqno(client, wallet, seqno);
await new Promise((r) => setTimeout(r, 5000));
console.log('old revenue after sweep:', await ledger.getRevenue());
if (await ledger.getRevenue() !== 0n) throw new Error('sweep did not clear revenue');

// 2. Move 573 Æ to the new meter's own Æ wallet (plain transfer, no payload).
const transfer = beginCell()
  .storeUint(0x0f8a7ea5, 32)
  .storeUint(0, 64)
  .storeCoins(MIGRATE_UNITS)
  .storeAddress(meter.address)
  .storeAddress(wallet.address)
  .storeUint(0, 1)
  .storeCoins(0)
  .storeBit(0)
  .endCell();
seqno = await walletOpened.getSeqno();
await walletOpened.sendTransfer({
  seqno,
  secretKey,
  messages: [internal({ to: opsJw, value: toNano('0.2'), bounce: true, body: transfer })]
});
await waitForSeqno(client, wallet, seqno);
await new Promise((r) => setTimeout(r, 5000));

// 3. Credit the user's room balance in the new meter.
seqno = await walletOpened.getSeqno();
await meter.send(sender, { value: toNano('0.05') }, {
  $$type: 'GrantCredit', room: ROOM, user: USER, amount: MIGRATE_UNITS
});
await waitForSeqno(client, wallet, seqno);
await new Promise((r) => setTimeout(r, 4000));
console.log('new balance:', await meter.getBalanceOf(key), 'new revenue:', await meter.getRevenue());
if (await meter.getBalanceOf(key) !== MIGRATE_UNITS) throw new Error('migration credit mismatch');
console.log('migration complete');
