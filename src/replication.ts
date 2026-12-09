export class BoundedWorkerPool {
  private active=0;
  private readonly pending:Array<()=>Promise<void>>=[];
  constructor(private readonly limit=3){if(!Number.isInteger(limit)||limit<1)throw new Error('Worker limit must be positive')}
  run<T>(items:T[],worker:(item:T)=>Promise<void>):Promise<void>{return Promise.all(items.map(item=>new Promise<void>((resolve,reject)=>{this.pending.push(async()=>{try{await worker(item);resolve()}catch(error){reject(error)}});this.pump()}))).then(()=>undefined)}
  private pump(){while(this.active<this.limit&&this.pending.length){const job=this.pending.shift()!;this.active++;void job().finally(()=>{this.active--;this.pump()})}}
}
import { digest } from './crypto';
export async function reconcileManifests<T extends {id:string;chunks:Array<{cid:string}>}>(manifests:T[],has:(cid:string)=>boolean,fetch:(cid:string)=>Promise<Buffer>,store:(cid:string,data:Buffer)=>void,register:(manifest:T)=>void):Promise<{filesAdded:number;chunksFetched:number}>{
  let filesAdded=0,chunksFetched=0;
  for(const manifest of manifests){let complete=true;for(const chunk of manifest.chunks){if(has(chunk.cid))continue;const data=await fetch(chunk.cid);if(data.length<28||digest(data.subarray(12))!==chunk.cid){complete=false;continue}store(chunk.cid,data);chunksFetched++}if(complete){register(manifest);filesAdded++}}
  return {filesAdded,chunksFetched};
}
