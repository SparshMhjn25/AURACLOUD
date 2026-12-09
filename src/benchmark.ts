import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { CHUNK_SIZE, decrypt, deriveKey, digest, encrypt } from './crypto';
import { FileRow, Manifest } from './manifest';

type ChunkMeta={cid:string;nonce_hex:string;chunk_size:number;chunk_index:number};
type Timings={sizeMiB:number;chunks:number;fixtureMs:number;kdfMs:number;readMs:number;cryptoMs:number;storeMs:number;manifestMs:number;localMs:number;localMiBs:number;verifyMs:number;peer:string;transferMs:number|null;transferMiBs:number|null;remoteVerifyMs:number|null;transferStatus:string};
const defaults=[10,50,100,250,500,1024];
const arg=(name:string)=>process.argv.find(x=>x.startsWith(`--${name}=`))?.slice(name.length+3);
const sizes=(arg('sizes')??defaults.join(',')).split(',').map(Number);
const peer=arg('peer-ip')??process.env.BENCH_PEER_IP??'';
const control=(process.env.TSNET_CONTROL_URL??'http://127.0.0.1:8765').replace(/\/$/,'');
if(!sizes.length||sizes.some(n=>!Number.isSafeInteger(n)||n<1||n>4096))throw new Error('--sizes must be comma-separated whole MiB values from 1 to 4096');
if(peer&&!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(peer))throw new Error('--peer-ip must be an IPv4 Tailscale address');
const mib=1024*1024, fmt=(n:number|null)=>n===null?'NA':n.toFixed(2), csv=(x:string)=>`"${x.replaceAll('"','""')}"`;
const report=(r:Timings)=>console.log([r.sizeMiB,r.chunks,fmt(r.fixtureMs),fmt(r.kdfMs),fmt(r.readMs),fmt(r.cryptoMs),fmt(r.storeMs),fmt(r.manifestMs),fmt(r.localMs),fmt(r.localMiBs),fmt(r.verifyMs),r.peer||'none',fmt(r.transferMs),fmt(r.transferMiBs),fmt(r.remoteVerifyMs),csv(r.transferStatus)].join(','));

async function sidecarSend(ip:string,method:string,route:string,body?:Buffer,headers:Record<string,string>={}):Promise<{status:number;body?:string}>{
  const response=await fetch(`${control}/send`,{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(120_000),body:JSON.stringify({peer:ip,method,path:route,headers,body:body?.toString('base64')??''})});
  if(!response.ok)throw new Error(`sidecar control returned HTTP ${response.status}`);
  return response.json() as Promise<{status:number;body?:string}>;
}
function createFixture(file:string,size:number){const fd=fs.openSync(file,'w');try{const block=Buffer.alloc(CHUNK_SIZE);let offset=0;while(offset<size){const length=Math.min(block.length,size-offset);randomBytes(length).copy(block,0,length);let written=0;while(written<length)written+=fs.writeSync(fd,block,written,length-written,offset+written);offset+=length}}finally{fs.closeSync(fd)}}
function verifyChunk(raw:Buffer,meta:ChunkMeta,key:Buffer,fileId:string){if(raw.length<28||digest(raw.subarray(12))!==meta.cid)throw new Error(`SHA-256 CID mismatch for chunk ${meta.chunk_index}`);const plain=decrypt(raw.subarray(12),raw.subarray(0,12),key,Buffer.from(`${fileId}:${meta.chunk_index}`));if(plain.length!==meta.chunk_size)throw new Error(`Plaintext size mismatch for chunk ${meta.chunk_index}`)}

