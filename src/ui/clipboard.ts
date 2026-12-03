/* Copying text (#589: a MusicBrainz ID), wherever Legato runs.
 *
 * The Clipboard API is first: the desktop app's webview, a browser on
 * localhost or HTTPS (a tailnet's ts.net name, legato.fm's relay). It only
 * exists in a secure context, and a phone that opens the server at its LAN
 * address over plain HTTP (http://192.168.x.x:8899, the address Settings →
 * serving shows it) isn't one: there `navigator.clipboard` is undefined.
 * So the fallback is the one browsers kept for exactly this: select the
 * text in the page and run the copy command. It works in Safari on an
 * iPhone, Chrome on Android and every desktop browser, as long as it runs
 * inside the tap or click that asked for it, which is why the fallback
 * runs before anything is awaited when there's no Clipboard API. A
 * Clipboard API that refuses (a denied permission) falls back the same way.
 *
 * The text goes in a span, not a text field: focusing a field on an iPhone
 * would bring up the keyboard and could zoom the page. The span is
 * selectable whatever the app's own user-select says, out of sight and out
 * of the accessibility tree, and the selection the page had is put back. */

export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Refused: the copy command may still be allowed.
    }
  }
  return copyBySelection(text)
}

function copyBySelection(text: string): boolean {
  const span = document.createElement('span')
  span.textContent = text
  span.setAttribute('aria-hidden', 'true')
  span.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;white-space:pre;user-select:text;-webkit-user-select:text'
  document.body.appendChild(span)
  const selection = window.getSelection()
  const kept = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i)) : []
  let copied = false
  try {
    const range = document.createRange()
    range.selectNodeContents(span)
    selection?.removeAllRanges()
    selection?.addRange(range)
    copied = document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    selection?.removeAllRanges()
    for (const range of kept) selection?.addRange(range)
    span.remove()
  }
  return copied
}
