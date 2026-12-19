import { toNano } from '@ton/core';
import { MetaspaceLedger } from '../build/ledger_MetaspaceLedger.ts';
import { makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const ledger = client.open(await MetaspaceLedger.fromInit(wallet.address));
const revenue = await ledger.getRevenue();
console.log(`ledger: ${ledger.address.toString({ bounceable: false })}`);
console.log(`revenue: ${revenue} units`);
if (revenue === 0n) {
  console.log('nothing to sweep');
  process.exit(0);
}
const seqno = await client.open(wallet).getSeqno();
await ledger.send(client.open(wallet).sender(secretKey), { value: toNano('0.15') }, { $$type: 'Sweep' });
await waitForSeqno(client, wallet, seqno);
await new Promise((r) => setTimeout(r, 3000));
console.log(`revenue after sweep: ${await ledger.getRevenue()} units`);
