package com.clipopo.share

import java.net.URI

private val candidate = Regex("""https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+""", RegexOption.IGNORE_CASE)

internal fun shareLinks(text: String): List<String> =
  candidate.findAll(text).map { it.value }.filter { value ->
    try {
      !URI(value).host.isNullOrEmpty()
    } catch (_: java.net.URISyntaxException) {
      false
    }
  }.distinct().take(50).toList()
