// main.mjs — Airdrop detector (v3)
// Run:
//   npm i ethers dotenv
//   node main.mjs --rpc RPC_URL --airdrop 0xAIRDROP --account 0xYOU [--index N] [--round N] [--token 0xTOKEN] [--tokenId N] [--abi ./impl_abi.json]

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { ethers } from 'ethers';

/* ============ CLI & ENV ============ */
function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return (!v || v.startsWith('--')) ? true : v;
}
const RPC      = arg('rpc',      process.env.RPC);
const AIRDROP  = arg('airdrop',  process.env.AIRDROP_ADDRESS);
const ACCOUNT  = (arg('account', process.env.ACCOUNT) || '').trim();
const TOKEN    = arg('token',    process.env.TOKEN_ADDRESS);
const INDEX    = arg('index') != null ? Number(arg('index')) :
                 (process.env.CLAIM_INDEX != null ? Number(process.env.CLAIM_INDEX) : null);
const ROUND    = arg('round') != null ? Number(arg('round')) :
                 (process.env.CLAIM_ROUND != null ? Number(process.env.CLAIM_ROUND) : null);
const TOKENID  = arg('tokenId') != null ? BigInt(arg('tokenId')) :
                 (process.env.CLAIM_TOKENID != null ? BigInt(process.env.CLAIM_TOKENID) : null);
const ABI_PATH = arg('abi',      null);

if (!RPC || !AIRDROP || !ACCOUNT || !ethers.isAddress(AIRDROP) || !ethers.isAddress(ACCOUNT)) {
  console.error('Usage: node main.mjs --rpc RPC --airdrop 0xADDR --account 0xYOU [--index N] [--round N] [--token 0xERC20] [--tokenId N] [--abi ./impl_abi.json]');
  process.exit(1);
}
const provider = new ethers.JsonRpcProvider(RPC);

/* ============ Proxy helpers ============ */
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const EIP1967_IMPL_SLOT  = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const EIP1967_BEACON_SLOT= '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

async function getStorage(addr, slot) {
  try { return await provider.getStorage(addr, slot); } catch { return null; }
}
function slotToAddress(hex) {
  if (!hex || hex === '0x' || hex === '0x0') return null;
  try {
    const addr = ethers.getAddress('0x' + hex.slice(-40));
    return addr === ZERO_ADDR ? null : addr;
  } catch { return null; }
}

/* ============ ABI bundles (built-in) ============ */
// Merkle (index-based)
const ABI_MERKLE_INDEX = [
  "function merkleRoot() view returns (bytes32)",
  "function isClaimed(uint256) view returns (bool)",
  "function claim(uint256 index, address account, uint256 amount, bytes32[] proof)"
];
// Merkle (beneficiary, no index) — e.g., UDrop style
const ABI_MERKLE_BENEF = [
  "function ROOT() view returns (bytes32)",
  "function TOKEN() view returns (address)",
  "function claimed(address) view returns (bool)",
  "function active() view returns (bool)",
  "function claim(address beneficiary, uint256 amount, bytes32[] proof)"
];
// Round Merkle
const ABI_ROUND = [
  "function merkleRoot(uint256) view returns (bytes32)",
  "function claim(uint256 round, address account, uint256 amount, bytes32[] proof)"
];
// Signature-based
const ABI_SIGNATURE = [
  "function signer() view returns (address)",
  "function claim(uint256 amount, uint256 nonce, bytes signature)"
];
// Mapping
const ABI_MAPPING = [
  "function claimable(address) view returns (uint256)",
  "function allocations(address) view returns (uint256)",
  "function amounts(address) view returns (uint256)",
  "function getClaimable(address) view returns (uint256)",
  "function claim()"
];
// NFT-gated signals
const ABI_NFT = [
  "function nftContract() view returns (address)",
  "function ownerOf(uint256) view returns (address)",
  "function claimed(uint256) view returns (bool)",
  "function claim(uint256 tokenId)"
];
// Variants (non-standar)
const ABI_VARIANTS = [
  "function airdropRoot() view returns (bytes32)",
  "function root() view returns (bytes32)",
  "function userClaimed(address) view returns (bool)",
  "function hasClaimed(address) view returns (bool)",
  "function claimedAmount(address) view returns (uint256)",
  "function rewardsOf(address) view returns (uint256)",
  "function getAmount(address) view returns (uint256)",
  "function getAmounts(address) view returns (uint256)",
  "function claimableOf(address) view returns (uint256)",
  "function claimFor(address,uint256,bytes32[])",
  "function claimTo(address,uint256,bytes32[])",
  "function claimTokens(address)",
  "function claimRewards(address)",
  "function redeem(address)",
  "function withdraw(address)",
  "function collect(address)"
];
// NEW: Claim + PreDeposit + Stake combo
const ABI_CLAIM_AND_STAKE = [
  "function claimAndStake(uint256 tranche,uint256 claimableAmount,bytes32[] merkleProof,uint256[] nftTokenIds,uint128 preDepositAmount,uint8 vaultId)",
  "function claimAndDeposit(uint256 claimableAmount,bytes32[] merkleProof,uint256 preDepositAmount)",
  "function claimAndStakeFor(address recipient,uint256 amount,bytes32[] proof)",
  "function claimAll()",
  "function claimAllTo(address to)",
  "function claimAllAndStake(uint8 vaultId)",
  "function batchClaim(address[] beneficiaries,uint256[] amounts,bytes32[][] proofs)",
  "function multiClaim(uint256[] amounts,bytes32[][] proofs)",
  "function depositToVault(uint8 vaultId,uint256 amount)",
  "function preDeposit(uint256 amount)",
  "function preDepositAmount(address who) view returns (uint256)",
  "function preDepositAndStake(uint256 amount,uint8 vaultId)",
  "function stake(uint256 amount)",
  "function stakeFor(address beneficiary,uint256 amount)",
  "function approveAndCall(address spender,uint256 amount,bytes data)",
  "function emergencyWithdraw(address to)",
  "function release(address to,uint256 amount)",
  "function unlock(uint256 id)",
  "function lock(uint256 id,uint256 duration)"
];
// ERC-20 (optional, untuk cek balance/symbol/decimals)
const ABI_ERC20 = [
  "function balanceOf(address) view returns (uint256)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)"
];

