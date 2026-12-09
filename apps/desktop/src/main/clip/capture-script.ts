/**
 * Executed in the isolated clip BrowserWindow page context to capture a denoised DOM snapshot.
 * Preserves application/ld+json metadata scripts while stripping executable scripts, styles,
 * embeds, forms, and HTML comments.
 */
export const CAPTURE_PAGE_SCRIPT = `(function () {
  var clone = document.documentElement.cloneNode(true);
  var noise = clone.querySelectorAll(
    'script:not([type="application/ld+json"]), style, link, noscript, template, iframe, frame, ' +
      'svg, video, audio, canvas, object, embed, form, input, button, select, textarea, [hidden]'
  );
  Array.prototype.forEach.call(noise, function (el) { el.remove(); });

  var walker = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT);
  var comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach(function (c) {
    if (c.parentNode) c.parentNode.removeChild(c);
  });

  return {
    html: '<!doctype html>' + clone.outerHTML,
    pageTitle: document.title || ''
  };
})();`;
