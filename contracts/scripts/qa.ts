import { createHash } from 'node:crypto';
import { beginCell, toNano } from '@ton/core';
import { internal } from '@ton/ton';
import { SpaceFactory, storeCreateSpace } from '../build/space_SpaceFactory.ts';
import { SpaceVault } from '../build/space_SpaceVault.ts';
import { AE, AE_MASTER, CREATE_UNITS, HOLD_UNITS, jettonWalletOf, makeClient, networkConfig, opsWallet, waitForSeqno } from './lib.ts';

const domain = process.argv.find((a) => a.endsWith('.ton')) || 'qa-ops.ton';
const cfg = networkConfig();
const client = await makeClient(cfg);
const { wallet, secretKey } = await opsWallet();
const walletOpened = client.open(wallet);
const sender = walletOpened.sender(secretKey);

const factoryWrapper = await SpaceFactory.fromInit(wallet.address, AE_MASTER);
const factory = client.open(factoryWrapper);
const domainHash = BigInt('0x' + createHash('sha256').update(domain, 'utf8').digest('hex'));

const opsJetton = await jettonWalletOf(client, wallet.address);
const before = await fetch(`https://tonapi.io/v2/accounts/${wallet.address.toRawString()}/jettons/${AE_MASTER.toRawString()}`).then((r) => r.json());
console.log('AE before:', before.balance, 'ops jetton wallet:', opsJetton.toString({ bounceable: false }));

const createCell = beginCell().store(storeCreateSpace({ $$type: 'CreateSpace', domain })).endCell();
const body = beginCell()
  .storeUint(0x0f8a7ea5, 32)
  .storeUint(0, 64)
  .storeCoins(CREATE_UNITS)
  .storeAddress(factory.address)
  .storeAddress(wallet.address)
  .storeUint(0, 1)
  .storeCoins(toNano('0.15'))
  .storeBit(0)
  .storeSlice(createCell.beginParse())
  .endCell();

const seqno = await walletOpened.getSeqno();
await walletOpened.sendTransfer({
  seqno,
  secretKey,
  messages: [internal({ to: opsJetton, value: toNano('0.35'), bounce: true, body })]
});
await waitForSeqno(client, wallet, seqno);

let rec;
for (let i = 0; i < 20; i++) {
  rec = await factory.getVault(wallet.address, domainHash);
  if (rec.active) break;
  await new Promise((r) => setTimeout(r, 2000));
}
console.log('vault record:', { active: rec.active, vault: rec.vault.toString({ bounceable: false }), domain: rec.domain });
if (!rec.active) throw new Error('vault was not created');

const factoryJw = await jettonWalletOf(client, factory.address);
const fbal = await fetch(`https://tonapi.io/v2/accounts/${factoryJw.toRawString()}/jettons/${AE_MASTER.toRawString()}`).then((r) => r.json());
console.log('factory jetton wallet balance:', fbal.balance, '(expect 2900000000)');
const mid = await fetch(`https://tonapi.io/v2/accounts/${wallet.address.toRawString()}/jettons/${AE_MASTER.toRawString()}`).then((r) => r.json());
console.log('AE after create:', mid.balance, '(expect before - 300e7)');

const vault = client.open(SpaceVault.fromAddress(rec.vault));
const info = await vault.getInfo();
console.log('vault info:', { active: info.active, domain: info.domain });
const seqno2 = await walletOpened.getSeqno();
await vault.send(sender, { value: toNano('0.05') }, { $$type: 'CloseVault' });
await waitForSeqno(client, wallet, seqno2);
for (let i = 0; i < 20; i++) {
  const r2 = await factory.getVault(wallet.address, domainHash);
  if (!r2.active) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const rec2 = await factory.getVault(wallet.address, domainHash);
console.log('after close active:', rec2.active);
const end = await fetch(`https://tonapi.io/v2/accounts/${wallet.address.toRawString()}/jettons/${AE_MASTER.toRawString()}`).then((r) => r.json());
console.log('AE after close:', end.balance, '(expect before - 10e7 =', String(BigInt(before.balance) - 10n * AE), ')');
console.log('factory jw hold after close:', await fetch(`https://tonapi.io/v2/accounts/${factoryJw.toRawString()}/jettons/${AE_MASTER.toRawString()}`).then((r) => r.json()).then((j) => j.balance));
