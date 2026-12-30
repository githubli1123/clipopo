package com.clipopo.share

import org.junit.Assert.assertEquals
import org.junit.Test

class ShareLinksTest {
  @Test fun shareText() {
    val a = "http://xhslink.com/o/12345"
    val b = "https://example.org/post?a=1&b=2"
    assertEquals(listOf(a, b), shareLinks("第一篇 " + a + "，快来看！\n第二篇 " + b + "）重复 " + a))
    assertEquals(emptyList<String>(), shareLinks("file:///local javascript:alert(1) https://"))
    assertEquals(50, shareLinks((1..65).joinToString(" ") { "https://example.org/" + it }).size)
  }
}
