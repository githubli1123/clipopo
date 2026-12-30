package com.clipopo.share

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

class ShareWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val id = requireNotNull(inputData.getString("id"))
    val store = ShareStore(applicationContext)
    val row = try { store.read(id) } catch (_: java.io.FileNotFoundException) { return Result.success() }
    if (row.getString("state") != "queued") return Result.success()
    try {
      val account = store.account()
      check(store.owns(row, account)) { "账号已切换，请切回原账号后重试" }
      val response = submit(account, row.getString("url"))
      when (response.getString("code")) {
        "ACCEPTED" -> {
          val job = response.getJSONObject("job")
          check(job.getString("userId") == row.getString("userId") && job.getString("id").isNotBlank())
          store.remove(id)
        }
        "DUPLICATE_BOOKMARK" -> {
          val docId = response.getString("docId")
          check(docId.isNotBlank())
          store.put(row.put("state", "duplicate").put("docId", docId))
        }
        else -> error("未收到有效的任务确认")
      }
      return Result.success()
    } catch (e: Exception) {
      store.put(row.put("state","failed").put("detail",e.message ?: "提交失败"))
      return Result.failure()
    }
  }

  private fun submit(account: JSONObject, url: String): JSONObject {
    val endpoint = URL(account.getString("origin") + "/v1/clip-jobs")
    check(endpoint.protocol == "https" || (endpoint.protocol == "http" &&
      endpoint.host in setOf("localhost","10.0.2.2","127.0.0.1","[::1]")))
    val conn = endpoint.openConnection() as HttpURLConnection
    try {
      conn.instanceFollowRedirects = false
      conn.requestMethod = "POST"
      conn.connectTimeout = 15000
      conn.readTimeout = 30000
      conn.doOutput = true
      conn.setRequestProperty("Content-Type","application/json")
      conn.setRequestProperty("Authorization","Bearer " + account.getString("accessToken"))
      val body = JSONObject().put("url",url).put("targetRunner","auto")
      conn.outputStream.use { it.write(body.toString().toByteArray()) }
      val code = conn.responseCode
      val stream = if (code in 200..299) conn.inputStream else conn.errorStream
      val payload = stream?.bufferedReader()?.use { input ->
        val text = StringBuilder()
        val chunk = CharArray(4096)
        while (true) {
          val n = input.read(chunk)
          if (n < 0) break
          check(text.length + n <= 1048576) { "任务响应过大" }
          text.append(chunk, 0, n)
        }
        JSONObject(text.toString())
      }
      check(code in 200..299 && payload != null && payload.optBoolean("ok")) {
        payload?.optJSONObject("error")?.optString("message") ?: "提交失败（HTTP " + code + "）"
      }
      return payload.getJSONObject("value")
    } finally {
      conn.disconnect()
    }
  }
}
