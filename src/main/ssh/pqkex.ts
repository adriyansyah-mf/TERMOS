import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { x25519 } from '@noble/curves/ed25519'
import { ml_kem768 } from '@noble/post-quantum/ml-kem'

/**
 * Hybrid post-quantum key exchange "mlkem768x25519-sha256" (OpenSSH 9.9+ default),
 * per draft-ietf-sshm-mlkem-hybrid-kex:
 *
 *   C_INIT  = ML-KEM-768 public key (1184) || X25519 public key (32)
 *   S_REPLY = ML-KEM-768 ciphertext (1088) || X25519 public key (32)
 *   K       = SHA-256(K_PQ || K_CL), encoded as an SSH string (not an mpint)
 *
 * ssh2 has no hook for new methods, so patches/ssh2+1.16.0.patch adds a small
 * KEX_EXTENSIONS registry; the method is offered only when that patch is present.
 */
export const PQ_KEX = 'mlkem768x25519-sha256'

const CT_LEN = 1088

interface KexBase {
  type: string
  hashName: string
  _protocol: { _server: boolean }
}
type KexCtor = new (...args: unknown[]) => KexBase

let available: boolean | null = null

/** Register the method with ssh2. Returns false when ssh2 is unpatched. */
export function registerPqKex(): boolean {
  if (available !== null) return available
  try {
    const req = createRequire(__filename)
    const kex = req('ssh2/lib/protocol/kex.js') as {
      KEX_EXTENSIONS?: { factories: Record<string, (base: KexCtor, args: unknown[]) => unknown> }
    }
    const constants = req('ssh2/lib/protocol/constants.js') as { SUPPORTED_KEX: string[] }
    if (!kex.KEX_EXTENSIONS) return (available = false)
    if (!constants.SUPPORTED_KEX.includes(PQ_KEX)) constants.SUPPORTED_KEX.push(PQ_KEX)
    let Impl: KexCtor | null = null
    kex.KEX_EXTENSIONS.factories[PQ_KEX] = (Base, args) => {
      Impl ??= makeExchange(Base)
      return new Impl(...args)
    }
    return (available = true)
  } catch {
    return (available = false)
  }
}

function makeExchange(Base: KexCtor): KexCtor {
  return class MlKemX25519Exchange extends Base {
    private kem?: { publicKey: Uint8Array; secretKey: Uint8Array }
    private ecPriv?: Uint8Array

    constructor(...args: unknown[]) {
      super(...args)
      this.type = 'mlkem768x25519'
      this.hashName = 'sha256'
      // Only the client side is implemented; Termos never runs an SSH server.
      if (this._protocol._server) throw new Error(`${PQ_KEX} is client-only`)
    }

    private keys(): void {
      if (this.kem) return
      this.kem = ml_kem768.keygen()
      this.ecPriv = x25519.utils.randomPrivateKey()
    }

    getPublicKey(): Buffer {
      this.keys()
      return Buffer.concat([this.kem!.publicKey, x25519.getPublicKey(this.ecPriv!)])
    }

    convertPublicKey(key: Buffer): Buffer {
      return key
    }

    computeSecret(reply: Buffer): Buffer | Error {
      this.keys()
      try {
        if (reply.length !== CT_LEN + 32) throw new Error(`bad S_REPLY length ${reply.length}`)
        const kPq = ml_kem768.decapsulate(reply.subarray(0, CT_LEN), this.kem!.secretKey)
        const kCl = x25519.getSharedSecret(this.ecPriv!, reply.subarray(CT_LEN))
        if (kCl.every((b) => b === 0)) throw new Error('X25519 shared secret is zero')
        // Raw 32-byte digest: ssh2 hashes and derives keys with it as an SSH string.
        return createHash('sha256').update(kPq).update(kCl).digest()
      } catch (err) {
        return err instanceof Error ? err : new Error(String(err))
      }
    }
  } as unknown as KexCtor
}
