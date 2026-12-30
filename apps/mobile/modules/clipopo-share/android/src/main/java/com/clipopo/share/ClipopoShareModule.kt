package com.clipopo.share

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ClipopoShareModule : Module() {
  private val store by lazy { ShareStore(requireNotNull(appContext.reactContext)) }

  override fun definition() = ModuleDefinition {
    Name("ClipopoShare")
    AsyncFunction("getSession") { store.session() }
    AsyncFunction("saveSession") { raw: String? -> store.save(raw) }
    AsyncFunction("list") { store.list() }
    AsyncFunction("resolve") { id: String, docId: String? -> store.resolve(id, docId) }
  }
}
