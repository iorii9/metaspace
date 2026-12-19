import fs from 'node:fs';
import path from 'node:path';
import { toNano } from '@ton/core';
import { SpaceFactory } from '../build/space_SpaceFactory.ts';
import { AE_MASTER, jettonWalletOf, makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const walletOpened = client.open(wallet);
const sender = walletOpened.sender(secretKey);

const factoryWrapper = await SpaceFactory.fromInit(wallet.address, AE_MASTER);
const factory = client.open(factoryWrapper);
const factoryJw = await jettonWalletOf(client, factory.address);

console.log(`network: ${cfg.name}`);
console.log(`ops:     ${wallet.address.toString({ bounceable: false })}`);
console.log(`factory: ${factory.address.toString({ bounceable: false })}`);
console.log(`factory jetton wallet: ${factoryJw.toString({ bounceable: false })}`);

const before = await client.getContractState(factory.address);
console.log(`factory state before: ${before.state}`);

let deployedNow = false;
if (before.state !== 'active') {
  const seqno = await walletOpened.getSeqno();
  await factory.send(sender, { value: toNano('0.3') }, {
    $$type: 'SetJettonWallet',
    wallet: factoryJw
  });
  await waitForSeqno(client, wallet, seqno);
  deployedNow = true;
}

const after = await client.getContractState(factory.address);
console.log(`factory state after:  ${after.state}`);
if (after.state !== 'active') throw new Error('factory did not deploy');

const owner = await factory.getOwnerAddress();
const walletInContract = await factory.getJettonWalletAddress();
console.log(`owner in contract:    ${owner.toString({ bounceable: false })}`);
console.log(`jw in contract:       ${walletInContract.toString({ bounceable: false })}`);
if (walletInContract.toRawString() !== factoryJw.toRawString()) {
  const seqno = await walletOpened.getSeqno();
  await factory.send(sender, { value: toNano('0.1') }, {
    $$type: 'SetJettonWallet',
    wallet: factoryJw
  });
  await waitForSeqno(client, wallet, seqno);
  console.log('jetton wallet updated in factory');
}

const outDir = path.resolve('deployments');
fs.mkdirSync(outDir, { recursive: true });
const out = {
  network: cfg.name,
  endpoint: cfg.endpoint,
  factory: factory.address.toString({ bounceable: false, testOnly: false }),
  factoryRaw: factory.address.toRawString(),
  jettonMaster: AE_MASTER.toString({ bounceable: false }),
  jettonWallet: factoryJw.toString({ bounceable: false }),
  owner: wallet.address.toString({ bounceable: false }),
  deployedAt: new Date().toISOString()
};
fs.writeFileSync(path.join(outDir, `${cfg.name}.json`), JSON.stringify(out, null, 2) + '\n');
console.log('saved:', path.join(outDir, `${cfg.name}.json`));
console.log(deployedNow ? 'deployed in this run' : 'already deployed');
