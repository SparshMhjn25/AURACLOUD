import { test } from 'node:test'; import assert from 'node:assert/strict'; import { randomBytes } from 'node:crypto';
import { CHUNK_SIZE, decrypt, deriveKey, digest, encrypt } from './crypto';

test('2 MiB chunk size and SHA-256 addressing are fixed',()=>{assert.equal(CHUNK_SIZE,2*1024*1024);assert.equal(digest(Buffer.from('abc')),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')});
test('Argon2id derived key and AES-GCM round trip; tampering fails closed',async()=>{const salt=randomBytes(16).toString('hex'),key=await deriveKey('correct horse battery staple',salt),plain=randomBytes(4096),aad=Buffer.from('file:0'),encrypted=encrypt(plain,key,aad);assert.deepEqual(decrypt(encrypted.ciphertext,encrypted.nonce,key,aad),plain);const broken=Buffer.from(encrypted.ciphertext);broken[0]=broken[0]!^1;assert.throws(()=>decrypt(broken,encrypted.nonce,key,aad));await assert.rejects(()=>deriveKey('x',randomBytes(15).toString('hex')))});