async function runOne(sizeMiB:number,tempRoot:string){
  const root=path.join(tempRoot,`${sizeMiB}-${randomUUID()}`),chunksDir=path.join(root,'chunks');fs.mkdirSync(chunksDir,{recursive:true});
  const size=sizeMiB*mib,source=path.join(root,'fixture.bin'),fixtureStart=performance.now();createFixture(source,size);const fixtureMs=performance.now()-fixtureStart;
  const salt=randomBytes(16).toString('hex'),kdfStart=performance.now(),key=await deriveKey('AuraCloud benchmark passphrase',salt),kdfMs=performance.now()-kdfStart;
  const id=randomUUID(),fd=fs.openSync(source,'r'),records:ChunkMeta[]=[];let readMs=0,cryptoMs=0,storeMs=0;
  try{for(let index=0,offset=0;offset<size;index++,offset+=CHUNK_SIZE){const length=Math.min(CHUNK_SIZE,size-offset),plain=Buffer.allocUnsafe(length),tRead=performance.now();const count=fs.readSync(fd,plain,0,length,offset);readMs+=performance.now()-tRead;if(count!==length)throw new Error(`short source read at chunk ${index}`);const tCrypto=performance.now(),encrypted=encrypt(plain,key,Buffer.from(`${id}:${index}`)),cid=digest(encrypted.ciphertext);cryptoMs+=performance.now()-tCrypto;const meta={cid,nonce_hex:encrypted.nonce.toString('hex'),chunk_size:length,chunk_index:index};records.push(meta);const tStore=performance.now();fs.writeFileSync(path.join(chunksDir,cid+'.chunk'),Buffer.concat([encrypted.nonce,encrypted.ciphertext]));storeMs+=performance.now()-tStore}}
  finally{fs.closeSync(fd)}
  const manifest=new Manifest(root);
  try {
  const filename=`benchmark-${sizeMiB}MiB.bin`,origin=`benchmark-${os.hostname()}`,file:FileRow={id,file_name:filename,file_size:size,mime_type:'application/octet-stream',total_chunks:records.length,created_at:new Date().toISOString(),origin_node:origin,origin_peer_id:origin};
  const tManifest=performance.now();manifest.register(file,records);const manifestMs=performance.now()-tManifest,localMs=readMs+cryptoMs+storeMs+manifestMs,verifyStart=performance.now();
  for(const meta of records)verifyChunk(fs.readFileSync(path.join(chunksDir,meta.cid+'.chunk')),meta,key,id);
  const verifyMs=performance.now()-verifyStart;let transferMs:number|null=null,transferMiBs:number|null=null,remoteVerifyMs:number|null=null,transferStatus=peer?'pending':'not-configured';
  if(peer){const transferStart=performance.now();let registered=false,transferred=0;try{for(const meta of records){const raw=fs.readFileSync(path.join(chunksDir,meta.cid+'.chunk')),result=await sidecarSend(peer,'POST','/api/v1/chunks/receive',raw,{'X-AuraCloud-CID':meta.cid,'Content-Type':'application/octet-stream'});if(result.status!==200)throw new Error(`peer chunk endpoint returned HTTP ${result.status}`);transferred+=meta.chunk_size}const manifestResult=await sidecarSend(peer,'POST','/api/v1/manifest/sync',Buffer.from(JSON.stringify({file,chunks:records})),{'Content-Type':'application/json'});if(manifestResult.status!==200)throw new Error(`peer manifest endpoint returned HTTP ${manifestResult.status}`);registered=true;transferMs=performance.now()-transferStart;transferMiBs=transferred/(transferMs/1000)/mib;const remoteStart=performance.now();for(const meta of records){const result=await sidecarSend(peer,'GET',`/api/v1/mesh/chunks/${meta.cid}`);if(result.status!==200||!result.body)throw new Error(`peer chunk readback returned HTTP ${result.status}`);verifyChunk(Buffer.from(result.body,'base64'),meta,key,id)}remoteVerifyMs=performance.now()-remoteStart;transferStatus='verified'}catch(error){transferMs??=performance.now()-transferStart;transferMiBs=transferred/(transferMs/1000)/mib;transferStatus=`failed:${(error as Error).message.replaceAll(',',';')}`}finally{try{if(!registered){await sidecarSend(peer,'POST','/api/v1/manifest/sync',Buffer.from(JSON.stringify({file,chunks:records})),{'Content-Type':'application/json'})}const cleanup=await sidecarSend(peer,'DELETE',`/api/v1/files/delete/${id}`);if(cleanup.status!==200)throw new Error(`peer cleanup returned HTTP ${cleanup.status}`)}catch{if(transferStatus==='verified')transferStatus='verified;remote-cleanup-failed'}}}
  const result:Timings={sizeMiB,chunks:records.length,fixtureMs,kdfMs,readMs,cryptoMs,storeMs,manifestMs,localMs,localMiBs:size/(localMs/1000)/mib,verifyMs,peer,transferMs,transferMiBs,remoteVerifyMs,transferStatus};
  return result;
  } finally {manifest.close();key.fill(0);fs.rmSync(root,{recursive:true,force:true})}
}

async function main(){console.log('size_mib,chunks,fixture_ms_excluded,kdf_ms_once,read_chunking_ms,crypto_sha256_ms,encrypted_store_ms,sqlite_manifest_ms,local_total_ms,local_mib_s,local_integrity_verify_ms,peer_ip,transfer_ms,transfer_mib_s,remote_integrity_verify_ms,transfer_status');const temp=fs.mkdtempSync(path.join(os.tmpdir(),'auracloud-benchmark-'));try{for(const size of sizes)report(await runOne(size,temp))}finally{fs.rmSync(temp,{recursive:true,force:true})}}
main().catch(error=>{console.error(error);process.exitCode=1});
