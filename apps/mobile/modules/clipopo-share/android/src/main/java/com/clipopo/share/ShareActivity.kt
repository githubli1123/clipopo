package com.clipopo.share

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Toast
import androidx.work.Constraints
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import kotlin.concurrent.thread
import org.json.JSONObject

class ShareActivity : Activity() {
  private val store by lazy { ShareStore(applicationContext) }
  private var sending = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (intent.action != Intent.ACTION_SEND || intent.type != "text/plain") {
      finish()
      return
    }
    try {
      val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
      val urls = shareLinks(text)
      if (urls.isEmpty()) return message("未找到可剪藏的网页链接")
      val account = store.account()
      if (urls.size == 1) {
        submit(account, urls)
        return
      }
      choose(account, urls, savedInstanceState?.getBooleanArray("checked"))
    } catch (e: Exception) {
      message(e.message ?: "无法打开分享")
    }
  }

  private var choices = emptyList<CheckBox>()

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putBooleanArray("checked", BooleanArray(choices.size) { choices[it].isChecked })
  }

  private fun choose(account: JSONObject, urls: List<String>, checked: BooleanArray?) {
    val mode = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    val theme = if (mode == Configuration.UI_MODE_NIGHT_YES) {
      android.R.style.Theme_Material_Dialog_Alert
    } else android.R.style.Theme_Material_Light_Dialog_Alert
    val builder = AlertDialog.Builder(this, theme)
    val pad = (16 * resources.displayMetrics.density).toInt()
    val list = LinearLayout(builder.context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(pad, 0, pad, 0)
    }
    choices = urls.mapIndexed { index, url ->
      CheckBox(builder.context).apply {
        text = url
        isChecked = checked?.getOrNull(index) ?: true
        minHeight = pad * 3
        list.addView(this)
      }
    }
    val dialog = builder.setTitle("选择要剪藏的链接")
      .setView(ScrollView(builder.context).apply { addView(list) })
      .setNegativeButton("取消") { _, _ -> finish() }
      .setPositiveButton("剪藏所选链接") { _, _ ->
        submit(account, urls.filterIndexed { index, _ -> choices[index].isChecked })
      }
      .setOnCancelListener { finish() }
      .show()
    val save = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
    save.isEnabled = choices.any { it.isChecked }
    choices.forEach { box ->
      box.setOnCheckedChangeListener { _, _ -> save.isEnabled = choices.any { it.isChecked } }
    }
  }

  private fun submit(account: JSONObject, urls: List<String>) {
    if (sending) return
    sending = true
    thread(name = "clipopo-record-share") {
      val saved = mutableListOf<String>()
      try {
        check(store.account().getString("accessToken") == account.getString("accessToken")) {
          "账号已切换，请重新分享"
        }
        val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val work = urls.map { url ->
          val id = store.add(account, url)
          saved.add(id)
          OneTimeWorkRequestBuilder<ShareWorker>()
            .setInputData(workDataOf("id" to id))
            .setConstraints(network)
            .build()
        }
        WorkManager.getInstance(applicationContext).enqueue(work).result.get()
        runOnUiThread { message("已将 ${urls.size} 条链接加入本机队列，可在「任务」查看进度") }
      } catch (e: Exception) {
        val detail = e.message ?: "分享入队失败"
        try {
          for (id in saved) {
            store.put(store.read(id).put("state", "failed").put("detail", detail))
          }
        } finally {
          runOnUiThread { message(detail) }
        }
      }
    }
  }

  private fun message(text: String) {
    Toast.makeText(applicationContext, text, Toast.LENGTH_LONG).show()
    finish()
  }
}
