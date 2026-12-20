import fs from 'node:fs';
import path from 'node:path';
import { toNano } from '@ton/core';
import { MetaspaceMeter } from '../build/meter_MetaspaceMeter.ts';
import { jettonWalletOf, makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const walletOpened = client.open(wallet);
const sender = walletOpened.sender(secretKey);

const meterWrapper = await MetaspaceMeter.fromInit(wallet.address);
const meter = client.open(meterWrapper);
const meterJw = await jettonWalletOf(client, meter.address);

console.log(`network:            ${cfg.name}`);
console.log(`ops:                ${wallet.address.toString({ bounceable: false })}`);
console.log(`meter:              ${meter.address.toString({ bounceable: false })}`);
console.log(`meter jetton wallet: ${meterJw.toString({ bounceable: false })}`);

const before = await client.getContractState(meter.address);
console.log(`meter state before: ${before.state}`);

if (before.state !== 'active') {
  const seqno = await walletOpened.getSeqno();
  await meter.send(sender, { value: toNano('0.5') }, {
    $$type: 'SetJettonWallet',
    wallet: meterJw
  });
  await waitForSeqno(client, wallet, seqno);
} else {
  const current = await meter.getJettonWalletAddress();
  if (current.toRawString() !== meterJw.toRawString()) {
    const seqno = await walletOpened.getSeqno();
    await meter.send(sender, { value: toNano('0.1') }, {
      $$type: 'SetJettonWallet',
      wallet: meterJw
    });
    await waitForSeqno(client, wallet, seqno);
  }
}

const after = await client.getContractState(meter.address);
console.log(`meter state after:  ${after.state}`);
if (after.state !== 'active') throw new Error('meter did not deploy');
const owner = await meter.getOwnerAddress();
const walletInContract = await meter.getJettonWalletAddress();
console.log(`owner in contract:  ${owner.toString({ bounceable: false })}`);
console.log(`jw in contract:     ${walletInContract.toString({ bounceable: false })}`);

const outDir = path.resolve('deployments');
fs.mkdirSync(outDir, { recursive: true });
const out = {
  network: cfg.name,
  endpoint: cfg.endpoint,
  meter: meter.address.toString({ bounceable: false }),
  meterRaw: meter.address.toRawString(),
  jettonWallet: meterJw.toString({ bounceable: false }),
  jettonWalletRaw: meterJw.toRawString(),
  owner: wallet.address.toString({ bounceable: false }),
  deployedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(outDir, `${cfg.name}-meter.json`), JSON.stringify(out, null, 2) + '\n');
console.log('saved:', path.join(outDir, `${cfg.name}-meter.json`));
