// Only the encrypted mirror enters storage:own. Keychain material stays in the native process.
import { execFile } from 'node:child_process'

const program = `
import Foundation
import Security
import CryptoKit

func stop() -> Never { exit(1) }

let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
  kSecAttrService as String: "Orca.maxichao.feature-hub.windowsMirror.v1",
  kSecAttrAccount as String: "mirror-encryption"]
var lookup = query
lookup[kSecReturnData as String] = true
lookup[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
var item: CFTypeRef?
let status = SecItemCopyMatching(lookup as CFDictionary, &item)
let key: SymmetricKey
if status == errSecSuccess, let data = item as? Data, data.count == 32 {
  key = SymmetricKey(data: data)
} else if status == errSecItemNotFound && seal {
  key = SymmetricKey(size: .bits256)
  var entry = query
  entry[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
  entry[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
  guard SecItemAdd(entry as CFDictionary,nil) == errSecSuccess else { stop() }
} else { stop() }
let input = FileHandle.standardInput.readDataToEndOfFile()
do {
  let output: Data
  if seal {
    guard let data = try AES.GCM.seal(input, using: key).combined else { stop() }
    output = data.base64EncodedData()
  } else {
    guard let data = Data(base64Encoded: input) else { stop() }
    output = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: key)
  }
  FileHandle.standardOutput.write(output)
} catch { stop() }
`

export function mirrorCipher(mode: 'seal' | 'open', input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/swift', ['-e', 'let seal = ' + (mode === 'seal') + '\n' + program], {
      timeout: 30000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'
    }, (error, output) => error ? reject(Error('同步缓存钥匙串不可用')) : resolve(output))
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}
