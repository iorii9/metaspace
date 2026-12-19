import { createHash } from 'node:crypto';
import { Address, beginCell, Cell, contractAddress } from '@ton/core';
import { storeCreateSpace } from '../build/space_SpaceFactory.ts';
import { AE_MASTER } from './lib.ts';

const factory = Address.parse('UQDGu5URJLEciEL3XypnKj4pYijEwxLNSyqlwwXtjs4pNwBR');
const domain = 'qa-ops.ton';
const creator = Address.parse('0:d8c17324051839d9adfee6955d9da21505f46d580f672a4bcff01e57d882793d');

const a = beginCell().store(storeCreateSpace({ $$type: 'CreateSpace', domain })).endCell();
const b = beginCell().storeUint(0x53504352, 32).storeStringRefTail(domain).endCell();
console.log('create payload equal:', a.equals(b));

const hash = BigInt('0x' + createHash('sha256').update(domain, 'utf8').digest('hex'));
const code = Cell.fromBase64('te6ccgECBwEAAXMAAij/AI6I9KQT9LzyyAvtUyDjA+1D2QECAWemRYK7UTQ0gABjhD6QNP/1AHQAfpA0gBVQGwVjhH6QNP/1AHQAfpAVTAE0VUCf+LbPGxVgAwLiMAHQctch0gDSAPpAIRA0UGZvBPhhAvhi7UTQ0gABjhD6QNP/1AHQAfpA0gBVQGwVjhH6QNP/1AHQAfpAVTAE0VUCf+IGkl8G4HAl10kgwh+VMQXTHzCRNuIgghBTVkNMuuMCwAAFwSEVsOMCXwXywIIEBQAKVHQyU0MB4jA0gWIL+EIkxwWRf5X4QiXHBeLy9IIAmahQBfL0cIIJycOAcFM0yFmCEFNWUkZQA8sfy//OySZVIFptbUADf8jPhYDKAM+EQM4B+gKAac9AAlxuAW6wk1vPgZ1Yz4aAz4SA9AD0AM+B4vQAyQH7AEQwBgAyQDTIfwHKAFVAUEXOEsv/AcjOzc7KAMntVAAuyH8BygBVQFBFzhLL/wHIzs3OygDJ7VQ=');
const data = beginCell()
  .storeBit(0)
  .storeAddress(creator)
  .storeUint(hash, 256)
  .storeStringRefTail(domain)
  .storeAddress(factory)
  .endCell();
const vault = contractAddress(0, { code, data });
console.log('vault (client formula):', vault.toString({ bounceable: false }));
console.log('vault matches mainnet QA: ', vault.toString({ bounceable: false }) === 'UQBD3KZVEXbXwk65RC5VaA5Qq1zGmTKa11w48MHB-E19hkIV');