/* ============ Utilities ============ */
function loadCustomAbi(p) {
  if (!p) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { console.error('Failed to load --abi:', e.message); return null; }
}
function C(addr, abi) {
  try { return new ethers.Contract(addr, abi, provider); }
  catch { return null; }
}
async function tryCall(c, fn, args = []) {
  try {
    if (!c || typeof c[fn] !== 'function') return { ok: false, err: 'fn-missing' };
    const res = await c[fn](...args);
    return { ok: true, res };
  } catch (e) {
    return { ok: false, err: e?.shortMessage || e?.message || String(e) };
  }
}
async function probeBundle(name, addr, abi, plan = []) {
  console.log(`\n• Probing: ${name} @ ${addr}`);
  const c = C(addr, abi);
  if (!c) { console.log('  - Cannot instantiate contract with provided ABI.'); return []; }

  const results = [];
  const tasks = plan.length ? plan : [];
  for (const [fn, args] of tasks) {
    const r = await tryCall(c, fn, args);
    if (r.ok) {
      const val = r.res?.toString?.() ?? r.res;
      console.log(`  - ${fn}(${(args||[]).map(String).join(',')}) ->`, val);
      results.push({ fn, val, args });
    }
  }

  // BONUS: coba introspeksi signature fungsi klaim untuk deteksi beneficiary param
  const claimNames = ['claim','claimTo','claimFor','claimAndStake','claimAndDeposit','claimAllTo'];
  for (const nm of claimNames) {
    try {
      const frag = c.interface.getFunction(nm);
      const sig = frag.format('minimal'); // e.g. "function claim(address,uint256,bytes32[])"
      results.push({ fn: `__sig:${nm}`, val: sig, args: [] });
      console.log(`  - [sig] ${sig}`);
    } catch {/* ignore */}
  }
  return results;
}

