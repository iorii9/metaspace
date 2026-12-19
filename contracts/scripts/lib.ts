import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Address } from '@ton/core';
import { mnemonicToPrivateKey } from '@ton/crypto';
import { TonClient, WalletContractV4 } from '@ton/ton';

export const AE_MASTER = Address.parse('EQDptzse--Atn4hDt2dGl3TxAN0Ak6taYXEiNKOg7EAibChH');
export const AE = 10n ** 7n;
export const CREATE_UNITS = 300n * AE;
export const HOLD_UNITS = 290n * AE;
export const BURN_UNITS = 10n * AE;

export function networkConfig(arg = process.argv.slice(2)) {
  const testnet = arg.includes('--testnet');
  return {
    testnet,
    name: testnet ? 'testnet' : 'mainnet',
    endpoint: testnet
      ? 'https://testnet.toncenter.com/api/v2/jsonRPC'
      : 'https://toncenter.com/api/v2/jsonRPC'
  };
}

export async function opsWallet() {
  const seedPath = process.env.METASPACE_OPS_SEED || path.join(os.homedir(), '.config/metaspace/ops.seed');
  const metaPath = path.join(os.homedir(), '.config/metaspace/ops.json');
  const mnemonic = fs.readFileSync(seedPath, 'utf8').trim().split(/\s+/);
  if (mnemonic.length !== 24) throw new Error('ops seed must contain 24 words');
  const key = await mnemonicToPrivateKey(mnemonic);
  const wallet = WalletContractV4.create({ workchain: 0, publicKey: key.publicKey });
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const raw = wallet.address.toRawString();
    if (meta.address && meta.address !== raw && meta.address !== wallet.address.toString({ bounceable: false })) {
      const expected = Address.parse(meta.address).toRawString();
      if (expected !== raw) throw new Error('ops seed does not match ops.json address');
    }
  }
  return { wallet, key, secretKey: key.secretKey };
}

function isRateLimit(e: any): boolean {
  const s = String(e?.response?.status ?? e?.status ?? '') + ' ' + String(e?.message ?? '');
  return /429|Ratelimit|rate limit/i.test(s);
}

async function paced<T>(fn: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      const r = await fn();
      await new Promise((res) => setTimeout(res, 1100));
      return r;
    } catch (e) {
      if (i >= tries || !isRateLimit(e)) throw e;
      await new Promise((res) => setTimeout(res, 2500 * (i + 1)));
    }
  }
}

export async function makeClient(cfg = networkConfig()) {
  const client = new TonClient({ endpoint: cfg.endpoint, apiKey: process.env.TONCENTER_API_KEY });
  const api: any = client.api;
  for (const m of ['getAddressInformation', 'callGetMethod', 'sendBoc', 'getTransactions', 'getMasterchainInfo']) {
    if (typeof api[m] === 'function') {
      const orig = api[m].bind(api);
      api[m] = (...args: any[]) => paced(() => orig(...args));
    }
  }
  return client;
}

export async function jettonWalletOf(client: TonClient, owner: Address): Promise<Address> {
  const res = await client.runMethod(AE_MASTER, 'get_wallet_address', [
    { type: 'slice', cell: (await import('@ton/core')).beginCell().storeAddress(owner).endCell() }
  ]);
  return res.stack.readAddress();
}

export async function waitForSeqno(client: TonClient, wallet: WalletContractV4, seqnoBefore: number, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  const opened = client.open(wallet);
  while (Date.now() < deadline) {
    const now = await opened.getSeqno();
    if (now > seqnoBefore) return now;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('timeout waiting for wallet seqno');
}
