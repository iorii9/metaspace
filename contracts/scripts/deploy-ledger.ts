import fs from 'node:fs';
import path from 'node:path';
import { toNano } from '@ton/core';
import { MetaspaceLedger } from '../build/ledger_MetaspaceLedger.ts';
import { AE_MASTER, jettonWalletOf, makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const walletOpened = client.open(wallet);
const sender = walletOpened.sender(secretKey);

const ledgerWrapper = await MetaspaceLedger.fromInit(wallet.address);
const ledger = client.open(ledgerWrapper);
const ledgerJw = await jettonWalletOf(client, ledger.address);

console.log(`network:            ${cfg.name}`);
console.log(`ops:                ${wallet.address.toString({ bounceable: false })}`);
console.log(`ledger:             ${ledger.address.toString({ bounceable: false })}`);
console.log(`ledger jetton wallet: ${ledgerJw.toString({ bounceable: false })}`);

const before = await client.getContractState(ledger.address);
console.log(`ledger state before: ${before.state}`);

if (before.state !== 'active') {
  const seqno = await walletOpened.getSeqno();
  await ledger.send(sender, { value: toNano('0.5') }, {
    $$type: 'SetJettonWallet',
    wallet: ledgerJw
  });
  await waitForSeqno(client, wallet, seqno);
} else {
  const current = await ledger.getJettonWalletAddress();
  if (current.toRawString() !== ledgerJw.toRawString()) {
    const seqno = await walletOpened.getSeqno();
    await ledger.send(sender, { value: toNano('0.1') }, {
      $$type: 'SetJettonWallet',
      wallet: ledgerJw
    });
    await waitForSeqno(client, wallet, seqno);
  }
}

const after = await client.getContractState(ledger.address);
if (after.state !== 'active') throw new Error('ledger did not deploy');
const owner = await ledger.getOwnerAddress();
const walletInContract = await ledger.getJettonWalletAddress();
console.log(`ledger state after:  ${after.state}`);
console.log(`owner in contract:   ${owner.toString({ bounceable: false })}`);
console.log(`jw in contract:      ${walletInContract.toString({ bounceable: false })}`);

const outDir = path.resolve('deployments');
fs.mkdirSync(outDir, { recursive: true });
const out = {
  network: cfg.name,
  endpoint: cfg.endpoint,
  ledger: ledger.address.toString({ bounceable: false }),
  ledgerRaw: ledger.address.toRawString(),
  jettonWallet: ledgerJw.toString({ bounceable: false }),
  owner: wallet.address.toString({ bounceable: false }),
  deployedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(outDir, `${cfg.name}-ledger.json`), JSON.stringify(out, null, 2) + '\n');
console.log('saved:', path.join(outDir, `${cfg.name}-ledger.json`));