/* ============ MAIN ============ */
(async ()=>{
  const target = ethers.getAddress(AIRDROP);
  console.log('🔎 Target          :', target);
  console.log('👤 Account         :', ACCOUNT);
  console.log('RPC               :', RPC, '\n');

  const code = await provider.getCode(target);
  if (code === '0x') { console.error('❌ getCode: NOT a contract (EOA).'); process.exit(1); }
  console.log('✅ getCode: bytecode length =', code.length);

  // EIP-1967 proxy check
  const implAddr  = slotToAddress(await getStorage(target, EIP1967_IMPL_SLOT));
  const beaconAddr= slotToAddress(await getStorage(target, EIP1967_BEACON_SLOT));
  console.log('🧭 EIP-1967 implementation:', implAddr || '(none)');
  console.log('🛟 EIP-1967 beacon        :', beaconAddr || '(none)');

  const probeAddr = implAddr ?? target;

  // optional custom ABI
  const customAbi = loadCustomAbi(ABI_PATH);
  const findings = {
    roots: new Set(),
    fnNames: new Set(),
    hasBeneficiaryParam: false,
    canClaimToOther: false,
    typeHints: new Set()
  };
  function absorb(resArr) {
    for (const r of resArr) {
      findings.fnNames.add(r.fn.replace(/^__sig:/,''));
      if (r.fn.toLowerCase().includes('root') || r.fn === 'ROOT' || r.fn === 'merkleRoot') {
        findings.roots.add(r.val);
      }
      // detect beneficiary-like patterns from signature
      if (r.fn.startsWith('__sig:')) {
        const sig = String(r.val);
        const looksBeneficiary =
          /claim\((address|address beneficiary)/.test(sig) ||
          /claim(To|For)\(address/.test(sig) ||
          /claimAndStake\(.+address.+/.test(sig) ||
          /claimAllTo\(address\)/.test(sig);
        if (looksBeneficiary) {
          findings.hasBeneficiaryParam = true;
          findings.canClaimToOther = true;
        }
      }
    }
  }

  // probe order
  if (customAbi) {
    console.log('📥 Using custom ABI first:', ABI_PATH);
    absorb(await probeBundle('custom_abi', probeAddr, customAbi, []));
  }
  absorb(await probeBundle('merkle_index',      probeAddr, ABI_MERKLE_INDEX, [['merkleRoot',[]], ['isClaimed',[INDEX ?? 0]]]));
  absorb(await probeBundle('merkle_beneficiary',probeAddr, ABI_MERKLE_BENEF, [['ROOT',[]], ['TOKEN',[]], ['claimed',[ACCOUNT]], ['active',[]]]));
  absorb(await probeBundle('round_merkle',      probeAddr, ABI_ROUND,         [['merkleRoot',[ROUND ?? 0]]]));
  absorb(await probeBundle('signature',         probeAddr, ABI_SIGNATURE,     [['signer',[]]]));
  absorb(await probeBundle('mapping',           probeAddr, ABI_MAPPING,       [['claimable',[ACCOUNT]], ['allocations',[ACCOUNT]], ['amounts',[ACCOUNT]], ['getClaimable',[ACCOUNT]]]));
  absorb(await probeBundle('nft',               probeAddr, ABI_NFT,           [['nftContract',[]], ['ownerOf',[TOKENID!=null?TOKENID.toString():'0']], ['claimed',[TOKENID!=null?TOKENID.toString():'0']]]));
  absorb(await probeBundle('variants_extra',    probeAddr, ABI_VARIANTS,      [['airdropRoot',[]], ['root',[]], ['userClaimed',[ACCOUNT]], ['hasClaimed',[ACCOUNT]], ['claimedAmount',[ACCOUNT]], ['rewardsOf',[ACCOUNT]], ['getAmount',[ACCOUNT]]]));
  // NEW: claim + stake + preDeposit bundle
  absorb(await probeBundle('claim_and_stake',   probeAddr, ABI_CLAIM_AND_STAKE, [
    ['preDepositAmount',[ACCOUNT]]
  ]));

  // Optional: ERC20 snapshot
  if (TOKEN && ethers.isAddress(TOKEN)) {
    const t = C(TOKEN, ABI_ERC20);
    if (t) {
      const [b,s,d] = await Promise.all([
        tryCall(t,'balanceOf',[ACCOUNT]),
        tryCall(t,'symbol',[]),
        tryCall(t,'decimals',[])
      ]);
      if (b.ok) {
        const dec = d.ok ? Number(d.res) : 18;
        const sym = s.ok ? String(s.res) : 'TOKEN';
        const human = Number(b.res) / 10**dec;
        console.log(`\n🪙 ${sym} balanceOf(${ACCOUNT}) = ${b.res.toString()} (~ ${human} ${sym} @ ${dec} decimals)`);
      }
    }
  }

  // classify
  const names = [...findings.fnNames];
  if (findings.roots.size) findings.typeHints.add('merkle');
  if (['claimable','allocations','amounts','getClaimable','getAmount','getAmounts','claimableOf'].some(n => names.includes(n))) findings.typeHints.add('mapping');
  if (names.includes('signer')) findings.typeHints.add('signature');
  if (names.includes('ownerOf') || names.includes('nftContract')) findings.typeHints.add('nft-gated');
  if (names.some(n => ['claimAndStake','claimAndDeposit','preDeposit','preDepositAmount','depositToVault','stake','stakeFor','claimAll','claimAllTo','claimAllAndStake'].includes(n))) {
    findings.typeHints.add('claim+stake');
  }

  console.log('\n====================================================');
  console.log('📌 TYPE CANDIDATES:', [...findings.typeHints].join(', ') || '(unknown)');
  if (findings.roots.size) console.log('🔑 Merkle root(s)  :', [...findings.roots].join(', '));
  console.log('👥 claim has beneficiary param? ', findings.hasBeneficiaryParam ? 'YES (bisa langsung ke SAFE)' : 'No/Unknown');
  console.log('➡️  can claim to other wallet?  ', findings.canClaimToOther ? 'YES' : 'Depends');
  if (implAddr) console.log('Note: Proxy implementation at', implAddr, '– you can pass verified ABI with --abi for deeper probing.');
  console.log('====================================================\n');
})().catch(e => {
  console.error('Fatal:', e?.message || e);
  process.exit(2);
});
