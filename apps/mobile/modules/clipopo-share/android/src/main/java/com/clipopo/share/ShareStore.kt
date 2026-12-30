package com.clipopo.share

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

internal class ShareStore(context: Context) {
  private val root = context.noBackupFilesDir
  private val credentials = AtomicFile(File(root, "clipopo.session"))
  private val dir = File(root, "shares")

  private fun key(create: Boolean): SecretKey {
    val alias = "ClipopoMobile"
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val saved = store.getKey(alias, null) as? SecretKey
    if (saved != null) return saved
    check(create) { "登录密钥不可用，请重新登录" }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(alias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256).build())
    return generator.generateKey()
  }

  fun session(): String? = synchronized(lock) {
    if (!credentials.baseFile.exists()) return null
    val data = credentials.readFully()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, data, 0, 12))
    String(cipher.doFinal(data, 12, data.size - 12), Charsets.UTF_8)
  }

  fun save(value: String?) = synchronized(lock) {
    if (value == null) {
      credentials.delete()
      check(!credentials.baseFile.exists()) { "清除登录信息失败" }
    } else {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key(true))
      write(credentials, cipher.iv + cipher.doFinal(value.toByteArray()))
    }
    Unit
  }

  fun account() = JSONObject(checkNotNull(session()) { "请先在 Clipopo 登录" })

  fun owns(item: JSONObject, account: JSONObject) =
    item.getString("userId") == account.getJSONObject("user").getString("id") &&
      item.getString("origin") == account.getString("origin")

  fun add(account: JSONObject, url: String): String {
    val id = UUID.randomUUID().toString()
    val row = JSONObject()
      .put("id", id).put("origin", account.getString("origin"))
      .put("userId", account.getJSONObject("user").getString("id"))
      .put("url", url).put("state", "queued").put("createdAt", System.currentTimeMillis())
    put(row)
    return id
  }

  fun list(): String = synchronized(lock) {
    val current = account()
    val rows = JSONArray()
    if (dir.exists()) {
      for (file in checkNotNull(dir.listFiles())) {
        if (file.extension != "json") continue
        val row = read(file.nameWithoutExtension)
        if (!owns(row, current)) continue
        if (row.getString("state") == "queued" &&
          System.currentTimeMillis() - row.getLong("createdAt") > 86400000L) {
          put(row.put("state", "failed").put("detail", "系统上传超时，请先核对云端任务再重试"))
        }
        rows.put(row)
      }
    }
    rows.toString()
  }

  fun read(id: String): JSONObject = synchronized(lock) {
    JSONObject(String(file(id).readFully(), Charsets.UTF_8))
  }

  fun put(item: JSONObject) = synchronized(lock) {
    write(file(item.getString("id")), item.toString().toByteArray())
  }

  fun resolve(id: String, docId: String?) = synchronized(lock) {
    val item = read(id)
    check(owns(item, account()) && item.getString("state") != "queued")
    if (docId == null) remove(id)
    else put(item.put("state", "duplicate").put("docId", docId))
  }

  fun remove(id: String) = synchronized(lock) {
    val target = file(id)
    target.delete()
    check(!target.baseFile.exists()) { "未能移除分享记录" }
    Unit
  }

  private fun file(id: String) = AtomicFile(File(dir, UUID.fromString(id).toString() + ".json"))

  private fun write(file: AtomicFile, data: ByteArray) {
    val output = file.startWrite()
    try {
      output.write(data)
      file.finishWrite(output)
    } catch (e: Exception) {
      file.failWrite(output)
      throw e
    }
  }

  private companion object { val lock = Any() }
}
