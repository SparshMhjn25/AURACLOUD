import Database from 'better-sqlite3';
import fs from 'node:fs'; import path from 'node:path';

export type FileRow = { id:string; file_name:string; file_size:number; mime_type:string; total_chunks:number; created_at:string; origin_node:string; origin_peer_id:string };
export class Manifest {
  readonly db: Database.Database;
  constructor(readonly root:string) {
    fs.mkdirSync(root,{recursive:true}); this.db=new Database(path.join(root,'manifest.db'));
    this.db.pragma('journal_mode = WAL'); this.db.pragma('busy_timeout = 5000'); this.db.pragma('foreign_keys = ON'); this.db.pragma('synchronous = NORMAL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,file_name TEXT NOT NULL,file_size INTEGER NOT NULL,mime_type TEXT NOT NULL,total_chunks INTEGER NOT NULL,created_at TEXT NOT NULL,origin_node TEXT NOT NULL,origin_peer_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY,file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,chunk_index INTEGER NOT NULL,cid TEXT NOT NULL,nonce_hex TEXT NOT NULL,chunk_size INTEGER NOT NULL,UNIQUE(file_id,chunk_index));
      CREATE INDEX IF NOT EXISTS chunks_cid ON chunks(cid);
      CREATE TABLE IF NOT EXISTS devices(peer_id TEXT PRIMARY KEY,hostname TEXT NOT NULL,last_seen TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_queue(id INTEGER PRIMARY KEY,chunk_cid TEXT NOT NULL,file_id TEXT NOT NULL,peer_ip TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'PENDING',retry_count INTEGER NOT NULL DEFAULT 0,last_attempt TEXT,UNIQUE(chunk_cid,peer_ip));`);
    this.db.prepare("UPDATE sync_queue SET status='PENDING' WHERE status='IN_PROGRESS'").run();
  }
  list():FileRow[]{return this.db.prepare('SELECT * FROM files ORDER BY created_at DESC').all() as FileRow[]}
  manifest(id:string){const file=this.db.prepare('SELECT * FROM files WHERE id=?').get(id) as FileRow|undefined; return file?{...file,chunks:this.db.prepare('SELECT * FROM chunks WHERE file_id=? ORDER BY chunk_index').all(id)}:null}
  register(file:FileRow,chunks:Array<{cid:string;nonce_hex:string;chunk_size:number;chunk_index:number}>){const tx=this.db.transaction(()=>{this.db.prepare('INSERT OR IGNORE INTO files VALUES (@id,@file_name,@file_size,@mime_type,@total_chunks,@created_at,@origin_node,@origin_peer_id)').run(file);this.db.prepare('INSERT INTO devices(peer_id,hostname,last_seen) VALUES(?,?,?) ON CONFLICT(peer_id) DO UPDATE SET hostname=excluded.hostname,last_seen=excluded.last_seen').run(file.origin_peer_id,file.origin_node,new Date().toISOString());const stmt=this.db.prepare('INSERT OR IGNORE INTO chunks(file_id,chunk_index,cid,nonce_hex,chunk_size) VALUES(?,?,?,?,?)');chunks.forEach(c=>stmt.run(file.id,c.chunk_index,c.cid,c.nonce_hex,c.chunk_size));});tx()}
  close(){this.db.close()}
}
