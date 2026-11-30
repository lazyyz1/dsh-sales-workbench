/** Read and write the HRCRYPT1 Fernet values used by SQLite v36. */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

const prefix = Buffer.from('HRCRYPT1:')
const encode = bytes => bytes.toString('base64').replaceAll('+', '-').replaceAll('/', '_')
const text = new TextDecoder('utf-8', { fatal: true })

export function installCipher(db, keyFile) {
  if (typeof keyFile !== 'string' || !isAbsolute(keyFile)) throw new Error('请提供现有人事数据库加密密钥的绝对路径')
  const raw = readFileSync(keyFile, 'utf8').trim()
  if (!/^[A-Za-z0-9_-]{43}=$/.test(raw)) throw new Error('人事数据库加密密钥格式无效')
  const key = Buffer.from(raw, 'base64url')
  if (key.length !== 32 || encode(key) !== raw) throw new Error('人事数据库加密密钥格式无效')
  const mac = data => createHmac('sha256', key.subarray(0, 16)).update(data).digest()
  const cipherKey = key.subarray(16)

  db.function('hr_encrypt', value => {
    const header = Buffer.alloc(25)
    header[0] = 0x80
    header.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 1)
    randomBytes(16).copy(header, 9)
    const cipher = createCipheriv('aes-128-cbc', cipherKey, header.subarray(9, 25))
    const isText = typeof value === 'string'
    const data = Buffer.concat([header, cipher.update(Buffer.concat([Buffer.from(isText ? 'T' : 'B'), Buffer.from(value)])), cipher.final()])
    return Buffer.concat([prefix, Buffer.from(encode(Buffer.concat([data, mac(data)])))])
  })
  db.function('hr_decrypt', value => {
    const bytes = Buffer.from(value)
    if (!bytes.subarray(0, prefix.length).equals(prefix)) throw new Error('人事数据库含无效加密字段')
    const rawToken = bytes.subarray(prefix.length).toString('ascii')
    const token = Buffer.from(rawToken, 'base64url')
    if (rawToken !== encode(token) || token.length < 73 || token[0] !== 0x80 || (token.length - 57) % 16 !== 0) {
      throw new Error('人事数据库含无效加密字段')
    }
    const data = token.subarray(0, -32)
    if (!timingSafeEqual(token.subarray(-32), mac(data))) throw new Error('人事数据库解密失败，请核对原密钥')
    const decipher = createDecipheriv('aes-128-cbc', cipherKey, data.subarray(9, 25))
    const result = Buffer.concat([decipher.update(data.subarray(25)), decipher.final()])
    if (result[0] === 0x54) return text.decode(result.subarray(1))
    if (result[0] === 0x42) return result.subarray(1)
    throw new Error('人事数据库含无效字段类型')
  })
  const sample = db.prepare('SELECT details FROM employees LIMIT 1').get()
  if (sample) db.prepare('SELECT hr_decrypt(?)').get(sample.details)
}
