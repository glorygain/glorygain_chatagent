/*
 * Closer voice agent widget (port of the "Closer Prototype v2.6" reference widget)
 *
 * GloryGain build: identical behaviour and layout. Only additions (all optional config keys, defaults = original look):
 *   headingFont / subFont / titleCase  -> fonts of the title, "Hello!" and subtitle (were fixed to Bebas Neue / DM Sans)
 *   poweredByName / poweredByUrl       -> the "Powered by" line on the Start, Chat and Voice screens ("" hides it)
 *   serverVoice / serverStt (false)    -> free setup: the browser's own voice speaks at once and the browser listens;
 *                                         audio is never sent to a server that cannot transcribe it
 *   + a 2.5 s watchdog: server audio that has not started playing is replaced by the browser voice
 *
 *   <script src="https://YOUR-APP/voice-widget.js" data-key="pk_xxxxxxxx" async></script>
 *
 * Two discrete modes, chosen on a start screen:
 *   CHAT  - typed conversation; a dictation mic sits inside the input field; silent.
 *   VOICE - hands-free spoken conversation on an animated visualizer; the visitor can talk over the agent.
 *
 * Everything visible (colours, fonts, sizes, title, greeting, start-screen text, logo, icons, position) comes from the
 * dashboard through GET /api/widget/:key/config. Provider credentials, the prompt, transcription, replies, voice
 * synthesis, lead storage and CRM sync stay server-side.
 *
 * Optional script attributes (tuning, same knobs as the reference build's URL parameters):
 *   data-debug="1"  live levels + per-turn timing in Voice mode
 *   data-gain, data-target, data-float, data-silence, data-barge ("off" or a number), data-merge
 *
 * The dashboard's live preview mounts the same code inline:  CloserWidget.mount({ key, container, config, preview: true })
 */
(function () {
  "use strict";

  var BUILD = "2.6";
  var FONT_HREF = "https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Barlow+Condensed:wght@600;700&family=Barlow:wght@400;500;600&family=DM+Sans:wght@200&display=swap";
  var LOCAL_FONTS = /^(barlow|arial|helvetica|verdana|tahoma|georgia|times new roman|trebuchet ms|system-ui|sans-serif|serif|inherit)$/i;
  var DEFAULTS = {
    title: "TRUSTEE",
    agentName: "Trustee",
    subtitle: "",
    greeting: "Hi! How can I help you today?",
    guideText: "Would you like to converse in<br>Chat or Voice mode?",
    accent: "#8A5A00",
    topbarColor: "#DBB063",
    titleColor: "#1A1A1A",
    userBubbleColor: "#DBB063",
    assistantBubbleColor: "#FAF3E4",
    textColor: "#1A1A18",
    font: "Barlow",
    logoUrl: "",
    iconUrls: {},
    messageFontSize: 17,
    topbarFontSize: 32,
    iconSize: 34,
    position: "right",
    language: "",
    phrases: {
      confirmation: "Thank you! Your request has been sent. Our team will be in touch soon.",
      declined: "No problem. Feel free to keep talking.",
    },
  };

  /* ================================================================== small helpers */
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  // #RRGGBB or #RRGGBBAA. Returns the colour composited over white (the widget's own background), so contrast and
  // tint calculations see what is actually on screen; the CSS itself always gets the exact value, transparency included.
  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex || "").trim());
    if (!m) return null;
    var n = parseInt(m[1], 16), a = m[2] ? parseInt(m[2], 16) / 255 : 1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) { return v * a + 255 * (1 - a); });
  }
  function rgbToHex(c) { return "#" + c.map(function (v) { return ("0" + Math.round(Math.max(0, Math.min(255, v))).toString(16)).slice(-2); }).join(""); }
  function mix(a, b, t) { var x = hexToRgb(a) || [0, 0, 0], y = hexToRgb(b) || [0, 0, 0]; return rgbToHex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; })); }
  function luminance(hex) {
    var c = hexToRgb(hex) || [0, 0, 0];
    var l = c.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
  }
  function onColor(bg) { return luminance(bg) > 0.36 ? "#1A1A1A" : "#FFFFFF"; }
  function colorOr(v, d) { return hexToRgb(v) ? v : d; }
  function num(v, d, lo, hi) { var n = Number(v); return isFinite(n) && n >= lo && n <= hi ? n : d; }
  function safeUrl(u) { return typeof u === "string" && /^(https?:\/\/|\/|data:image\/|blob:)/i.test(u) ? u : ""; }
  // Light formatting from the dashboard's rich-text fields: b/strong/i/em/br/p/div only; everything else becomes text.
  function sanitizeInto(html, target) {
    var tpl = document.createElement("template");
    tpl.innerHTML = String(html).replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>").replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
    var allowed = { B: 1, STRONG: 1, I: 1, EM: 1, BR: 1, P: 1, DIV: 1, SPAN: 1 };
    (function walk(nodes, into) {
      Array.prototype.forEach.call(nodes, function (node) {
        if (node.nodeType === 3) { into.appendChild(document.createTextNode(node.nodeValue || "")); return; }
        if (node.nodeType !== 1) return;
        if (!allowed[node.tagName]) { walk(node.childNodes, into); return; }
        var copy = document.createElement(node.tagName === "SPAN" ? "span" : node.tagName.toLowerCase());
        walk(node.childNodes, copy);
        into.appendChild(copy);
      });
    })(tpl.content.childNodes, target);
    return target;
  }
  function htmlToText(html) {
    var d = document.createElement("div");
    sanitizeInto(String(html).replace(/<br\s*\/?>/gi, " ").replace(/<\/(p|div)>/gi, " "), d);
    return (d.textContent || "").replace(/\s+/g, " ").trim();
  }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); });
  }
  function loadFonts(family) {
    if (!document.head) return;
    if (!document.querySelector("link[data-closer-fonts]")) {
      var l = document.createElement("link");
      l.rel = "stylesheet"; l.href = FONT_HREF; l.setAttribute("data-closer-fonts", "");
      document.head.appendChild(l);
    }
    if (family && !LOCAL_FONTS.test(family) && /^[A-Za-z0-9 ]{2,60}$/.test(family) && !document.querySelector('link[data-closer-font="' + family + '"]')) {
      var f = document.createElement("link");
      f.rel = "stylesheet";
      f.href = "https://fonts.googleapis.com/css2?family=" + encodeURIComponent(family).replace(/%20/g, "+") + ":wght@400;500;600;700&display=swap";
      f.setAttribute("data-closer-font", family);
      document.head.appendChild(f);
    }
  }

  /* ================================================================== icons (SVG so they take the dashboard colours) */
  var CHAT_PATH = "M18 10H46A10 10 0 0 1 56 20V32A10 10 0 0 1 46 42H31L17 55V42H18A10 10 0 0 1 8 32V20A10 10 0 0 1 18 10Z";
  function svgChat(dotsAnimated, maskId) {
    if (!dotsAnimated) {
      return '<svg viewBox="4 3 60 56" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="' + CHAT_PATH +
        'M18.4 26a3.6 3.6 0 1 0 7.2 0a3.6 3.6 0 1 0-7.2 0zM28.4 26a3.6 3.6 0 1 0 7.2 0a3.6 3.6 0 1 0-7.2 0zM38.4 26a3.6 3.6 0 1 0 7.2 0a3.6 3.6 0 1 0-7.2 0z"/></svg>';
    }
    // the dots are true cut-outs through a mask, so they can hop on rollover
    return '<svg viewBox="4 3 60 56" aria-hidden="true" focusable="false"><defs><mask id="' + maskId + '" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect x="0" y="0" width="64" height="64" fill="#fff"/>' +
      '<circle class="cdot cdot1" cx="22" cy="26" r="3.6" fill="#000"/><circle class="cdot cdot2" cx="32" cy="26" r="3.6" fill="#000"/><circle class="cdot cdot3" cx="42" cy="26" r="3.6" fill="#000"/></mask></defs>' +
      '<path fill="currentColor" mask="url(#' + maskId + ')" d="' + CHAT_PATH + '"/></svg>';
  }
  function svgVoice(withSlash, animatedArcs) {
    return '<svg viewBox="4 3 60 56" aria-hidden="true" focusable="false"><circle cx="25" cy="23" r="9" fill="currentColor"/><path d="M9 51c0-10 7-16 16-16s16 6 16 16z" fill="currentColor"/>' +
      '<g fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"><path' + (animatedArcs ? ' class="sarc sarc1"' : "") + ' d="M45 17a9 9 0 0 1 0 14"/><path' + (animatedArcs ? ' class="sarc sarc2"' : "") + ' d="M51 11a17 17 0 0 1 0 26"/></g>' +
      (withSlash ? svgSlashLines() : "") + "</svg>";
  }
  function svgSlashLines() {
    return '<line class="mute-slash-halo" x1="9" y1="9" x2="59" y2="53" pathLength="1"/><line class="mute-slash" x1="9" y1="9" x2="59" y2="53" pathLength="1"/>';
  }
  // The reference build's own icon images. Mic and send are single-colour (#8A5A00), so they are used as masks: identical
  // to the reference by default, and they still take the dashboard's icon colour.
  var PNG_MIC = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAADEklEQVR42u2az2sTQRTHP7ObIlYvKv6goCjaP6AIUoSqERTEnwdb0qUWi6WnXvy1Te1VS5PWHkQvXvxVN6HxoAWxeCuKB8Gb2pZe4kWqrZ6sosnuePMgiZtudreJmXedt2+/7zNvZ3aGB8qU1bSJIIMnO2gRoJcTQ4JtjvEiKI2RQPE6TEqoLzPKErA2KIlarX8CCoACoAAoAAqAAqAAKAAKgAKgACgACoACoAAoADVnnq/EkgaLwIYCQwOmxWAQYofbGZCCqwWGFk2LjaoCFIBKA5BjJ5AtI8IMOXZVLQAzw7ztEPUIYYYcUTPDfFV/Av1psh4gZMNIPrQ1YJkQsrYTTvKhLoIlQsjaDtH+dFnrRuXuAi4QQk9+RbbBIhBWJPmgABxPxGhYBoSSkr8eY6sUHCsy7FQSgGahMT1scK4UCKUkn2yn29Z4CzT7nYfn/oCkwQdgm4vbc+nQ1Zfmo5d3JGI0CI27wCG3ncO02BFqBQidAwimXdwOC413SYNOD4DPCo33rskLpoXOwdArAGC0ldV2hPtScNrNV8KzvKRrIMWnf/lda2dzRHBHwBFX8ZJHep7OCxl+rAiAP6Vq0CtgFKhzcf2KpNdMkSpy3O2QghvAOtdThuC8+ZBb5Wr3rUcoYbBHCJ4g2YJ7OUzk83RfybAAMNjKRr2Oe6XMOoJ5KTnZZ/HaD92+NkkNn2GTtBkH9pfg/kVCj5CsQnATWF/CM1NCp+3yAz77pdn3LrHxVvRshASCiz6HHtmeI96WwfYzaGBtcokOTggHC1hTZqglqWH0jTERhM5g+wQNGoGnQKPHEHPAUdNirjovRCzmhE4T0sPsSSaETlOQyQdeAX9VwyVgCPfOURuImxYjYegKDQDAUIy9msZjKHqFveA4nIqneRWWplABAIwY7HNgquCRTtIST/Hyv74PsB2+FxuLCO+/tFUDoNJMAVAAFAAFQAGoZYuE/sZ6ZsUvooWGvv1kNmw5vv4JJg16whBtWtyuyAoQ0CNhd8Az9gb8A6AWQQVA7QL+mRQsAJNBCpYo89V+A0Xg+MDi8Q0gAAAAAElFTkSuQmCC";
  var PNG_SEND = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAEFElEQVR42u2bXWhbdRjGf+/JSTe7UsG7gSBDtEM62GCwC8ULZS1MmBWctkkVQbEX4s2gtNIJwW62OdmqDvyoE+mcaQMdWAeCTAU/djGL6KhCHaPMMQfKmDBwtjbLeb1YimXN10mTnI/kuQtJTs7znOf9v+///76BBhpoYDViz7GxnviGVr9QkNkHmO1sZ9ODO/np63PcDLoAxuoXAirCrApHmtNcTPSwP/EMm+rGAQC727mJ0Au0IHSi9O3ehtmxnR+/mCMdNAFkzRqwj6bmMFeB1tveugaM2WneHpzmemAFALAipICn83znusLRcJo390/zV6DWgFWqzBT4zp0Cr6bDXEpEscb2cVfgHHA0SuuSchVoKnYBhb8N4d1lmyNDU/wZCAEAEhE+V+h0cK0lhGMK1kCS330dAgC2FAyDXNiI8rIoC1aE8XiUu33tgDd62Zy2uVLoM0WwDExIiNH+E1z0nQAAVpSzKLvW+RsZICkhYl4UwiiiTqpCxdazmuGCFeF4vJc23zigAmGQc3lR4aTCwcEkP3tagAqGQb4ceso2OOCmEEbx5+U4GziRf6+hzFk9fBrvZqcnHXC4h622MF+j+zltK8ODU5zxjADZvcGvULvFS+BMRnmlFkIYJd7QTC1tqfCQIXwXj/BNPMqjrgtQRlVYKSc8LMqXVpSziW4ecy0EFMSKcEVgs8s563vJMNyf4rOaCpBNh++h9HmkfjmHcvCfNj6JxbCrHgJVT4fOsR3hZPMFfolHiMZiDniU64ACR2VeqGfnVTm0JU3qqWkyVREgmw4LHZV5AQsCI/ekmShVCMOhWjN4G/cqfPBbmPOJCM+Pv0i4og7IHpVd9mQY5MZlVUYXN/BhbIKldQvgkzDIxfIPsUnc2MA7twsRcnqtjm2YwJP4Cy0InWGbFzra0Y4dzK00eQzqHGYZdXqX71iuhEDT2hBwtAZ4uhYocxF05IA7TPb4hPyCwEhrCx/1vV+4oetIABG6/UDcSSFU96VwyQ5oNnnEc+SzxBfvY6rcXWHpIWDQhXqG+q3t8P3r3w6XJICCWMpecf+JV/xApCQBrCi7RF08DaoCcUcCGEqXG+5X+BbhtYEkX7laCbpQ/dWsP1BUgMM9bLVr1xM4rTZDAyl+8MxewK7F01dOqTJcS+Klh0A1099Kc3TSveZowcwW76VNbOYJcHu8oAMkwxNIxchngKQavD7wMef9cR5QGft7ekSmqkNSqhw3TEa8PCRl5r97HpfyyP8/Lzjp/XlBs4LV3xLCsbTNoaFJ/0yM1v2obE4H/KvsKUZ+hbi5zKifp8bNMmr/QI3L1/0fJtY4IMfR1zVgTEK81X+CGwQMZt7iJ9tMwGQ8iMRzCqAgCWWHKi8tNuVvJjTQQAMNBAX/Ac47n1o7aPbMAAAAAElFTkSuQmCC";
  var PNG_BADGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAE7ElEQVR42u2bTWwUZRjHf887+1m6pUAhiAjFsIJJi61RE22lJcWgGDAqGCpwAORioge9ezF4McTEK0ETihKMnlTC90cA9cDJECiFfkVADAiy27JsMzOvh3bLLtvWVjsfO/W5zc7kfd//f/7/533m2RmY4iHjvbDvxLS5VthoEXQNMBuoAqYj4x/DkdBo4C5wC7ipkfPKtg8nlvfd/M8EpE4kqgixDWETUFNiN/c8QhsDfFGxIn1rQgSkziaeR/MusB6IlrjKswjf2Fp9Xtl499w/EnD79IwFIWXuQdMUMLOfUgP2hvIV/Tfyf1YFdjpHOCRmW+DAD+aKJjus9mldiLngoC9b/imwPMBJvzn9U+KTES3Qf6ZsnoXRC4QCvvOZIWVWl72QuVagAEuM96cAeICQqUPvFVtAs2HKVD95WBXAnZ8rq4GFflvn7Tu2U0MvHMI8SIBhW81+A3/89ACxqHNFZg5zzgJL/QS+96rFxQ6LsjJHq+ylDwjQVPoFfCaj2bUnQ11tyOk8UDlMgEZ8Q8CX++6TSmvqa0IO45cHBIjouX4Af+TkABcumSxZHHJa/iht5xFg6/teg+/qsfj+UBaA+lrnyxEtootKYa+i/55mV1sG2waloK7GvXrMcwK0ht17M6T7NIAr8vcVAUdODtDRaQ0fP73M3Wpc+cX3MCj/+qlCQM73WudVJsmQo9Wfbwh42Pdeyd8zAg4dL/R9Tv51tVOAgK4eix+PZIt+f/IJ9+XvOgEj+T4X9bXe9GKU174HMAxv5O8qAQePFft+WP5Jb+TvGgFdPRYHjmZHPV//lHetSMdnTveN7vtctO2/T9v+8T2PrV4ZYfVL0dJQgNawq21k3/+bqF5g8MrKaOlY4MDRLF091qSMFYsK2zbGESmRHNDRaXHw2MCkjbdpfYwZlZOfKJVTvt+9d2zfTyQangs7tk0qp3zff29y0M+pUqx7LVY6u0A2q1mzanyJ6ofDWTq7x84R2zbFCTu4V0360LGYkHzcGNe112+M/c/PurVRHn3E2VLFs37A1es2mczoNlmSNGhuiAS3IdJ+2Rz1XEVC2NIaD24/AOBix8gEiMDWjXHKp0lwCTBN6BylQGpZHmHxIsO1tXhCwOUuE3MEAcyfp1j7srsvpSlv5F989yMRYfvmOMrlFXlCwEgJsPWNKLNmur8c12dM9+mi/f+ZujDP1oeD2xDJjwsPZf9ZMxVvv+ndy6iuE9Ce53+lYPvmGJGITCEC8vy/ZlWU+fMMvAxXCbj2uz3cHVq8yGBlUwSvQwHYov5y8+6XTxO2OtDdmdBjO3J3mABBu0JAbv/f0hqnIuHtdxY5zGroyHECTBOudJs0N0RYkjQ8l34Ocy4HtDs935VukzlVitdf9c33F+35CvjF+frf4p3NcQzDJ/CHMAuA1qj02cQfDH4I5Uj0/max8DG/oOfPREN6jgj20HuC2MB3Ts7oI/AA3w5hLqgDPgNMgh+mtmRnUSFU0Zi+pLXsCDp6rWXH9KbU5QepoOAkKnWm4rCIbgko/pOJhnRLTv5FpbAIttJ2K8KpwEEXTomt38oHX6SA/EidTuxE+CAQskc+nt6Y+mhCD0MVL6Y/1EqSgv4KsEsQty3or7WS5Gjgx1RAftw8U5WI2tllonSNRqrx8cfTgu7RtpzPquivsxtvpfk/xo6/ASsBt28/9SOIAAAAAElFTkSuQmCC";
  var SVG_MIC = '<span class="glyph glyph-mic" aria-hidden="true"></span>';
  var SVG_SEND = '<span class="glyph glyph-send" aria-hidden="true"></span>';
  // The default badge is drawn in two masked layers (the rounded square, then the bolt) so the dashboard can recolour each.
  // With no colours chosen it looks exactly like the reference badge.
  var PNG_BOLT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAABtElEQVR42u2ZwSsEYRiHn92SOGwkm4v8CTa1JxIJd9wcVpKjA2lTErm5ObrzF0grbVvKwU3cXFwcREocJHYbl29qdpvZQTNrZt73qfew27R9z/u9v91vZkFRFKWelLZAURRFv/kjwUDYzmnzwoqg/CrwFuLnW1GeyDxwKjWOXcA9sCy1ASWgCnRLlC+abIoc/2Gz8xawJE2+B3g08iLHv2LkRY7/hkPeAhal5b7mkK8CGYm5t6skNfd2LUiR33SRFzP+jbm360Rq7kWNf8VD/lPC+G95yFvAsdTc21VIsny2Se7/Uttxa8BFgPKXcZPfCVD+FeiPk/y4T+5/W7Nxy/1zgPIHknN/C3SEtdAw/hDJAEM/vHYXGPG5JgdcJ/Un8sVn91eSfD7I+ciXk346XG8i/wD0Jr0BZQ/5GjCadPl24MOjAXsSbounPeSvWr2Q9D81YMrlvXdgBiHcuOz+vBT5rIv8EYIoNMjfAZ2SGnBI/aPwHMJwPh0qSpMfdMifI5A1I/8E9ElswJlpwIREefv4u49QJs0BqC1Ki2rlUXgMmAO+pE5AHkVRFEVR4khK15xQvgHQmRDl3DboNQAAAABJRU5ErkJggg==";
  var SVG_BADGE = '<span class="badge" aria-hidden="true"><span class="glyph badge-bg"></span><span class="glyph badge-bolt"></span></span>';
  var SVG_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

  /* ================================================================== the launcher: the client's brand badge, animated (launcher build 2.27)
   * The bolt badge in the corner of the website. A gentle pulse every few seconds, and every ~10 s the whole bolt drops through the
   * badge and throws sparks off its tip. A few seconds after the page loads a pop-up bubble invites the visitor to chat; its x
   * dismisses it for a day. Everything stops while the panel is open and for visitors who prefer reduced motion.
   * Colours come from the brand logo settings (badge = logo background, bolt = logo bolt colour); the glow and spark colours are
   * derived from those two, so every client gets a matching launcher automatically. With an uploaded logo image the badge shows
   * that image (pulse and bubble only: there is no bolt to animate).
   */
  var LauncherBadge = (function () {
    var BOLT = [[38.6, 11.6], [21.1, 34.6], [31.1, 35.6], [26.7, 53.3], [44.4, 29.4], [33.2, 28.5]];   // the Closer bolt, in a 64x64 box
    var TOP = [38.6, 11.6], TIP = [26.7, 53.3];
    var NS = "http://www.w3.org/2000/svg";
    var STYLES = ["flash", "rise", "launch", "drop", "hop"];
    var DEF = {
      size: 64, pulse: 1, pulseRing: 0.6, pulsePeriod: 5,
      anim: 3,            // 0 flash, 1 rise & flick, 2 charge & launch, 3 drop through (the chosen one), 4 hop & trail
      strikeEvery: 10, strikeJitter: 0.35, firstStrike: 3, rise: 1, spark: 1, sparkSize: 1, flash: 1, dim: 0.35, unmask: 1, windup: 2,
      bubble: 1, bubbleDelay: 3, bubbleDays: 1, speed: 1,
    };
    var CSS_TEXT = [
      ".lb-area{position:relative;width:var(--lb-size,64px);height:var(--lb-size,64px);flex-shrink:0;letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;text-shadow:none;font-style:normal}",
      ".lb-wrap{position:absolute;inset:0}",
      ".lb-shadow{position:absolute;inset:0;border-radius:19.5%;box-shadow:0 6px 18px rgba(0,0,0,.28)}",
      "@keyframes lbp{0%,100%{transform:scale(1)}50%{transform:scale(calc(1 + .04 * var(--lb-ps)))}}",
      "@keyframes lbpr{0%,100%{box-shadow:0 6px 18px rgba(0,0,0,.28),0 0 0 0 rgba(var(--lb-r1),var(--lb-a1)),0 0 0 0 rgba(var(--lb-r2),var(--lb-a2))}50%{box-shadow:0 6px 18px rgba(0,0,0,.28),0 0 0 calc(5px * var(--lb-ps)) rgba(var(--lb-r1),0),0 0 0 calc(8px * var(--lb-ps)) rgba(var(--lb-r2),0)}}",
      ".lb-wrap.pulsing{animation:lbp var(--lb-pp) ease-in-out infinite}.lb-wrap.pulsing .lb-shadow{animation:lbpr var(--lb-pp) ease-in-out infinite}",
      ".lb-btn{position:absolute;inset:0;width:100%;height:100%;padding:0;margin:0;border:0;background:transparent;cursor:pointer;overflow:visible;border-radius:19.5%;transition:transform .15s ease;-webkit-tap-highlight-color:transparent;touch-action:manipulation}",
      ".lb-btn:hover{transform:scale(1.06)}.lb-btn:active{transform:scale(.96)}",
      ".lb-btn:focus-visible{outline:3px solid var(--lb-bolt);outline-offset:4px}",
      ".lb-art{display:block;width:100%;height:100%;overflow:visible}.lb-area.plain .lb-shadow{display:none}.lb-area.plain .lb-plain{filter:drop-shadow(0 3px 5px rgba(0,0,0,.28))}",
      ".lb-bubble{position:absolute;bottom:calc(100% + 18px);right:20px;z-index:1;display:none;width:max-content;max-width:min(270px,calc(100vw - 54px));transform-origin:calc(100% - 28px) 100%}",
      // In the right corner the bubble sits 20px in from the launcher's edge, so its x (12px outside the card) stays clear of the page's scrollbar.
      ".lb-area.left .lb-bubble{right:auto;left:0;transform-origin:var(--lb-half) 100%}",
      ".lb-bubble.show{display:block;animation:lbin .26s cubic-bezier(.2,.9,.3,1.15)}.lb-bubble.leaving{display:block;animation:lbout .18s ease-in forwards}",
      "@keyframes lbin{from{opacity:0;transform:translateY(10px) scale(.9)}to{opacity:1;transform:none}}@keyframes lbout{to{opacity:0;transform:translateY(6px) scale(.94)}}",
      ".lb-card{position:relative;display:block;width:100%;margin:0;padding:15px 22px 15px 18px;border:0;border-radius:16px;background:#fff;color:var(--lb-ink);font:400 15px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;text-align:left;cursor:pointer}",
      ".lb-card b{display:block;font-weight:600}.lb-card .l2{display:block}",
      ".lb-card:focus-visible{outline:3px solid var(--lb-bolt);outline-offset:3px}",
      ".lb-tail{position:absolute;bottom:-10px;right:18px;width:20px;height:11px;background:#fff;clip-path:polygon(0 0,100% 0,50% 100%)}",
      ".lb-area.left .lb-tail{right:auto;left:calc(var(--lb-half) - 10px)}",
      ".lb-x{position:absolute;top:-12px;right:-12px;width:26px;height:26px;padding:0;margin:0;border:2px solid #fff;border-radius:50%;background:var(--lb-x);cursor:pointer;display:flex;align-items:center;justify-content:center;transition:transform .12s ease}",
      ".lb-x:hover{transform:scale(1.12)}.lb-x:focus-visible{outline:3px solid var(--lb-bolt);outline-offset:2px}.lb-x svg{display:block;width:10px;height:10px}",
      // Attention: the pop-up floats gently, and every few seconds swells a little toward the launcher. It holds still under the pointer.
      ".lb-float,.lb-nudge{position:relative;display:block}",
      // The shadow sits on the innermost animated box (card, tail and x together), not on .lb-bubble: Safari draws an animated
      // child on a layer of its own, so a filter on an ancestor never reaches it there and the pop-up showed no shadow.
      ".lb-nudge{filter:drop-shadow(0 8px 22px rgba(0,0,0,.20)) drop-shadow(0 1px 3px rgba(0,0,0,.14))}",
      ".lb-bubble.show .lb-float{animation:lbfloat 3.4s ease-in-out .4s infinite}",
      ".lb-bubble.show .lb-nudge{animation:lbnudge 6s ease-in-out 1.2s infinite;transform-origin:calc(100% - 28px) 100%}",
      ".lb-area.left .lb-bubble.show .lb-nudge{transform-origin:var(--lb-half) 100%}",
      ".lb-bubble:hover .lb-float,.lb-bubble:hover .lb-nudge,.lb-bubble:focus-within .lb-float,.lb-bubble:focus-within .lb-nudge{animation-play-state:paused}",
      "@keyframes lbfloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}",
      "@keyframes lbnudge{0%,70%,100%{transform:scale(1)}76%{transform:scale(1.06)}82%{transform:scale(.985)}88%{transform:scale(1.03)}94%{transform:scale(1)}}",
      "@media (prefers-reduced-motion:reduce){.lb-btn{transition:none}.lb-wrap.pulsing,.lb-wrap.pulsing .lb-shadow{animation:none}.lb-bubble.show,.lb-bubble.leaving,.lb-bubble.show .lb-float,.lb-bubble.show .lb-nudge{animation:none}.lb-x{transition:none}}",
    ].join("\n");

    function ease(x) { return 1 - Math.pow(1 - x, 3); }
    function easeIn(x) { return x * x * x; }
    function easeInOut(x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
    function easeOutBack(x) { var c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); }
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
    function lerp(a, b, k) { return a + (b - a) * k; }
    function bump(dt, c, w) { return Math.max(0, 1 - Math.abs(dt - c) / w); }
    function rng(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
    function hex(h) { h = String(h).replace("#", ""); if (h.length === 3) h = h.replace(/./g, "$&$&"); return [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16) || 0; }); }
    function mixc(a, b, t) { var p = hex(a), q = hex(b); return "#" + p.map(function (v, i) { return ("0" + Math.round(v + (q[i] - v) * t).toString(16)).slice(-2); }).join(""); }
    function toHsl(h) {
      var c = hex(h).map(function (v) { return v / 255; }), mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]), l = (mx + mn) / 2, d = mx - mn, s = 0, hu = 0;
      if (d > 0) {
        s = d / (1 - Math.abs(2 * l - 1));
        hu = mx === c[0] ? ((c[1] - c[2]) / d) % 6 : mx === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4;
        hu = (hu * 60 + 360) % 360;
      }
      return [hu, s, l];
    }
    function fromHsl(hu, s, l) {
      var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((hu / 60) % 2 - 1)), m = l - c / 2, r = [0, 0, 0], i = Math.floor(hu / 60) % 6;
      r = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][i];
      return "#" + r.map(function (v) { return ("0" + Math.round((v + m) * 255).toString(16)).slice(-2); }).join("");
    }
    function lum(h) { var c = hex(h).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }

    /** Every colour the launcher needs, from the two brand colours (6-digit hex). Warm bolts get fire-coloured sparks; any other bolt gets
     *  light tints of its own hue (it flashes pale and throws white and brand-coloured sparks), like the O'Keefe build. */
    function palette(badge, bolt) {
      var b = toHsl(badge), t = toHsl(bolt);
      var hb = b[1] < 0.08 && t[1] >= 0.08 ? t[0] : b[0];
      var ring = fromHsl(hb, clamp(b[1] * 1.2, 0.35, 0.75), 0.47), dim = fromHsl(hb, clamp(b[1] * 1.3, 0.45, 0.75), 0.2);
      var p = { badge: badge, bolt: bolt, ring: ring, dim: dim, hot: "#FFFFFF", bubbleX: bolt, bubbleXMark: lum(bolt) > 0.6 ? "#1A1A18" : "#FFFFFF" };
      var warm = t[1] >= 0.35 && (t[0] < 70 || t[0] >= 330);
      if (warm) {
        return Object.assign(p, { ink: "#1A1A18", heat: "#FFA31A", warm: "#FFE08A", core: "#FFF6B8", gold: "#FFD04D", heatCurve: 1, sparks: ["#FC4C02", "#FF8A2B", "#FFB020", "#FFD04D", "#FFFFFF"] });
      }
      var ht = t[1] >= 0.08 ? t[0] : hb, heat = fromHsl(ht, 1, 0.93);
      return Object.assign(p, { ink: fromHsl(ht, 0.38, 0.18), heat: heat, warm: fromHsl(ht, 1, 0.95), core: fromHsl(ht, 1, 0.97), gold: fromHsl(ht, 1, 0.97), heatCurve: 2.6, sparks: ["#FFFFFF", heat, bolt, ring, fromHsl(ht, 0.6, 0.83)] });
    }

    /**
     * o: { root (shadow root or element that receives the <style>), parent (element the launcher goes into), side, label, badge, bolt,
     *      logoUrl, greeting [lines], storageKey, params, onToggle(), onOpen() }
     */
    function create(o) {
      var lines = (o.greeting || []).filter(function (l) { return String(l).trim(); }).map(String);
      var C = palette(o.badge, o.bolt);
      if (o.bubbleX) { C.bubbleX = o.bubbleX; C.bubbleXMark = lum(o.bubbleX) > 0.6 ? "#1A1A18" : "#FFFFFF"; }
      var tint = /^#[0-9a-f]{6}$/i.test(o.tint || "") ? o.tint : "";                       // paint the logo in one flat colour
      var P = Object.assign({}, DEF, o.params || {});
      var side = o.side === "left" ? "left" : "right";
      var logo = o.logoUrl || "";
      var tile = logo && o.plain && /^#[0-9a-f]{6}$/i.test(o.tile || "") ? o.tile : "";   // a solid tile behind the transparent logo
      var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      var destroyed = false;

      var style = document.createElement("style"); style.textContent = CSS_TEXT; o.root.appendChild(style);
      var area = o.parent;
      area.classList.add("lb-area"); area.classList.toggle("left", side === "left"); area.classList.toggle("plain", !!(logo && o.plain && !tile));
      var r2 = mixc(C.ring, "#FFFFFF", 0.35);
      [["--lb-size", P.size + "px"], ["--lb-half", P.size / 2 + "px"], ["--lb-ps", String(P.pulse)], ["--lb-pp", P.pulsePeriod + "s"],
        ["--lb-r1", hex(C.ring).join(",")], ["--lb-r2", hex(r2).join(",")], ["--lb-a1", (0.7 * P.pulseRing).toFixed(3)], ["--lb-a2", (0.3 * P.pulseRing).toFixed(3)],
        ["--lb-bolt", C.bolt], ["--lb-ink", C.ink], ["--lb-x", C.bubbleX]].forEach(function (v) { area.style.setProperty(v[0], v[1]); });

      var wrap = document.createElement("div"); wrap.className = "lb-wrap";
      var shadowBox = document.createElement("div"); shadowBox.className = "lb-shadow";
      var btn = document.createElement("button"); btn.type = "button"; btn.className = "lb-btn"; btn.id = "launch";
      btn.setAttribute("aria-label", o.label); btn.setAttribute("aria-expanded", "false"); btn.title = o.label;
      var pts = BOLT.map(function (p) { return p[0] + "," + p[1]; }).join(" ");
      var art = logo && o.plain
        ? (tile ? '<rect width="64" height="64" rx="12.5" fill="' + tile + '"/>' : "") +
          '<g id="boltg"><image class="lb-plain" href="' + logo.replace(/&/g, "&amp;").replace(/"/g, "&quot;") + '"' + (tile ? ' x="11" y="11" width="42" height="42"' : ' x="2" y="2" width="60" height="60"') + ' preserveAspectRatio="xMidYMid meet"' + (tint ? ' filter="url(#lbt)"' : "") + '/></g><rect id="bgf" width="64" height="64" rx="12.5" fill="#fff" opacity="0"/>'
        : logo
        ? '<g clip-path="url(#bc)"><rect width="64" height="64" fill="#fff"/><image href="' + logo.replace(/&/g, "&amp;").replace(/"/g, "&quot;") + '" width="64" height="64" preserveAspectRatio="xMidYMid slice"/></g><g id="boltg"></g><rect id="bgf" width="64" height="64" rx="12.5" fill="#fff" opacity="0"/>'
        : '<rect id="bg" width="64" height="64" rx="12.5" fill="' + C.badge + '"/><rect id="bgf" width="64" height="64" rx="12.5" fill="#fff" opacity="0"/>' +
          '<g clip-path="url(#bc)"><g id="ghosts"><polygon mask="url(#um)" points="' + pts + '" fill="' + C.bolt + '" opacity="0"/><polygon mask="url(#um)" points="' + pts + '" fill="' + C.bolt + '" opacity="0"/><polygon mask="url(#um)" points="' + pts + '" fill="' + C.bolt + '" opacity="0"/></g>' +
          '<g id="boltg"><g id="glowg"><g clip-path="url(#rv)"><g mask="url(#um)"><polygon id="bolt" points="' + pts + '" fill="' + C.bolt + '" stroke="' + C.bolt + '" stroke-width="0.4" stroke-linejoin="round"/></g></g></g></g></g>';
      btn.innerHTML = '<svg class="lb-art" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
        '<defs><clipPath id="bc"><rect width="64" height="64" rx="12.5"/></clipPath><clipPath id="rv"><rect id="rvr" x="-10" y="-10" width="84" height="74"/></clipPath>' +
        '<linearGradient id="umg" gradientUnits="userSpaceOnUse" x1="0" y1="-305" x2="0" y2="-295"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient><mask id="um" maskUnits="userSpaceOnUse" x="-40" y="-40" width="144" height="144"><rect x="-40" y="-40" width="144" height="144" fill="url(#umg)"/></mask><filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur id="blur" in="SourceGraphic" stdDeviation="0" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
        (tint ? '<filter id="lbt" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feFlood flood-color="' + tint + '"/><feComposite in2="SourceAlpha" operator="in"/></filter>' : "") + '</defs>' +
        art +
        '<g id="xg" opacity="0">' + (logo || o.closeBg ? '<rect width="64" height="64" rx="12.5" fill="' + (o.closeBg || "#1A1A1A") + '"/>' : "") + '<path d="M21 21l22 22M43 21 21 43" stroke="' + (o.closeBg ? onColor(o.closeBg) : logo ? "#FFFFFF" : C.bolt) + '" stroke-width="5.2" stroke-linecap="round" fill="none"/></g>' +
        '<g id="sparks" clip-path="url(#bc)"></g></svg>';
      wrap.appendChild(shadowBox); wrap.appendChild(btn);
      var plainImg = btn.querySelector("image.lb-plain");
      if (plainImg && o.fallback) plainImg.addEventListener("error", function once() { plainImg.removeEventListener("error", once); plainImg.setAttribute("href", o.fallback); });
      var q = function (id) { return btn.querySelector("#" + id); };
      var el = { bg: q("bg"), bgf: q("bgf"), bolt: q("bolt"), rvr: q("rvr"), blur: q("blur"), umg: q("umg"), glowg: q("glowg"), boltg: q("boltg"), xg: q("xg"), sparks: q("sparks"), ghosts: q("ghosts") ? [].slice.call(q("ghosts").childNodes) : [] };
      var animated = !!el.bolt;
      var isOpen = false;
      function setOpen(open) {
        isOpen = !!open; wrap.classList.toggle("open", isOpen);
        btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
        el.boltg.setAttribute("opacity", isOpen ? "0" : "1"); el.xg.setAttribute("opacity", isOpen ? "1" : "0");
        if (isOpen) { hideBubble(false); endStrike(); } else scheduleBubble();
        syncPulse();
      }
      btn.addEventListener("click", function () { o.onToggle(); });
      // Rolling over the launcher plays the bolt animation straight away (mouse only, not on touch; not while one is playing).
      btn.addEventListener("pointerenter", function (e) {
        if (e.pointerType === "touch" || reduce || isOpen || strike || !animated) return;
        pendingPlay = false; clearTimeout(pendT); startStrike(); schedule(false);
      });

      // ---- the pop-up bubble
      var bubble = document.createElement("div"); bubble.className = "lb-bubble"; bubble.setAttribute("role", "group"); bubble.setAttribute("aria-label", "Chat invitation");
      var card = document.createElement("button"); card.type = "button"; card.className = "lb-card"; card.setAttribute("aria-label", o.label + ": " + lines.join(" "));
      lines.forEach(function (ln, i) { var e = document.createElement(i === 0 ? "b" : "span"); if (i > 0) e.className = "l2"; e.textContent = ln; card.appendChild(e); });
      var tail = document.createElement("span"); tail.className = "lb-tail"; tail.setAttribute("aria-hidden", "true");
      var bx = document.createElement("button"); bx.type = "button"; bx.className = "lb-x"; bx.setAttribute("aria-label", "Dismiss");
      bx.innerHTML = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="' + C.bubbleXMark + '" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>';
      var floatEl = document.createElement("div"); floatEl.className = "lb-float";
      var nudgeEl = document.createElement("div"); nudgeEl.className = "lb-nudge";
      nudgeEl.appendChild(card); nudgeEl.appendChild(tail); nudgeEl.appendChild(bx);
      floatEl.appendChild(nudgeEl); bubble.appendChild(floatEl);
      var BKEY = (o.storageKey || "closer_launcher_bubble") + "_x2",   // _x2: only the x counts (earlier versions also counted opening the chat)
      bubbleOn = false, bubbleT = 0, memDismissed = false;
      function dismissedNow() { if (memDismissed) return true; if (P.bubbleDays <= 0) return false; try { var t0 = +localStorage.getItem(BKEY); return !!t0 && (Date.now() - t0) < P.bubbleDays * 86400000; } catch (e) { return false; } }
      function remember() { memDismissed = true; if (P.bubbleDays > 0) { try { localStorage.setItem(BKEY, String(Date.now())); } catch (e) { /* blocked storage: lasts for this page view */ } } }
      function showBubble(force) { if (bubbleOn || isOpen || !lines.length) return; if (!force && (P.bubble < 0.5 || dismissedNow())) return; bubbleOn = true; bubble.classList.remove("leaving"); bubble.classList.add("show"); }
      function hideBubble(rem) { clearTimeout(bubbleT); if (rem) remember(); if (!bubbleOn) return; bubbleOn = false; bubble.classList.remove("show"); bubble.classList.add("leaving"); setTimeout(function () { if (!bubbleOn) bubble.classList.remove("leaving"); }, 200); }
      function scheduleBubble() { clearTimeout(bubbleT); if (P.bubble >= 0.5 && lines.length && !isOpen && !dismissedNow() && !bubbleOn) bubbleT = setTimeout(function () { showBubble(false); }, P.bubbleDelay * 1000); }
      bx.addEventListener("click", function (e) { e.stopPropagation(); hideBubble(true); btn.focus(); });
      card.addEventListener("click", function () { hideBubble(false); o.onOpen(); });
      area.appendChild(bubble); area.appendChild(wrap);

      // ---- the poses: each style is a function of time (ms since it began) that says where the whole bolt is (dy in badge units)
      function hm(h) { return Math.pow(h, C.heatCurve || 1); }
      function base() { return { dy: 0, sx: 1, sy: 1, rot: 0, color: C.bolt, glow: 0, op: 1, dim: 0, bgf: 0, h: 64, ghosts: [] }; }
      var DUR = { flash: 1350, rise: 1100, launch: 1300, drop: 1000, hop: 950 };
      function UM() { return P.unmask > 0.5; }
      function windMs() { return P.windup > 0 ? 150 : 0; }
      function durOf(id) { return id === "rise" && UM() ? 1250 : (id === "drop" ? DUR[id] + windMs() : DUR[id]); }
      function clampTip(p) { var tipY = 32 + (TOP[1] - 32) * p.sy, lo = 3.5 - tipY; if (p.dy < lo) p.dy = lo; return p; }
      function poseRiseUm(dt) {
        var A = 6 * P.rise, p = base(), k;
        if (dt < 170) { k = dt / 170; p.dy = 1.5 * easeInOut(k); p.sy = 1 - 0.03 * k; p.um = lerp(-25, 60, easeIn(k)); }
        else if (dt < 205) { p.dy = 1.5; p.um = 60; }
        else if (dt < 560) { k = (dt - 205) / 355; p.dy = lerp(6, -A, ease(k)); p.sy = lerp(0.97, 1.04, k); p.sx = lerp(1.015, 0.985, k); p.um = lerp(60, -25, easeInOut(clamp(k / 0.8, 0, 1))); }
        else { k = clamp((dt - 560) / 560, 0, 1); var e = Math.exp(-5.2 * k); p.dy = -A * e * Math.cos(8.5 * k); p.sy = 1 + 0.04 * Math.exp(-6 * k); p.sx = 1 - 0.015 * Math.exp(-6 * k); }
        var heat = bump(dt, 560, 300); p.color = mixc(C.bolt, C.heat, hm(heat)); p.glow = 1.6 * heat;
        return clampTip(p);
      }
      function poseRise(dt) {
        if (UM()) return poseRiseUm(dt);
        var A = 6 * P.rise, p = base(), k;
        if (dt < 150) { k = dt / 150; p.dy = 1.5 * easeInOut(k); p.sy = 1 - 0.03 * k; p.sx = 1 + 0.015 * k; }
        else if (dt < 430) { k = (dt - 150) / 280; p.dy = lerp(1.5, -A, ease(k)); p.sy = lerp(0.97, 1.04, k); p.sx = lerp(1.015, 0.985, k); }
        else { k = clamp((dt - 430) / 570, 0, 1); var e = Math.exp(-5.2 * k); p.dy = -A * e * Math.cos(8.5 * k); p.sy = 1 + 0.04 * Math.exp(-6 * k); p.sx = 1 - 0.015 * Math.exp(-6 * k); }
        var heat = bump(dt, 430, 320); p.color = mixc(C.bolt, C.heat, hm(heat)); p.glow = 1.6 * heat;
        return clampTip(p);
      }
      function launchDy(dt) { return dt < 320 ? 2 * dt / 320 : lerp(2, -56, easeIn(clamp((dt - 320) / 180, 0, 1))); }
      function poseLaunch(dt) {
        var p = base(), k;
        if (dt < 320) { k = dt / 320; p.dy = 2 * k; p.sx = p.sy = 1 + 0.1 * ease(k); p.rot = 1.3 * k * Math.sin(k * 70); p.color = mixc(C.bolt, C.heat, k); p.glow = 1.8 * k; }
        else if (dt < 500) { k = (dt - 320) / 180; p.dy = launchDy(dt); p.sy = 1.1 + 0.3 * k; p.sx = 1.1 - 0.25 * k; p.color = mixc(C.heat, C.gold, k); p.glow = 2.2;
          [35, 70, 105].forEach(function (lag, j) { var d = launchDy(dt - lag); p.ghosts.push({ dy: d, sx: p.sx, sy: p.sy, op: [0.35, 0.22, 0.12][j] }); }); }
        else if (dt < 720) { p.op = 0; p.dy = -60; }
        else { k = clamp((dt - 720) / 530, 0, 1); p.dy = (UM() ? 22 : 40) * (1 - easeOutBack(k)); if (UM()) p.um = lerp(60, -25, easeInOut(clamp(k / 0.75, 0, 1))); p.color = mixc(C.heat, C.bolt, k); p.glow = 1.2 * (1 - k); p.sy = 1 + 0.1 * (1 - k); p.sx = 1 - 0.06 * (1 - k); }
        return p;
      }
      function dropIn() { return UM() ? -20 : -42; }
      function dropDy(dt) { if (dt < 140) return 42 * easeIn(dt / 140); if (dt < 190) return dropIn(); return dropIn() * (1 - easeOutBack(clamp((dt - 190) / 530, 0, 1))); }
      function poseDrop(dt) {
        var W = P.windup, WM = windMs();
        if (WM && dt < WM) { var qq = base(), e = easeInOut(clamp(dt / 110, 0, 1)); qq.sy = 1 - 0.09 * W * e; qq.sx = 1 + 0.05 * W * e; qq.dy = -1.6 * W * e; return qq; }
        return poseDropCore(dt - WM, W);
      }
      function poseDropCore(dt, W) {
        var p = base(), k;
        if (dt < 140) { k = dt / 140; var r = W > 0 ? 1 - clamp(dt / 60, 0, 1) : 0;
          p.dy = 42 * easeIn(k) - 1.6 * W * r; p.sy = 1 + 0.12 * k - 0.09 * W * r; p.sx = 1 - 0.08 * k + 0.05 * W * r; }
        else if (dt < 190) { p.op = 0; p.dy = dropIn(); }
        else { k = clamp((dt - 190) / 530, 0, 1); p.dy = dropDy(dt);
          if (UM()) { p.um = lerp(2, 75, ease(clamp(k / 0.7, 0, 1))); p.umTop = true; }
          p.sy = 1 + 0.1 * (1 - k); p.sx = 1 - 0.06 * (1 - k);
          if (k < 1) [45, 90].forEach(function (lag, j) { if (dt - lag > 190) p.ghosts.push({ dy: dropDy(dt - lag), sx: p.sx, sy: p.sy, op: [0.3, 0.16][j] }); });
          var heat = bump(dt, 420, 260); p.color = mixc(C.bolt, C.heat, hm(heat)); p.glow = 0.9 * Math.sin(Math.PI * clamp(k * 1.15, 0, 1)) + 1.4 * heat; }
        return p;
      }
      function hopDy(dt) { var A = 11 * P.rise; if (dt < 110) return 1.6 * dt / 110; if (dt < 340) return lerp(1.6, -A, ease((dt - 110) / 230)); if (dt < 560) return lerp(-A, 0, easeIn((dt - 340) / 220)); var k = (dt - 560) / 390; return -2.2 * Math.exp(-5 * k) * Math.abs(Math.sin(9 * k)); }
      function poseHop(dt) {
        var p = base(), k;
        p.dy = hopDy(dt);
        if (dt < 110) { k = dt / 110; p.sy = 1 - 0.12 * k; p.sx = 1 + 0.1 * k; }
        else if (dt < 340) { k = (dt - 110) / 230; p.sy = lerp(0.88, 1.1, k); p.sx = lerp(1.1, 0.95, k); p.glow = 0.5 * k; [30, 60, 90].forEach(function (lag, j) { p.ghosts.push({ dy: hopDy(dt - lag), sx: p.sx, sy: p.sy, op: [0.3, 0.2, 0.1][j] }); }); }
        else if (dt < 560) { k = (dt - 340) / 220; p.sy = lerp(1.1, 1, k); p.sx = lerp(0.95, 1, k); p.glow = 0.5 * (1 - k); [30, 60].forEach(function (lag, j) { p.ghosts.push({ dy: hopDy(dt - lag), sx: p.sx, sy: p.sy, op: [0.22, 0.12][j] }); }); }
        else { k = (dt - 560) / 390; p.sy = 1 - 0.14 * Math.exp(-6 * k) * Math.cos(9 * k); p.sx = 1 + 0.1 * Math.exp(-6 * k) * Math.cos(9 * k); }
        var heat = bump(dt, 580, 260); p.color = mixc(C.bolt, C.heat, hm(heat)); p.glow += 1.5 * heat;
        return p;
      }
      function poseFlash(dt) {
        var p = base(), k;
        if (dt < 60) { p.h = -10; p.dim = dt / 60; }
        else if (dt < 170) { k = (dt - 60) / 110; p.h = -10 + 74 * ease(k); p.color = C.hot; p.glow = 2.4; p.bgf = 0.1; p.dim = 1; }
        else if (dt < 250) { p.color = C.hot; p.glow = 2.4 - 1.4 * (dt - 170) / 80; p.bgf = 0.05; p.dim = 1; }
        else if (dt < 300) { p.op = 0.12; p.glow = 0.4; p.dim = 0.5; }
        else if (dt < 380) { p.color = C.warm; p.glow = 1.8; p.bgf = 0.08; p.dim = 0.85; }
        else { k = clamp((dt - 380) / 520, 0, 1); p.color = mixc(C.warm, C.bolt, k); p.glow = 1.8 * (1 - k); p.bgf = 0.08 * (1 - k); p.dim = 0.85 * (1 - k); }
        return p;
      }
      var POSES = { flash: poseFlash, rise: poseRise, launch: poseLaunch, drop: poseDrop, hop: poseHop };
      function xf(p, pt) { var x = (pt[0] - 32) * p.sx, y = (pt[1] - 32) * p.sy, a = p.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [32 + x * c - y * s, 32 + p.dy + x * s + y * c]; }

      // ---- the sparks: a plan per style, built once when the animation starts; they always stay inside the badge
      function sdf(x, y) { var qx = Math.abs(x - 32) - 19.5, qy = Math.abs(y - 32) - 19.5, ox = Math.max(qx, 0), oy = Math.max(qy, 0); return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - 12.5; }
      function clampIn(pt, pad) { var x = pt[0], y = pt[1], i = 0; while (sdf(x, y) > -pad && i++ < 60) { x += (32 - x) * 0.06; y += (32 - y) * 0.06; } return [x, y]; }
      function cometPos(c, qv) { var d = c.dist * ease(qv), bow = c.curve * c.dist * Math.sin(Math.PI * qv), ca = Math.cos(c.ang), sa = Math.sin(c.ang); return [c.ox + ca * d - sa * bow, c.oy + sa * d + ca * bow + 6 * qv * qv]; }
      function cometOk(c) { for (var qv = 0.1; qv <= 1.0001; qv += 0.02) { var h = cometPos(c, qv), r = Math.max(2.6 * c.size * (1 - qv * 0.5), qv < 0.6 ? 3.2 * c.size * Math.sqrt(1 - qv) : 0); if (sdf(h[0], h[1]) + r > -(0.25 + 0.4 * Math.max(0, c.size - 1))) return false; } return true; }
      function fitComet(c) { var d0 = c.dist, s0 = c.size; for (var sf = 1; sf >= 0.3; sf -= 0.1) { c.size = s0 * sf; for (var f = 1; f >= 0.2; f -= 0.05) { c.dist = d0 * f; if (cometOk(c)) return; } } c.size = s0 * 0.3; c.dist = d0 * 0.2; }
      function fitLineAt(l, sp0) { for (var f = 1; f >= 0.2; f -= 0.05) { l.sp = sp0 * f; var ok = true; for (var qv = 0.05; qv <= 1.0001 && ok; qv += 0.04) { var d = l.sp * ease(qv), x = l.ox + Math.cos(l.ang) * d, y = l.oy + Math.sin(l.ang) * d + (l.g == null ? 7 : l.g) * qv * qv; var m = 0.3 + 0.35 * P.sparkSize; if (sdf(x, y) + Math.max(l.w * 0.5, (l.halo || 0) * (1 - 0.5 * qv)) + m > 0 || sdf(x - Math.cos(l.ang) * l.len, y - Math.sin(l.ang) * l.len) + l.w * 0.5 + m > 0) ok = false; } if (ok) return true; } return false; }
      function fitLine(l) { var sp0 = l.sp, len0 = l.len, w0 = l.w, h0 = l.halo || 0; for (var sf = 1; sf >= 0.3; sf -= 0.35) { l.len = len0 * sf; l.w = w0 * sf; l.halo = h0 * sf; if (fitLineAt(l, sp0)) return; } l.len = len0 * 0.3; l.w = w0 * 0.3; l.halo = h0 * 0.3; l.sp = sp0 * 0.2; }
      function plan(id, rand) {
        var lines2 = [], comets = [], ring = null, pick = function () { return C.sparks[(rand() * C.sparks.length) | 0]; };
        function burst(t, at, n, ang0, ang1, spd, life) { at = clampIn(at, 3); for (var i = 0; i < n; i++) lines2.push({ t: t + rand() * 25, ox: at[0], oy: at[1], ang: lerp(ang0, ang1, rand()), sp: spd[0] + rand() * spd[1], len: (1.2 + rand() * 1.8) * P.sparkSize, life: life[0] + rand() * life[1], col: pick(), w: (0.6 + rand() * 0.7) * P.sparkSize }); }
        function comet(t, at, ang, dist, life, curve, size) { at = clampIn(at, 3.3 * Math.max(1, size * P.sparkSize)); comets.push({ t: t, ox: at[0], oy: at[1], ang: ang, dist: dist, life: life, curve: curve, size: size * P.sparkSize, col: C.sparks[(rand() * 3) | 0] }); }
        var n = P.spark, at;
        function sideSparks(t, at2, loose) {
          var per = Math.max(1, Math.round(3 * n)), cols = [C.sparks[2], C.sparks[1], C.sparks[0]], j = function (amt) { return loose ? (rand() - 0.5) * amt : 0; };
          function one(ang, sp, col) { return { t: t + (loose ? rand() * 18 : 0), ox: at2[0], oy: at2[1], ang: ang + j(0.26), sp: sp * (1 + j(0.3)), len: 2.6 * P.sparkSize * (1 + j(0.45)), life: 440 * (1 + j(0.24)), col: col, w: 0.95 * P.sparkSize, g: 0, pair: !loose, halo: 2.6 * P.sparkSize * (1 + j(0.3)) }; }
          for (var i = 0; i < per; i++) {
            var a = loose ? (per === 1 ? 0.1 : lerp(-0.4, 0.6, i / (per - 1))) : (per === 1 ? 0.3 : lerp(0.05, 0.9, i / (per - 1))), sp = loose ? 14 : 15 - 3 * (a / 0.9), col = cols[i % 3];
            lines2.push(one(a, sp, col)); lines2.push(one(Math.PI - a, sp, col));
          }
        }
        if (n > 0) {
          if (id === "flash") { burst(105, TIP, Math.round(9 * n), -0.35, 3.49, [7, 12], [380, 280]); burst(385, TIP, Math.round(4 * n), -0.35, 3.49, [5, 8], [300, 200]); ring = { t: 105, at: TIP }; }
          if (id === "rise") { var te = UM() ? 560 : 410; at = clampIn(xf(poseRise(te), TOP), Math.max(3, 3.0 * P.sparkSize)); sideSparks(te, at); }
          if (id === "launch") { at = [33, 4]; comet(450, at, 1.57, 20, 700, 0.12, 1.0); if (n > 0.4) { comet(462, at, 2.7, 17, 600, -0.2, 0.7); comet(462, at, 0.45, 17, 600, 0.2, 0.7); } burst(450, at, Math.round(6 * n), 0.2, 2.9, [6, 10], [300, 220]); ring = { t: 450, at: at }; }
          if (id === "drop") { var td = 420 + windMs(); at = clampIn(xf(poseDrop(td), TOP), Math.max(3, 3.0 * P.sparkSize)); sideSparks(td, at, true); }
          if (id === "hop") { at = xf(poseHop(570), TIP); comet(570, at, 2.7, 22, 640, 0.2, 0.95); if (n > 0.4) { comet(580, at, 1.9, 14, 580, -0.2, 0.65); comet(580, at, 0.45, 20, 560, 0.2, 0.7); } burst(570, at, Math.round(6 * n), -0.5, 3.6, [5, 9], [300, 240]); ring = { t: 570, at: at }; }
        }
        comets.forEach(fitComet); lines2.forEach(fitLine);
        for (var pi = 0; pi + 1 < lines2.length; pi++) if (lines2[pi].pair && lines2[pi + 1].pair) {
          var l1 = lines2[pi], l2 = lines2[pi + 1], mn = Math.min(l1.sp, l2.sp), ml = Math.min(l1.len, l2.len), mw = Math.min(l1.w, l2.w), mh = Math.min(l1.halo || 0, l2.halo || 0); l1.sp = l2.sp = mn; l1.len = l2.len = ml; l1.w = l2.w = mw; l1.halo = l2.halo = mh; pi++;
        }
        if (ring) { ring.at = clampIn(ring.at, 3.2); ring.max = clamp(-sdf(ring.at[0], ring.at[1]) - 0.4, 2.4, 7); }
        return { lines: lines2, comets: comets, ring: ring };
      }

      // ---- playing and painting
      var strike = null, pendingPlay = false, pendT = 0, nextAt = 0;
      function mk(tag, attrs) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); el.sparks.appendChild(e); return e; }
      function startStrike() {
        if (reduce || isOpen || !animated) return; endStrike();
        var id = STYLES[clamp(Math.round(P.anim), 0, STYLES.length - 1)], pl = plan(id, Math.random);
        strike = { id: id, t0: performance.now(), pl: pl, haloEls: pl.lines.map(function (l) { return l.halo ? mk("circle", { opacity: 0 }) : null; }), lineEls: pl.lines.map(function () { return mk("line", { "stroke-linecap": "round", opacity: 0 }); }),
          cometEls: pl.comets.map(function () { return { tail: mk("path", { fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round", opacity: 0 }), halo: mk("circle", { opacity: 0 }), core: mk("circle", { fill: "#fff", opacity: 0 }), star: mk("path", { fill: "#fff", stroke: C.sparks[1], "stroke-width": 0.5, "stroke-linejoin": "round", opacity: 0 }) }; }),
          ringEl: pl.ring ? mk("circle", { fill: "none", stroke: "#fff", "stroke-width": 1, opacity: 0 }) : null };
        wrap.classList.add("quiet"); syncPulse();
      }
      function endStrike() {
        if (strike) { while (el.sparks.firstChild) el.sparks.removeChild(el.sparks.firstChild); strike = null; }
        if (animated) paintPose(base());
        wrap.classList.remove("quiet"); syncPulse();
      }
      function paintPose(p) {
        el.boltg.setAttribute("transform", "translate(32 " + (32 + p.dy).toFixed(2) + ") rotate(" + p.rot.toFixed(2) + ") scale(" + p.sx.toFixed(3) + " " + p.sy.toFixed(3) + ") translate(-32 -32)");
        var um = p.um == null ? -300 : p.um, top = p.um != null && p.umTop; el.umg.setAttribute("y1", top ? um + 5 : um - 5); el.umg.setAttribute("y2", top ? um - 5 : um + 5);
        el.rvr.setAttribute("height", String(p.h + 10));
        el.bolt.setAttribute("fill", p.color); el.bolt.setAttribute("stroke", p.color); el.bolt.setAttribute("opacity", String(p.op));
        el.bg.setAttribute("fill", p.dim > 0.001 ? mixc(C.badge, C.dim, clamp(p.dim * P.dim, 0, 1)) : C.badge);
        el.bgf.setAttribute("opacity", String(clamp(p.bgf * P.flash, 0, 1)));
        var g = p.glow * P.flash;
        if (g > 0.02) { el.blur.setAttribute("stdDeviation", g.toFixed(2)); el.glowg.setAttribute("filter", "url(#glow)"); } else { el.glowg.removeAttribute("filter"); }
        for (var i = 0; i < el.ghosts.length; i++) {
          var gh = p.ghosts[i], e = el.ghosts[i];
          if (!gh) { e.setAttribute("opacity", "0"); continue; }
          e.setAttribute("transform", "translate(32 " + (32 + gh.dy).toFixed(2) + ") scale(" + gh.sx.toFixed(3) + " " + gh.sy.toFixed(3) + ") translate(-32 -32)"); e.setAttribute("fill", p.color); e.setAttribute("opacity", (gh.op * (P.flash > 0.05 ? 1 : 0.6)).toFixed(2));
        }
      }
      function renderStrike(dt) {
        paintPose(POSES[strike.id](dt));
        var pl = strike.pl, i, s, l, age, p;
        for (i = 0; i < pl.lines.length; i++) {
          s = pl.lines[i]; l = strike.lineEls[i]; age = dt - s.t; p = age / s.life;
          var he = strike.haloEls[i];
          if (age < 0 || p >= 1) { l.setAttribute("opacity", "0"); if (he) he.setAttribute("opacity", "0"); continue; }
          var d = s.sp * ease(p), dx = Math.cos(s.ang), dy = Math.sin(s.ang), x = s.ox + dx * d, y = s.oy + dy * d + (s.g == null ? 7 : s.g) * p * p, tl = s.len * (1 - 0.6 * p);
          l.setAttribute("x1", (x - dx * tl).toFixed(2)); l.setAttribute("y1", (y - dy * tl).toFixed(2)); l.setAttribute("x2", x.toFixed(2)); l.setAttribute("y2", y.toFixed(2));
          l.setAttribute("stroke", s.col); l.setAttribute("stroke-width", s.w.toFixed(2)); l.setAttribute("opacity", (1 - p * p).toFixed(2));
          var hr = s.halo ? s.halo * (1 - 0.5 * p) : 0;
          if (he) { he.setAttribute("cx", x.toFixed(2)); he.setAttribute("cy", y.toFixed(2)); he.setAttribute("r", hr.toFixed(2)); he.setAttribute("fill", C.sparks[1]); he.setAttribute("opacity", (0.65 * (1 - p)).toFixed(2)); }
        }
        for (i = 0; i < pl.comets.length; i++) {
          var c = pl.comets[i], ce = strike.cometEls[i]; age = dt - c.t; p = age / c.life;
          if (age < 0 || p >= 1) { ce.tail.setAttribute("opacity", "0"); ce.halo.setAttribute("opacity", "0"); ce.core.setAttribute("opacity", "0"); ce.star.setAttribute("opacity", "0"); continue; }
          var h = cometPos(c, p), t1 = cometPos(c, Math.max(0, p - 0.09)), t2 = cometPos(c, Math.max(0, p - 0.18)), t3 = cometPos(c, Math.max(0, p - 0.28)), fade = 1 - p * p, sz = c.size;
          ce.tail.setAttribute("d", "M" + h[0].toFixed(2) + " " + h[1].toFixed(2) + " L" + t1[0].toFixed(2) + " " + t1[1].toFixed(2) + " L" + t2[0].toFixed(2) + " " + t2[1].toFixed(2) + " L" + t3[0].toFixed(2) + " " + t3[1].toFixed(2));
          ce.tail.setAttribute("stroke", c.col); ce.tail.setAttribute("stroke-width", (1.6 * sz * (1 - p * 0.5)).toFixed(2)); ce.tail.setAttribute("opacity", (0.9 * fade).toFixed(2));
          ce.halo.setAttribute("cx", h[0].toFixed(2)); ce.halo.setAttribute("cy", h[1].toFixed(2)); ce.halo.setAttribute("r", (2.6 * sz * (1 - p * 0.5)).toFixed(2)); ce.halo.setAttribute("fill", C.sparks[1]); ce.halo.setAttribute("opacity", (0.65 * (1 - p)).toFixed(2));
          ce.core.setAttribute("cx", h[0].toFixed(2)); ce.core.setAttribute("cy", h[1].toFixed(2)); ce.core.setAttribute("r", (1.5 * sz * (1 - p * 0.6)).toFixed(2)); ce.core.setAttribute("fill", C.core); ce.core.setAttribute("opacity", fade.toFixed(2));
          var S4 = 3.0 * sz * Math.sqrt(Math.max(0, 1 - p)), rot = 45 * p;
          ce.star.setAttribute("d", "M0 " + (-S4).toFixed(2) + " L" + (0.28 * S4).toFixed(2) + " " + (-0.28 * S4).toFixed(2) + " L" + S4.toFixed(2) + " 0 L" + (0.28 * S4).toFixed(2) + " " + (0.28 * S4).toFixed(2) + " L0 " + S4.toFixed(2) + " L" + (-0.28 * S4).toFixed(2) + " " + (0.28 * S4).toFixed(2) + " L" + (-S4).toFixed(2) + " 0 L" + (-0.28 * S4).toFixed(2) + " " + (-0.28 * S4).toFixed(2) + " Z");
          ce.star.setAttribute("transform", "translate(" + h[0].toFixed(2) + " " + h[1].toFixed(2) + ") rotate(" + rot.toFixed(1) + ")"); ce.star.setAttribute("opacity", (p < 0.6 ? 0.9 * (1 - p / 0.6) : 0).toFixed(2));
        }
        if (strike.ringEl && pl.ring) { var rp = (dt - pl.ring.t) / 320, rr = strike.ringEl; if (rp < 0 || rp >= 1) rr.setAttribute("opacity", "0"); else { rr.setAttribute("cx", pl.ring.at[0].toFixed(2)); rr.setAttribute("cy", pl.ring.at[1].toFixed(2)); rr.setAttribute("r", (2 + (pl.ring.max - 2) * (0.6 + 0.4 * Math.min(1, P.spark)) * ease(rp)).toFixed(2)); rr.setAttribute("opacity", (0.7 * (1 - rp)).toFixed(2)); } }
      }

      // ---- the pulse, and the loop that schedules the bolt animation and plays it (it starts when the pulse is at rest)
      function pulseOn() { return !reduce && !isOpen && P.pulse > 0 && !wrap.classList.contains("quiet"); }
      function syncPulse() { wrap.classList.toggle("pulsing", pulseOn()); }
      function schedule(first) { if (P.strikeEvery <= 0 || !animated) { nextAt = Infinity; return; } nextAt = performance.now() + (first ? P.firstStrike : P.strikeEvery * (1 + (Math.random() * 2 - 1) * P.strikeJitter)) * 1000; }
      function play() {
        if (reduce || isOpen || strike || pendingPlay) return;
        if (!wrap.classList.contains("pulsing")) { startStrike(); return; }
        pendingPlay = true; clearTimeout(pendT);
        pendT = setTimeout(function () { if (pendingPlay) { pendingPlay = false; startStrike(); } }, P.pulsePeriod * 1000 + 300);
      }
      wrap.addEventListener("animationiteration", function () { if (pendingPlay) { pendingPlay = false; clearTimeout(pendT); startStrike(); } });
      var raf = 0;
      function frameLoop() {
        if (destroyed) return;
        raf = requestAnimationFrame(frameLoop);
        var now = performance.now();
        if (!isOpen && !strike && !pendingPlay && now >= nextAt && !document.hidden) { play(); schedule(false); }
        if (strike) { var dt = (now - strike.t0) * clamp(P.speed, 0.05, 4); if (dt > durOf(strike.id) + 150) endStrike(); else renderStrike(dt); }
      }
      schedule(true); syncPulse(); scheduleBubble();
      if (!reduce && animated) raf = requestAnimationFrame(frameLoop);

      return {
        button: btn,
        setOpen: setOpen,
        showBubble: function () { showBubble(true); },
        destroy: function () {
          destroyed = true; cancelAnimationFrame(raf); clearTimeout(pendT); clearTimeout(bubbleT);
          style.remove(); area.innerHTML = ""; area.classList.remove("lb-area", "left");
        },
      };
    }
    return { create: create, palette: palette };
  })();

  /** Launcher options from a widget config: the brand logo colours (transparent colours flattened onto what is behind them), the
   *  side, the agent's name and the logo image, if one was uploaded. */
  function badgeOptions(c, extra) {
    var solid = function (v, under) {
      var m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(v || "").trim());
      if (!m) return "";
      return m[2] ? mix(under, "#" + m[1], parseInt(m[2], 16) / 255) : "#" + m[1].toUpperCase();
    };
    var badgeColor = solid(c.logoBgColor, "#FFFFFF") || "#D4FF00";   // the Closer brand: a volt tile ...
    return Object.assign({
      side: c.position === "left" ? "left" : "right",
      label: "Chat with " + (c.agentName || "us"),
      badge: badgeColor,
      bolt: solid(c.logoColor, badgeColor) || "#161614",   // ... with a pitch bolt, as on closergrowth.ai
      logoUrl: safeUrl(c.logoUrl),
      closeBg: solid(c.closeButtonColor, "#FFFFFF"),
      plain: !!c.logoPlain,
      fallback: c.logoFallbackUrl || "",
      tile: c.launcherBg || "",            // solid tile behind a transparent logo; "" = the logo on its own
      tint: c.logoTint || "",              // the logo painted in this colour; "" = as uploaded
      bubbleX: c.launcherBg || "",         // the pop-up's dismiss button matches the tile   // solid background of the open launcher (the X); "" = the original look
      greeting: String(c.popupText || "").trim() ? String(c.popupText).slice(0, 200).split(/\n|\s*\|\s*/).slice(0, 3) : ["We\u2019re here to help.", "What\u2019s your question?"],
    }, extra);
  }

  /* ================================================================== styles (the reference CSS, driven by --cw-* variables) */
  var CSS = [
    ":host{all:initial}",
    "*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}",
    "[hidden]{display:none!important}",
    ".root{--cw-radius:16px;--cw-shadow:0 2px 12px rgba(0,0,0,0.08);--cw-border:rgba(0,0,0,0.1);--cw-muted:#6b6b66;--cw-faint:#9b9b96;font-family:var(--cw-font),'Barlow',Arial,sans-serif;color:var(--cw-text);-webkit-font-smoothing:antialiased;line-height:normal;letter-spacing:normal;text-transform:none;text-align:left}",
    "button{font-family:inherit}",
    "textarea,.contact-fields input{font-size:16px}",
    /* ---- floating frame: launcher + panel ---- */
    ".frame{position:fixed;bottom:calc(16px + env(safe-area-inset-bottom,0px));z-index:2147483000;display:flex;flex-direction:column;gap:12px}",
    ".frame.right{right:calc(16px + env(safe-area-inset-right,0px));align-items:flex-end}.frame.left{left:calc(16px + env(safe-area-inset-left,0px));align-items:flex-start}",
    ".launch-area{flex-shrink:0}",
    ".frame .widget{display:none;width:min(480px,calc(100vw - 32px));height:min(618px,calc(100dvh - 104px));min-height:420px;box-shadow:0 18px 44px rgba(0,0,0,.22),0 2px 10px rgba(0,0,0,.08);transform-origin:100% 100%}",
    ".frame.left .widget{transform-origin:0 100%}",
    ".frame.open .widget{display:flex;animation:panelIn .26s cubic-bezier(.2,.8,.2,1) both}",
    "@keyframes panelIn{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}",
    ".header .head-close{display:none}",
    "@media (max-width:520px),(max-height:560px){",
    " .frame{inset:0;display:block;pointer-events:none}",
    " .frame .launch-area{pointer-events:auto;position:fixed;bottom:calc(16px + env(safe-area-inset-bottom,0px))}",
    " .frame.right .launch-area{right:calc(16px + env(safe-area-inset-right,0px))}.frame.left .launch-area{right:auto;left:calc(16px + env(safe-area-inset-left,0px))}",
    " .frame.open .launch-area{display:none}",
    " .frame .widget{pointer-events:auto;position:fixed;inset:0;width:100%;height:100%;height:100dvh;min-height:0;border-radius:0;box-shadow:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}",
    " .frame.open .widget{animation:slideUp .24s ease-out both}",
    " .frame .header .head-close{display:flex}",
    "}",
    "@keyframes slideUp{from{opacity:.6;transform:translateY(16px)}to{opacity:1;transform:none}}",
    /* ---- inline (dashboard preview) ---- */
    ".inline{width:100%;display:flex;justify-content:center}",
    ".inline .widget{max-width:480px;height:var(--cw-inline-height,618px)}",
    /* ---- the widget (reference) ---- */
    ".widget{width:100%;position:relative;background:#fff;border-radius:var(--cw-radius);box-shadow:var(--cw-shadow);display:flex;flex-direction:column;overflow:hidden}",
    ".header{background:var(--cw-topbar);padding:1rem 1.25rem;display:flex;align-items:center;gap:12px;flex-shrink:0}",
    ".avatar{width:56px;height:56px;flex-shrink:0;display:flex;align-items:center;justify-content:center}",
    ".avatar img,.avatar svg{width:56px;height:56px;display:block;border-radius:14px;object-fit:cover}",
    ".avatar.plain img{object-fit:contain;border-radius:0;background:none}",
    ".header-text{flex:1;min-width:0;position:relative;top:2px}",
    ".header-name{font-family:var(--cw-head-font,'Bebas Neue'),sans-serif;font-weight:var(--cw-head-weight,400);text-transform:var(--cw-title-case,uppercase);font-size:var(--cw-title-size);color:var(--cw-title);letter-spacing:.5px;line-height:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".header-sub{font-family:var(--cw-sub-font,'DM Sans'),sans-serif;font-weight:var(--cw-sub-weight,200);font-size:var(--cw-sub-size,16px);color:var(--cw-sub-color,var(--cw-title));opacity:var(--cw-sub-opacity,.7);letter-spacing:.2px;padding-top:var(--cw-sub-gap,3px);line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    "@media (max-width:480px){.header-name{font-size:calc(var(--cw-title-size) * .78)}.header-sub{font-size:min(13px,var(--cw-sub-size,13px))}}",
    ".header-sub:empty{display:none}",
    /* masthead: the two interaction-mode icons */
    ".mode-switch{display:flex;align-items:center;gap:6px;flex-shrink:0;transition:opacity .35s ease}",
    ".widget[data-mode=start] .mode-switch{visibility:hidden;opacity:0}",
    ".header-icon-btn{width:44px;height:44px;border:0;background:transparent;border-radius:50%;padding:0;cursor:pointer;flex-shrink:0;display:flex;align-items:center;justify-content:center;color:var(--cw-icon);transition:background .15s,transform .1s,opacity .2s;position:relative}",
    ".header-icon-btn:hover{background:rgba(0,0,0,.08)}.header-icon-btn:active{transform:scale(.93)}",
    ".header-icon-btn:focus-visible{outline:2px solid var(--cw-icon-dark);outline-offset:1px}",
    ".header-icon-btn:disabled{cursor:not-allowed;opacity:.28;background:transparent}",
    ".mode-btn{opacity:.5}.mode-btn.selected{opacity:1;background:rgba(0,0,0,.07)}.mode-btn:not(.selected):not(:disabled):hover{opacity:.85}",
    ".mode-btn svg,.mode-btn img{width:var(--cw-icon-size);height:calc(var(--cw-icon-size) * .94);display:block;overflow:visible;pointer-events:none;object-fit:contain}",
    ".mode-btn .slash-svg{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}",
    ".head-close{width:40px;height:40px;margin-left:2px;color:var(--cw-title)}.head-close svg{width:24px;height:24px}",
    /* the line through the person talking = pause */
    ".mute-slash-halo,.mute-slash{fill:none;stroke-linecap:round;stroke-dasharray:1 2;stroke-dashoffset:1.02;transition:stroke-dashoffset .28s ease}",
    ".mute-slash-halo{stroke:var(--cw-topbar);stroke-width:9.5}.mute-slash{stroke:var(--cw-icon);stroke-width:4.4}",
    ".start-choice.plan-locked{cursor:not-allowed;opacity:.8}.start-choice.plan-locked .choice-icon{filter:blur(2.5px) grayscale(.5);opacity:.55}.start-choice .lock-note{display:block;margin-top:2px;font-size:11px;font-weight:600;letter-spacing:.01em;opacity:.85}",
    "@media (hover:hover){.mode-voice.selected:hover .mute-slash-halo,.mode-voice.selected:hover .mute-slash{stroke-dashoffset:0}}",
    ".mode-voice.paused .mute-slash-halo,.mode-voice.paused .mute-slash{stroke-dashoffset:0}",
    /* stage */
    ".stage{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}",
    ".widget[data-mode=start] .input-area,.widget[data-mode=voice] .input-area{display:none}",
    ".widget[data-mode=voice] .messages{display:none}",
    ".widget[data-mode=start] .voice-stage,.widget[data-mode=chat] .voice-stage{display:none}",
    ".widget:not([data-mode=start]) .start-overlay{display:none}",
    /* start screen */
    ".start-overlay{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:20px 28px 44px;background:radial-gradient(120% 90% at 50% 0%,var(--cw-start-a) 0%,var(--cw-start-b) 100%);animation:startIn .5s ease-out both}",
    "@keyframes startIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}",
    ".start-title{font-family:var(--cw-head-font,'Bebas Neue'),sans-serif;font-weight:var(--cw-head-weight,400);font-size:66px;line-height:1;letter-spacing:.5px;color:#1A1A1A;margin:0}",
    ".start-lead{font-size:26px;font-weight:600;line-height:1.2;color:#1A1A1A;margin:10px 0 0}",
    ".start-ask{font-size:19px;line-height:1.4;color:var(--cw-muted);margin:16px 0 0}",
    ".start-choices{display:flex;gap:40px;margin-top:26px}",
    ".start-choice{appearance:none;-webkit-appearance:none;border:0;background:transparent;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:8px;padding:14px 18px;border-radius:26px;font:600 19px var(--cw-font),'Barlow',sans-serif;color:var(--cw-start-icon,var(--cw-icon));transition:transform .22s cubic-bezier(.2,.9,.3,1.35),background-color .2s,box-shadow .2s}",
    ".start-choice svg,.start-choice img{width:96px;height:90px;display:block;overflow:visible;object-fit:contain}",
    "@media (hover:hover){.start-choice:not(:disabled):hover{transform:scale(1.14);background:var(--cw-choice-hover,var(--cw-topbar-24));box-shadow:0 10px 26px var(--cw-icon-18)}}",
    ".start-choice:not(:disabled):focus-visible{transform:scale(1.14);background:var(--cw-choice-hover,var(--cw-topbar-24));box-shadow:0 10px 26px var(--cw-icon-18);outline:none}",
    ".start-choice:not(:disabled):active{transform:scale(1.06)}",
    ".start-choice:disabled{opacity:.35;cursor:not-allowed}",
    ".start-note{min-height:20px;margin-top:6px;font-size:14px;color:#A32D2D;max-width:34ch}",
    ".start-foot{position:absolute;bottom:12px;left:0;right:0;font-size:13px;color:var(--cw-start-foot,var(--cw-voice-foot,var(--cw-faint)));letter-spacing:.2px}",
    ".start-foot a{color:var(--cw-start-foot,var(--cw-voice-foot,var(--cw-topbar)));text-decoration:none;font-weight:600}",
    ".footer-note a{color:var(--cw-chat-foot,var(--cw-start-foot,var(--cw-voice-foot,var(--cw-topbar))));text-decoration:none;font-weight:600}",
    ".cdot,.sarc{transform-box:fill-box;transform-origin:center}",
    "@keyframes cdotBounce{0%,55%,100%{transform:translateY(0)}25%{transform:translateY(-5px)}}",
    "@keyframes sarcWave{0%{opacity:.2;transform:translateX(-2px)}40%{opacity:1;transform:translateX(0)}75%{opacity:1;transform:translateX(2px)}100%{opacity:.2;transform:translateX(4px)}}",
    "@media (hover:hover){.start-choice:hover .cdot{animation:cdotBounce .9s ease-in-out infinite}.start-choice:hover .cdot2{animation-delay:.15s}.start-choice:hover .cdot3{animation-delay:.3s}.start-choice:hover .sarc{animation:sarcWave 1.2s ease-in-out infinite}.start-choice:hover .sarc2{animation-delay:.25s}}",
    ".start-choice:focus-visible .cdot{animation:cdotBounce .9s ease-in-out infinite}.start-choice:focus-visible .cdot2{animation-delay:.15s}.start-choice:focus-visible .cdot3{animation-delay:.3s}.start-choice:focus-visible .sarc{animation:sarcWave 1.2s ease-in-out infinite}.start-choice:focus-visible .sarc2{animation-delay:.25s}",
    /* chat input with the dictation mic inside it */
    ".input-area{padding:1rem 1.25rem;border-top:1px solid var(--cw-border);background:#fff;flex-shrink:0}",
    ".input-row{display:flex;gap:8px;align-items:stretch}",
    ".input-field{position:relative;flex:1;display:flex;min-width:0}",
    "textarea{display:block;vertical-align:top;flex:1;min-width:0;font-family:var(--cw-font),'Barlow',sans-serif;font-size:16px;color:var(--cw-input-text,#1a1a18);background:var(--cw-input-bg,#f7f6f2);border:1px solid transparent;border-radius:12px;padding:10px 52px 10px 14px;resize:none;outline:none;line-height:1.5;min-height:42px;max-height:120px;transition:border-color .15s;-webkit-appearance:none;appearance:none}",
    "textarea:focus{border-color:rgba(0,0,0,.08)}",
    ".dictate-btn{position:absolute;right:5px;bottom:5px;width:32px;height:32px;border:0;border-radius:50%;background:transparent;cursor:pointer;padding:0;display:flex;align-items:center;justify-content:center;color:var(--cw-dictate,var(--cw-icon));transition:background .15s,transform .1s}",
    ".dictate-btn svg,.dictate-btn img{width:24px;height:24px;display:block;pointer-events:none;object-fit:contain}",
    ".dictate-btn:hover{background:var(--cw-icon-12)}.dictate-btn:active{transform:scale(.92)}",
    ".dictate-btn:focus-visible{outline:2px solid var(--cw-icon);outline-offset:1px}",
    ".dictate-btn.recording{background:var(--cw-icon-20);animation:micPulse 1.2s infinite}",
    "@keyframes micPulse{0%,100%{box-shadow:0 0 0 0 var(--cw-icon-35)}50%{box-shadow:0 0 0 7px var(--cw-icon-0)}}",
    ".send-btn{align-self:stretch;height:auto;min-height:42px;width:48px;border-radius:12px;background:var(--cw-send-bg,var(--cw-primary));color:var(--cw-icon);border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:background .15s,transform .1s}",
    ".send-btn:hover{background:var(--cw-send-bg-hover,var(--cw-primary-hover))}.send-btn:active{transform:scale(.95)}",
    ".send-btn:disabled{background:#ccc;cursor:not-allowed}",
    ".send-btn.pulsing{animation:sendPulse 2s ease-in-out infinite}",
    "@keyframes sendPulse{0%,100%{transform:scale(1);box-shadow:0 0 0 0 var(--cw-primary-70),0 0 0 0 var(--cw-icon-30)}50%{transform:scale(1.04);box-shadow:0 0 0 4px var(--cw-primary-0),0 0 0 6px var(--cw-icon-0)}}",
    ".send-btn svg,.send-btn img{width:20px;height:20px;display:block;pointer-events:none;object-fit:contain}",
    ".glyph{display:block;pointer-events:none;background:currentColor;-webkit-mask-position:center;mask-position:center;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-size:contain;mask-size:contain}",
    ".glyph-mic{width:24px;height:24px;-webkit-mask-image:url(" + PNG_MIC + ");mask-image:url(" + PNG_MIC + ")}",
    ".glyph-send{width:20px;height:20px;-webkit-mask-image:url(" + PNG_SEND + ");mask-image:url(" + PNG_SEND + ")}",
    ".badge{position:relative;width:56px;height:56px;display:block}.badge .glyph{position:absolute;inset:0;width:100%;height:100%}",
    ".badge-bg{background:var(--cw-logo-bg,#D4FF00);-webkit-mask-image:url(" + PNG_BADGE + ");mask-image:url(" + PNG_BADGE + ")}",
    ".badge-bolt{background:var(--cw-logo-fg,#161614);-webkit-mask-image:url(" + PNG_BOLT + ");mask-image:url(" + PNG_BOLT + ")}",
    // Per-icon colours (optional). Each falls back to the shared icon colour; they recolour the built-in icons, not uploaded images.
    ".mode-chat{color:var(--cw-chat-icon,var(--cw-icon))}.mode-voice{color:var(--cw-voice-icon,var(--cw-icon))}",
    ".start-choice>span:last-child{color:var(--cw-choice-text,inherit)}",
    "#choose-chat .choice-icon{color:var(--cw-start-icon,var(--cw-chat-icon,var(--cw-icon)))}#choose-voice .choice-icon{color:var(--cw-start-icon,var(--cw-voice-icon,var(--cw-icon)))}",
    ".send-btn{color:var(--cw-send-icon,var(--cw-icon))}",
    ".footer-note{text-align:center;font-size:13px;color:var(--cw-chat-foot,var(--cw-start-foot,var(--cw-voice-foot,var(--cw-faint))));margin-top:8px;letter-spacing:.2px}",
    /* voice mode: the visualizer on its ground */
    ".voice-stage{position:relative;flex:1;min-height:0;overflow:hidden;color:var(--cw-stage-ink);background:var(--cw-ground)}",
    ".voice-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}",
    ".voice-status{position:absolute;left:0;right:0;bottom:46px;padding:0 24px;text-align:center;font:500 17px var(--cw-font),'Barlow',sans-serif;color:var(--cw-voice-status,var(--cw-stage-ink));min-height:22px}",
    ".voice-retry{position:absolute;left:50%;bottom:100px;transform:translateX(-50%);padding:9px 20px;border:0;border-radius:999px;cursor:pointer;background:var(--cw-retry-bg,var(--cw-primary));color:var(--cw-retry-ink,var(--cw-on-primary));font:600 15px var(--cw-font),'Barlow',sans-serif;white-space:nowrap}",
    ".voice-foot{position:absolute;left:0;right:0;bottom:12px;text-align:center;font-size:13px;color:var(--cw-voice-foot,var(--cw-stage-ink-60));letter-spacing:.2px}",
    ".voice-foot a{color:var(--cw-voice-foot,var(--cw-stage-link,var(--cw-link)));text-decoration:none;font-weight:600}",
    ".voice-slot{position:absolute;left:0;right:0;bottom:0;z-index:4;background:#fff;color:#1a1a18;padding:16px 18px 18px;border-radius:18px 18px 0 0;transform:translateY(110%);transition:transform .38s cubic-bezier(.2,.8,.2,1)}",
    ".voice-slot.open{transform:none;box-shadow:0 -10px 30px rgba(0,0,0,.25)}",
    ".voice-hud{position:absolute;left:8px;top:8px;z-index:3;margin:0;padding:6px 8px;max-width:calc(100% - 16px);font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;color:#2A2418;background:rgba(255,255,255,.72);border-radius:6px;white-space:pre-wrap;pointer-events:none}",
    /* transcript */
    ".messages{flex:1;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:1.25rem;display:flex;flex-direction:column;gap:12px;scroll-behavior:smooth}",
    ".messages::-webkit-scrollbar{width:4px}.messages::-webkit-scrollbar-thumb{background:var(--cw-border);border-radius:2px}",
    ".msg{display:flex;gap:8px;max-width:88%;animation:fadeUp .25s ease}",
    "@keyframes fadeUp{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}",
    ".msg.user{align-self:flex-end;flex-direction:row-reverse}.msg.assistant{align-self:flex-start}",
    ".msg-avatar{width:40px;height:40px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:500;margin-top:2px}",
    ".msg.assistant .msg-avatar{background:var(--cw-primary);color:var(--cw-on-primary);font-family:var(--cw-head-font,'Barlow Condensed'),sans-serif;font-weight:700;font-size:21px}",
    ".msg.user .msg-avatar{background:#e8e7e2;color:var(--cw-text);font-size:15px}",
    ".msg.assistant .msg-avatar.plain{background:none;border-radius:0}.msg-avatar.plain img{width:36px;height:36px;object-fit:contain;display:block}",
    ".avatar.plain img,.msg-avatar.plain img{filter:var(--cw-logo-filter,none)}",
    ".bubble{padding:12px 16px;border-radius:14px;font-size:var(--cw-msg-size);line-height:1.55;color:var(--cw-text);overflow-wrap:anywhere;word-wrap:break-word;box-shadow:var(--cw-bubble-shadow,var(--cw-shadow))}",
    ".msg.assistant .bubble{background:var(--cw-bot-bubble);border-bottom-left-radius:4px}",
    ".msg.user .bubble{background:var(--cw-user-bubble);color:var(--cw-on-user);border-bottom-right-radius:4px}",
    ".bubble a{color:var(--cw-link);text-decoration:underline;word-break:break-all}.msg.user .bubble a{color:inherit;opacity:.75}",
    ".typing .bubble{padding:0 22px;min-height:52px;display:flex;gap:8px;align-items:center}",
    ".dot{width:11px;height:11px;background:var(--cw-icon);border-radius:50%;animation:bounce 1.1s ease-in-out infinite}",
    ".dot:nth-child(2){animation-delay:.18s}.dot:nth-child(3){animation-delay:.36s}",
    "@keyframes bounce{0%,70%,100%{transform:translateY(0);opacity:.35}35%{transform:translateY(-9px);opacity:1}}",
    ".error-msg{font-size:12px;color:#A32D2D;text-align:center;padding:6px}",
    ".chat-end{align-self:center;max-width:90%;margin:10px auto 4px;padding:8px 14px;border-radius:999px;background:rgba(0,0,0,.06);color:#5b5b5b;font-size:12px;text-align:center}",
    ".retry-btn{display:inline-block;margin-left:6px;background:none;border:none;padding:0;color:var(--cw-link);cursor:pointer;text-decoration:underline;font-size:12px}",
    /* contact form (shared by both modes) */
    ".contact-form{display:none}.contact-form.active{display:block}",
    ".contact-form-header{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:10px}",
    ".contact-form-title{font-size:16px;color:#1a1a18;line-height:1.4;flex:1}",
    ".contact-close{width:28px;height:28px;flex-shrink:0;border:0;border-radius:8px;background:#f0efea;color:var(--cw-muted);font-size:16px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}",
    ".contact-close:hover{background:#e8e7e2;color:#1a1a18}",
    ".contact-fields{display:grid;grid-template-columns:1fr 1fr;gap:8px}",
    "@media (max-width:420px){.contact-fields{grid-template-columns:1fr}}",
    ".contact-actions{display:flex;gap:8px;margin-top:8px}",
    ".contact-skip{padding:11px 14px;border:1px solid var(--cw-border);border-radius:10px;background:transparent;color:var(--cw-muted);font:500 15px var(--cw-font),'Barlow',sans-serif;cursor:pointer}",
    ".contact-skip:hover{background:#f7f6f2;color:#1a1a18}",
    ".contact-fields input{min-width:0;width:100%;font-family:var(--cw-font),'Barlow',sans-serif;font-size:17px;color:#1a1a18;background:#f7f6f2;border:1px solid var(--cw-border);border-radius:10px;padding:10px 12px;outline:none}",
    ".contact-fields input:focus{border-color:var(--cw-link)}",
    ".contact-submit{flex:1;padding:11px 14px;border:0;border-radius:10px;background:var(--cw-primary);color:var(--cw-on-primary);font:600 15px var(--cw-font),'Barlow',sans-serif;cursor:pointer}",
    ".contact-submit:disabled{background:#ccc;cursor:not-allowed}",
    ".contact-error{display:none;margin-top:7px;color:#A32D2D;font-size:12px}.contact-error.visible{display:block}",
    ".sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",
    "@media (max-width:520px){.widget{border-radius:0}}",
    "@media (max-width:400px){.start-title{font-size:56px}.start-lead{font-size:23px}.start-choices{gap:22px}.start-choice svg,.start-choice img{width:84px;height:79px}}",
    "@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important;transition-duration:.01ms!important}}",
  ].join("\n");

  /* ================================================================== the widget */
  function createWidget(opts) {
    var key = opts.key;
    var server = String(opts.server || "").replace(/\/$/, "");
    var api = server + "/api/widget/" + key;
    var inline = !!opts.container;
    var preview = !!opts.preview;
    // On a customer's website requests never carry cookies. The dashboard's preview is on our own address: it sends the signed-in session, so
    // a deployment that sits behind a login (such as a protected Vercel preview) does not block the widget's own calls.
    var CRED = preview ? "same-origin" : "omit";
    var knobs = opts.knobs || {};
    var cfg = null;
    var uid = Math.random().toString(36).slice(2, 8);

    var host = document.createElement("div");
    host.setAttribute("data-voice-agent", "");
    host.setAttribute("data-closer-widget", key);
    var shadow = host.attachShadow({ mode: "open" });
    var cleanups = [];
    function listen(target, type, fn, o) { target.addEventListener(type, fn, o); cleanups.push(function () { target.removeEventListener(type, fn, o); }); }
    var timers = [];
    function every(fn, ms) { var t = setInterval(fn, ms); timers.push(t); return t; }

    shadow.innerHTML =
      "<style>" + CSS + "</style>" +
      '<div class="root">' +
      '<div class="' + (inline ? "inline" : "frame") + '" id="frame">' +
      '<div class="widget" id="widget" data-mode="start" role="' + (inline ? "region" : "dialog") + '" aria-label="Assistant">' +
      '  <div class="header">' +
      '    <div class="avatar" id="avatar"></div>' +
      '    <div class="header-text"><div class="header-name" id="header-name"></div><div class="header-sub" id="header-sub"></div></div>' +
      '    <div class="mode-switch" role="group" aria-label="Interaction mode">' +
      '      <button class="header-icon-btn mode-btn mode-chat" id="mode-chat" type="button" aria-label="Chat mode" aria-pressed="false" title="Chat mode"></button>' +
      '      <button class="header-icon-btn mode-btn mode-voice" id="mode-voice" type="button" aria-label="Voice mode" aria-pressed="false" title="Voice mode"></button>' +
      "    </div>" +
      '    <button class="header-icon-btn head-close" id="head-close" type="button" aria-label="Close">' + SVG_CLOSE + "</button>" +
      "  </div>" +
      '  <div class="stage">' +
      '    <div class="messages" id="messages" role="log" aria-live="polite" aria-label="Conversation"></div>' +
      '    <div class="voice-stage" id="voice-stage" data-voice-state="off">' +
      '      <canvas class="voice-canvas" id="voice-canvas" aria-hidden="true"></canvas>' +
      '      <div class="voice-status" id="voice-status-visible" aria-hidden="true"></div>' +
      '      <button class="voice-retry" id="voice-retry" type="button" hidden>Try again</button>' +
      '      <div class="voice-foot" data-pb>Powered by <a href="https://closergrowth.ai" target="_blank" rel="noopener">Closer</a></div>' +
      '      <div class="voice-slot" id="voice-slot"><div id="voice-slot-inner"></div></div>' +
      '      <span class="sr-only" id="voice-status" role="status" aria-live="polite"></span>' +
      "    </div>" +
      '    <div class="start-overlay" id="start-overlay" role="group" aria-labelledby="start-title-' + uid + '">' +
      '      <h2 class="start-title" id="start-title-' + uid + '">Hello!</h2>' +
      '      <p class="start-lead" id="start-lead"></p>' +
      '      <p class="start-ask" id="start-ask"></p>' +
      '      <div class="start-choices">' +
      '        <button class="start-choice" id="choose-chat" type="button"><span class="choice-icon" id="choose-chat-icon"></span><span>Chat</span></button>' +
      '        <button class="start-choice" id="choose-voice" type="button"><span class="choice-icon" id="choose-voice-icon"></span><span>Voice</span></button>' +
      "      </div>" +
      '      <div class="start-note" id="start-note" role="status"></div>' +
      '      <div class="start-foot" data-pb>Powered by <a href="https://closergrowth.ai" target="_blank" rel="noopener">Closer</a></div>' +
      "    </div>" +
      "  </div>" +
      '  <div class="input-area" id="input-area">' +
      '    <div class="input-row" id="input-row">' +
      '      <div class="input-field">' +
      '        <textarea id="input" rows="1" maxlength="1000" aria-label="Type your message"></textarea>' +
      '        <button class="dictate-btn" id="dictate-btn" type="button" aria-label="Dictate: hold to talk, or click to start and stop" aria-pressed="false" title="Dictate"></button>' +
      "      </div>" +
      '      <button class="send-btn" id="send-btn" type="button" aria-label="Send message"></button>' +
      "    </div>" +
      '    <form class="contact-form" id="contact-form" novalidate>' +
      '      <div class="contact-form-header"><div class="contact-form-title" id="contact-title"></div><button class="contact-close" type="button" id="contact-close" aria-label="Skip contact form">&#10005;</button></div>' +
      '      <div class="contact-fields">' +
      '        <input id="contact-email" type="email" maxlength="254" autocomplete="email" placeholder="Email address" aria-label="Email address">' +
      '        <input id="contact-phone" type="tel" maxlength="40" autocomplete="tel" placeholder="Phone number" aria-label="Phone number">' +
      "      </div>" +
      '      <div class="contact-error" id="contact-error" role="alert"></div>' +
      '      <div class="contact-actions"><button class="contact-skip" id="contact-skip" type="button">Skip for now</button><button class="contact-submit" id="contact-submit" type="submit">Send request</button></div>' +
      "    </form>" +
      '    <div class="footer-note" id="footer-note" data-pb>Powered by <a href="https://closergrowth.ai" target="_blank" rel="noopener">Closer</a></div>' +
      "  </div>" +
      "</div>" +
      (inline ? "" : '<div class="launch-area" id="launch-area"></div>') +
      "</div>" +
      '<audio id="agent-audio" preload="auto" hidden></audio>' +
      "</div>";

    var $ = function (id) { return shadow.getElementById(id); };
    var rootEl = shadow.querySelector(".root");
    var SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    var canRecord = !!(window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

    var COPY = {};
    var mode = "start";              // start | chat | voice
    // A returning visitor within the retention period (set in the dashboard, 24 hours by default) is the same visitor: their chat
    // continues and the dashboard counts their visits together. Kept in this browser only; nothing here identifies a person.
    var STORE_KEY = "closer-chat:" + key;
    var retentionHours = 24;
    var saved = null;
    if (!preview) {
      try {
        var rec0 = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
        if (rec0 && /^[0-9a-f-]{36}$/i.test(String(rec0.id)) && rec0.seen && Date.now() - rec0.seen < (Number(rec0.ret) || 24) * 3600000) saved = rec0;
        else if (rec0) localStorage.removeItem(STORE_KEY);
      } catch (_e) { /* storage unavailable: no memory, the widget works as before */ }
    }
    var conversationHistory = saved && Array.isArray(saved.history) ? saved.history.filter(function (m) { return m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string"; }).slice(-40) : [];
    var isLoading = false;
    var awaitingContact = false;
    var contactToken = "";           // signed by the server in the reply that asked for contact details; the lead needs it
    var chatEnded = !!(saved && saved.ended);
    var leadSubmitted = chatEnded;
    var visitorId = saved ? saved.id : uuid();
    var sessionDirty = false, sessionSeen = saved ? saved.seen : 0;
    function touchSession() { sessionDirty = true; }
    function persistSession() {
      if (preview || !sessionDirty) return;
      sessionDirty = false; sessionSeen = Date.now();
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, id: visitorId, seen: sessionSeen, ret: retentionHours, ended: chatEnded, history: conversationHistory.slice(-40) })); } catch (_e) { /* ignore */ }
    }
    var historySize = conversationHistory.length;
    var persistTimer = setInterval(function () { if (conversationHistory.length !== historySize) { historySize = conversationHistory.length; touchSession(); } persistSession(); }, 1500);
    window.addEventListener("pagehide", persistSession);
    var firstMessageTracked = false;
    var isOpen = inline;
    var destroyed = false;

    /* ---------------------------------------------------------------- configuration -> look and copy */
    var ICON_COLOR_VARS = [["--cw-logo-fg", "logoColor"], ["--cw-logo-bg", "logoBgColor"], ["--cw-chat-icon", "chatIconColor"], ["--cw-voice-icon", "voiceIconColor"], ["--cw-send-icon", "sendIconColor"], ["--cw-input-bg", "inputColor"]];
    function normalizeConfig(raw) {
      var c = {};
      raw = raw || {};
      Object.keys(DEFAULTS).forEach(function (k) { c[k] = raw[k] != null && raw[k] !== "" ? raw[k] : DEFAULTS[k]; });
      c.title = String(c.title).slice(0, 60);
      c.agentName = String(raw.agentName || c.title.charAt(0) + c.title.slice(1).toLowerCase()).slice(0, 60);
      c.subtitle = String(raw.subtitle || "").slice(0, 120);
      c.accent = colorOr(c.accent, DEFAULTS.accent);
      c.topbarColor = colorOr(c.topbarColor, DEFAULTS.topbarColor);
      c.titleColor = colorOr(c.titleColor, DEFAULTS.titleColor);
      c.userBubbleColor = colorOr(c.userBubbleColor, c.topbarColor);
      c.assistantBubbleColor = colorOr(c.assistantBubbleColor, DEFAULTS.assistantBubbleColor);
      c.textColor = colorOr(c.textColor, DEFAULTS.textColor);
      c.messageFontSize = num(c.messageFontSize, DEFAULTS.messageFontSize, 12, 24);
      c.topbarFontSize = num(c.topbarFontSize, DEFAULTS.topbarFontSize, 16, 40);
      c.iconSize = num(c.iconSize, DEFAULTS.iconSize, 16, 40);
      c.position = c.position === "left" ? "left" : "right";
      c.iconUrls = raw.iconUrls && typeof raw.iconUrls === "object" ? raw.iconUrls : {};
      c.starterIconColor = colorOr(raw.starterIconColor, "");      // optional; empty = follow the icon colour
      c.dictateIconColor = colorOr(raw.dictateIconColor, "");      // optional; the chat box microphone only
      c.voiceStatusColor = colorOr(raw.voiceStatusColor, "");      // optional; all "Powered by" lines
      c.voiceFootColor = colorOr(raw.voiceFootColor, "");          // optional; the Voice screen's "Powered by" line (and the others unless set below)
      c.startFootColor = colorOr(raw.startFootColor, "");          // optional; the Start screen's "Powered by" line
      c.chatFootColor = colorOr(raw.chatFootColor, "");            // optional; the Chat "Powered by" line
      ICON_COLOR_VARS.forEach(function (p) { c[p[1]] = colorOr(raw[p[1]], ""); }); // optional per-icon colours
      // The logo background fades toward white as its transparency rises (it is never see-through): the header logo then matches the
      // launcher badge, which flattens it the same way, and the swatch in the dashboard.
      if (c.logoBgColor) c.logoBgColor = rgbToHex(hexToRgb(c.logoBgColor)).toUpperCase();
      c.popupText = typeof raw.popupText === "string" ? raw.popupText.slice(0, 200) : "";
      c.startTitle = typeof raw.startTitle === "string" ? raw.startTitle.trim().slice(0, 30) : "";   // the start screen greeting; empty = "Hello!"
      c.startLead = typeof raw.startLead === "string" ? raw.startLead.trim().slice(0, 100) : "";     // its sub-greeting; [agent name] = the agent's name   // the launcher pop-up; empty = the default
      c.chatEnabled = raw.chatEnabled !== false;                   // false = the plan has no chat; Voice only
      c.voiceEnabled = raw.voiceEnabled !== false;
      c.serverVoice = raw.serverVoice !== false;                   // false = free setup: browser voice, no /speak calls
      c.serverStt = raw.serverStt !== false;
      var hx = function (v) { return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : ""; };
      c.closeButtonColor = hx(raw.closeButtonColor);
      c.subtitleColor = hx(raw.subtitleColor);
      c.subtitleSize = Number(raw.subtitleSize) >= 10 && Number(raw.subtitleSize) <= 24 ? Math.round(Number(raw.subtitleSize)) : 0;   // px; 0 = the default
      c.subtitleGap = Number(raw.subtitleGap) >= 0 && Number(raw.subtitleGap) <= 20 && raw.subtitleGap !== "" && raw.subtitleGap != null ? Math.round(Number(raw.subtitleGap)) : null;   // px above the subtitle
      c.startBgColor = hx(raw.startBgColor);                       // optional; the start screen (empty = follows the voice stage)
      c.launcherBg = hx(raw.launcherBg);                           // optional; solid tile behind the launcher logo
      c.logoTint = hx(raw.logoTint);
      c.voiceRingSolid = raw.voiceRingSolid !== false;              // bars in the exact ring colour, no halo at rest (false = the soft, translucent look)                               // optional; the logo in one flat colour
      c.logoFilter = typeof raw.logoFilter === "string" && /^[a-z0-9()%. -]{0,240}$/.test(raw.logoFilter) ? raw.logoFilter : "";   // CSS filter that paints <img> logos in logoTint                     // optional; empty = the title colour, faded
      c.sendButtonColor = hx(raw.sendButtonColor);                 // optional; empty = the header colour
      c.bubbleShadow = raw.bubbleShadow !== false;                 // false = flat message bubbles
      c.logoPlain = raw.logoPlain === true;
      c.logoFallbackUrl = typeof raw.logoFallbackUrl === "string" ? safeUrl(raw.logoFallbackUrl) : "";   // used if the logo image fails to load                       // the logo is used exactly as given: transparent, uncropped, no tile behind it
      c.voiceAnimation = raw.voiceAnimation === "volt" ? "volt" : "classic";     // volt = ring of bars around the brand icon
      c.voiceStageColor = hx(raw.voiceStageColor); c.voiceRingColor = hx(raw.voiceRingColor); c.voiceDiscColor = raw.voiceDiscColor === "none" ? "none" : hx(raw.voiceDiscColor); c.voiceLogoColor = hx(raw.voiceLogoColor);
      c.voiceIconPath = typeof raw.voiceIconPath === "string" && raw.voiceIconPath.length < 20000 && /^[MmLlHhVvCcSsQqTtAaZz0-9 .,\-eE]+$/.test(raw.voiceIconPath) ? raw.voiceIconPath : "";   // SVG path, centred on 0,0, about 100 units across
      c.contactTeam = typeof raw.contactTeam === "string" ? raw.contactTeam.trim().slice(0, 60) : "";   // who follows up, in the contact form sentence                       // false = the server cannot transcribe audio                 // false = the plan has no voice; Chat only
      c.unavailable = raw.unavailable === true;                    // plan expired or account suspended: shown, but does nothing
      c.unavailableMessage = typeof raw.unavailableMessage === "string" ? raw.unavailableMessage : "";
      c.unavailableTitle = typeof raw.unavailableTitle === "string" ? raw.unavailableTitle : "";
      c.fallbackVoice = typeof raw.fallbackVoice === "string" ? raw.fallbackVoice.slice(0, 120) : "";   // the style this device's voice takes when it stands in for a server voice
      c.retentionHours = Number(raw.retentionHours) >= 1 ? Math.min(8760, Math.round(Number(raw.retentionHours))) : 24;   // how long a returning visitor is remembered
      c.animation = raw.animation && typeof raw.animation === "object" ? raw.animation : {};          // (animation.codeVersion set = run the client's uploaded script)   // voice animation settings (amount, speed, size, tint, background)
      c.lockedFeatures = raw.lockedFeatures && typeof raw.lockedFeatures === "object" ? raw.lockedFeatures : {}; // dashboard preview only: show an excluded mode, locked
      c.phrases = Object.assign({}, DEFAULTS.phrases, raw.phrases || {});
      var fam = function (v) { return typeof v === "string" && /^[A-Za-z0-9 ]{2,60}$/.test(v.trim()) ? v.trim() : ""; };
      c.headingFont = fam(raw.headingFont);                       // optional; title + "Hello!" (default Bebas Neue)
      c.subFont = fam(raw.subFont);                               // optional; header subtitle (default DM Sans 200)
      c.titleCase = raw.titleCase === "none" ? "none" : "uppercase";
      c.poweredByName = typeof raw.poweredByName === "string" ? raw.poweredByName.trim().slice(0, 40) : "Closer";
      c.poweredByUrl = typeof raw.poweredByUrl === "string" ? safeUrl(raw.poweredByUrl.trim()) : "https://closergrowth.ai";
      return c;
    }
    function rgba(hex, a) { var c = hexToRgb(hex) || [0, 0, 0]; return "rgba(" + c.join(",") + "," + a + ")"; }
    function iconImg(name) { var u = safeUrl(cfg.iconUrls[name]); return u ? '<img src="' + escapeHtml(u) + '" alt="">' : ""; }

    // The widget stays on the site but cannot be used: plan expired, account suspended or the month's chat limit reached.
    // Visitors get a neutral notice (the server words it; it never gives a billing reason).
    function showUnavailable() {
      $("start-lead").textContent = cfg.unavailableTitle || "We're offline for now";
      $("start-ask").textContent = cfg.unavailableMessage || "This assistant is temporarily unavailable. Please contact " + (cfg.subtitle || "the business") + " directly.";
      ["choose-chat", "choose-voice"].forEach(function (id) { var b = $(id); b.disabled = true; b.classList.add("plan-locked"); b.title = cfg.unavailableTitle || "Temporarily unavailable"; });
      $("mode-chat").style.display = "none";
      $("mode-voice").parentNode.style.display = "none";
      $("dictate-btn").style.display = "none";
      $("input-area") && ($("input-area").style.display = "none");
    }
    // A reply refused because the limit was reached while the visitor was already chatting: switch to the same closed state.
    function closeForLimit(title, message) {
      cfg.unavailable = true; cfg.unavailableTitle = title || ""; cfg.unavailableMessage = message || "";
      showUnavailable();
      try { if (typeof Voice !== "undefined" && Voice && Voice.stop) Voice.stop(); } catch (_e) {}
      setMode("start");
    }
    function applyConfig(raw) {
      cfg = normalizeConfig(raw);
      retentionHours = cfg.retentionHours;
      if (saved && sessionSeen && Date.now() - sessionSeen > retentionHours * 3600000) {   // the plan now remembers for less than this visitor's last visit
        saved = null; conversationHistory.length = 0; chatEnded = false; leadSubmitted = false; visitorId = uuid(); historySize = 0;
        try { localStorage.removeItem(STORE_KEY); } catch (_e) { /* ignore */ }
      }
      loadFonts(cfg.font);
      if (cfg.headingFont) loadFonts(cfg.headingFont);
      if (cfg.subFont) loadFonts(cfg.subFont);
      [["--cw-head-font", cfg.headingFont ? "'" + cfg.headingFont + "'" : ""], ["--cw-head-weight", cfg.headingFont ? "600" : ""], ["--cw-sub-font", cfg.subFont ? "'" + cfg.subFont + "'" : ""], ["--cw-sub-weight", cfg.subFont ? "400" : ""], ["--cw-title-case", cfg.titleCase === "none" ? "none" : ""]].forEach(function (p) {
        if (p[1]) rootEl.style.setProperty(p[0], p[1]); else rootEl.style.removeProperty(p[0]);
      });
      Array.prototype.forEach.call(shadow.querySelectorAll("[data-pb]"), function (el) {
        el.style.display = cfg.poweredByName ? "" : "none";
        el.innerHTML = cfg.poweredByName ? "Powered by " + (cfg.poweredByUrl ? '<a href="' + escapeHtml(cfg.poweredByUrl) + '" target="_blank" rel="noopener">' + escapeHtml(cfg.poweredByName) + "</a>" : escapeHtml(cfg.poweredByName)) : "";
      });
      var top = cfg.topbarColor, icon = cfg.accent;
      var startBg = cfg.startBgColor || cfg.voiceStageColor;   // the Chat / Voice start screen (follows the voice stage unless set)
      var vars = {
        "--cw-font": "'" + String(cfg.font).replace(/['"\\;{}<>]/g, "") + "'",
        "--cw-topbar": top,
        "--cw-topbar-24": rgba(top, 0.24),
        "--cw-primary": top,
        "--cw-primary-hover": mix(top, "#000000", 0.16),
        "--cw-primary-70": rgba(top, 0.7),
        "--cw-primary-0": rgba(top, 0),
        "--cw-on-primary": onColor(top),
        "--cw-icon": icon,
        "--cw-icon-dark": mix(icon, "#000000", 0.32),
        "--cw-icon-0": rgba(icon, 0),
        "--cw-icon-12": rgba(icon, 0.12),
        "--cw-icon-18": rgba(icon, 0.18),
        "--cw-icon-20": rgba(icon, 0.2),
        "--cw-icon-30": rgba(icon, 0.3),
        "--cw-icon-35": rgba(icon, 0.35),
        "--cw-link": luminance(top) > 0.3 ? mix(top, "#000000", 0.16) : top,
        "--cw-title": cfg.titleColor,
        "--cw-text": cfg.textColor,
        "--cw-user-bubble": cfg.userBubbleColor,
        "--cw-on-user": luminance(cfg.userBubbleColor) > 0.36 ? (luminance(cfg.textColor) < 0.2 ? cfg.textColor : "#1A1A1A") : "#FFFFFF",
        "--cw-bot-bubble": cfg.assistantBubbleColor,
        "--cw-ground": cfg.voiceStageColor || mix(top, "#FFFFFF", 0.72),
        "--cw-choice-hover": startBg ? rgba(icon, 0.14) : rgba(top, 0.24),
        "--cw-choice-text": startBg && luminance(startBg) > 0.36 && luminance(icon) > 0.3 ? "#1A1A1A" : "inherit",   // a light brand colour on a light screen: deeper shade so the labels stay readable
        "--cw-start-a": startBg ? mix(startBg, "#FFFFFF", 0.55) : mix(top, "#FFFFFF", 0.975),
        "--cw-start-b": startBg || mix(top, "#FFFFFF", 0.86),
        "--cw-stage-ink": stageInk(),
        "--cw-stage-ink-60": rgba(stageInk(), 0.6),
        "--cw-title-size": cfg.topbarFontSize + "px",
        "--cw-msg-size": cfg.messageFontSize + "px",
        "--cw-icon-size": cfg.iconSize + "px",
      };
      if (cfg.subtitleSize) vars["--cw-sub-size"] = cfg.subtitleSize + "px";
      if (cfg.subtitleGap != null) vars["--cw-sub-gap"] = cfg.subtitleGap + "px";
      var darkStage = cfg.voiceStageColor && luminance(cfg.voiceStageColor) <= 0.36;
      vars["--cw-stage-link"] = darkStage ? stageInk() : "";
      if (darkStage) vars["--cw-stage-ink-60"] = "#FFFFFF";   // a dark stage: all its text in plain white
      vars["--cw-retry-bg"] = darkStage ? icon : ""; vars["--cw-retry-ink"] = darkStage ? onColor(icon) : "";
      if (cfg.subtitleColor) { vars["--cw-sub-color"] = cfg.subtitleColor; vars["--cw-sub-opacity"] = "1"; }
      if (cfg.sendButtonColor) { vars["--cw-send-bg"] = cfg.sendButtonColor; vars["--cw-send-bg-hover"] = luminance(cfg.sendButtonColor) < 0.05 ? mix(cfg.sendButtonColor, "#FFFFFF", 0.14) : mix(cfg.sendButtonColor, "#000000", 0.16); }
      if (!cfg.bubbleShadow) vars["--cw-bubble-shadow"] = "none";
      vars["--cw-logo-filter"] = cfg.logoTint && cfg.logoFilter ? cfg.logoFilter : "none";
      if (inline && opts.height) vars["--cw-inline-height"] = typeof opts.height === "number" ? opts.height + "px" : String(opts.height);
      Object.keys(vars).forEach(function (k) { rootEl.style.setProperty(k, vars[k]); });
      // Optional colours: set only when chosen, so clearing one in the dashboard falls back to the default straight away.
      // The Voice screen's own text (status line, "Powered by"): the colour chosen for it wins; otherwise a running theme's text colour, or
      // black / white picked from the theme's background, so a dark theme never ends up with dark text on it.
      var vtext = (function () {
        var tc = cfg.animation && cfg.animation.codeVersion && cfg.animation.colors, ok = function (v) { return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v); };
        if (!tc) return "";
        if (ok(tc.text)) return tc.text;
        return ok(tc.background) ? (luminance(tc.background) > 0.4 ? "#161614" : "#FFFFFF") : "";
      })();
      [["--cw-start-icon", cfg.starterIconColor], ["--cw-dictate", cfg.dictateIconColor], ["--cw-voice-status", cfg.voiceStatusColor || vtext], ["--cw-voice-foot", cfg.voiceFootColor || cfg.startFootColor || vtext], ["--cw-start-foot", cfg.startFootColor], ["--cw-chat-foot", cfg.chatFootColor]].concat(ICON_COLOR_VARS.map(function (p) { return [p[0], cfg[p[1]]]; })).forEach(function (p) {
        if (p[1]) rootEl.style.setProperty(p[0], p[1]); else rootEl.style.removeProperty(p[0]);
      });
      // A dark chat field gets light text so what the visitor types stays readable.
      if (cfg.inputColor && luminance(cfg.inputColor) < 0.4) rootEl.style.setProperty("--cw-input-text", "#FFFFFF"); else rootEl.style.removeProperty("--cw-input-text");

      COPY = {
        agent: cfg.agentName,
        greetingHtml: String(cfg.greeting),
        greetingText: htmlToText(cfg.greeting),
        confirmation: cfg.phrases.confirmation,
        declined: "No problem \u2014 feel free to keep chatting.",
        voiceDeclined: cfg.phrases.declined,
        voiceUnsupported: "Voice mode isn't supported in this browser. Please use Chrome, Edge or Safari.",
        micBlocked: "Microphone access is blocked for this site. Allow it in your browser settings, or switch to Chat.",
        micMissing: "No microphone was found. Connect one, or switch to Chat.",
        voiceError: "Sorry, something went wrong. Please say that again.",
      };

      $("widget").setAttribute("aria-label", cfg.title);
      $("header-name").textContent = cfg.title;
      $("header-sub").textContent = cfg.subtitle;
      var logo = safeUrl(cfg.logoUrl);
      $("avatar").innerHTML = logo ? '<img src="' + escapeHtml(logo) + '" alt="">' : SVG_BADGE;
      $("avatar").classList.toggle("plain", !!(logo && cfg.logoPlain));
      withFallback($("avatar").querySelector("img"));
      $("start-title-" + uid).textContent = cfg.startTitle || "Hello!";
      $("start-lead").textContent = cfg.startLead ? cfg.startLead.replace(/\[\s*agent\s*name\s*\]/gi, COPY.agent) : "I'm " + COPY.agent + ", how can I help?";
      $("start-ask").textContent = "";
      sanitizeInto(cfg.guideText, $("start-ask"));
      $("choose-chat").setAttribute("aria-label", "Chat mode: type your questions");
      $("choose-voice").setAttribute("aria-label", "Voice mode: talk with " + COPY.agent);
      $("choose-chat-icon").innerHTML = iconImg("chat") || svgChat(true, "chatDots-" + uid);
      $("choose-voice-icon").innerHTML = iconImg("voice") || svgVoice(false, true);
      $("mode-chat").innerHTML = iconImg("chat") || svgChat(false);
      $("mode-voice").innerHTML = iconImg("voice") ? iconImg("voice") + '<svg class="slash-svg" viewBox="4 3 60 56" aria-hidden="true">' + svgSlashLines() + "</svg>" : svgVoice(true, false);
      $("dictate-btn").innerHTML = iconImg("microphone") || SVG_MIC;
      function lockChoice(btn, label) {
        // Dashboard preview of a mode the plan does not include: still visible, blurred, inert, with an upgrade hint.
        btn.disabled = true;
        btn.classList.add("plan-locked");
        btn.setAttribute("aria-label", label + " is not included in your plan. Upgrade to unlock.");
        btn.title = "Not included in your plan. Upgrade to unlock.";
        if (!btn.querySelector(".lock-note")) btn.insertAdjacentHTML("beforeend", '<span class="lock-note">\uD83D\uDD12 Upgrade to unlock</span>');
      }
      if (!cfg.chatEnabled) {
        // Plan without chat: hide the chat controls. (The server refuses typed messages for such a plan as well.)
        if (cfg.lockedFeatures.chat) lockChoice($("choose-chat"), "Chat");
        else $("choose-chat").style.display = "none";
        $("mode-chat").style.display = "none";
        $("input-area") && ($("input-area").style.display = "none");
      }
      if (!cfg.voiceEnabled) {
        // Plan without voice: hide every voice control, leaving Chat (or show it locked in the dashboard preview).
        if (cfg.lockedFeatures.voice) lockChoice($("choose-voice"), "Voice");
        else $("choose-voice").style.display = "none";
        $("mode-voice").parentNode.style.display = "none";
        $("dictate-btn").style.display = "none";
      }
      if (cfg.unavailable) showUnavailable();
      $("send-btn").innerHTML = iconImg("send") || SVG_SEND;
      $("contact-title").textContent = "Share an email address or phone number so " + (cfg.contactTeam || cfg.subtitle || "our team") + " can follow up.";
      var frame = $("frame");
      if (!inline) {
        frame.classList.toggle("left", cfg.position === "left");
        frame.classList.toggle("right", cfg.position !== "left");
        renderLauncher();
      }
      var greet = $("messages").querySelector(".msg.greeting .bubble");
      if (greet) renderGreetingInto(greet);
      updatePausedUI();
    }
    // The launcher is the client's brand badge, animated (LauncherBadge). It is rebuilt only when what it shows changes.
    var badge = null, badgeKey = "";
    function renderLauncher() {
      var area = $("launch-area");
      if (!area) return;
      var key = [cfg.logoBgColor, cfg.logoColor, cfg.logoUrl, cfg.position, COPY.agent, cfg.popupText, cfg.launcherBg, cfg.logoTint].join("|");
      if (!badge || key !== badgeKey) {
        if (badge) badge.destroy();
        badgeKey = key;
        badge = LauncherBadge.create(badgeOptions(cfg, {
          root: shadow, parent: area, storageKey: "closer_bubble_" + opts.key,
          onToggle: function () { setOpen(!isOpen); }, onOpen: function () { setOpen(true); },
        }));
      }
      badge.setOpen(isOpen);
      badge.button.setAttribute("aria-label", (isOpen ? "Close " : "Chat with ") + COPY.agent);
      badge.button.title = isOpen ? "Close chat" : "Chat with " + COPY.agent;
    }

    /* ---------------------------------------------------------------- transport (the existing /api/widget endpoints) */
    function apiError(response, body, fallback) {
      var e = new Error((body && typeof body.error === "string" && body.error) || fallback);
      e.status = response.status;
      e.code = body && body.code;
      e.title = body && typeof body.title === "string" ? body.title : "";
      return e;
    }
    function historyForServer(list) {
      return list.slice(-20).map(function (m) { return { role: m.role, content: String(m.content).slice(0, 1000) }; });
    }
    var STREAMING = typeof ReadableStream === "function" && typeof TextDecoder === "function" && typeof Response === "function" && "body" in Response.prototype && typeof atob === "function";
    var Transport = {
      // One conversational turn. input: { text } or { audio: Blob }. mode 'text' is silent (no TTS); 'voice' is spoken.
      turn: function (history, input, turnMode) {
        var form = new FormData();
        if (input.text) form.append("text", input.text);
        if (input.audio) form.append("audio", input.audio, input.audio.type.indexOf("mp4") >= 0 ? "speech.m4a" : "speech.webm");
        form.append("history", JSON.stringify(historyForServer(history)));
        form.append("mode", turnMode === "voice" ? "voice" : "text");
        form.append("speak", turnMode === "voice" && !Player.serverVoiceDown ? "1" : "0");
        return fetch(api + "/turn", { method: "POST", body: form, credentials: CRED }).then(function (response) {
          if (!response.ok) {
            return response.json().catch(function () { return {}; }).then(function (body) { throw apiError(response, body, "Request failed (" + response.status + ")"); });
          }
          var decode = function (v) { if (!v) return ""; try { return decodeURIComponent(v); } catch (_e) { return v; } };
          var transcript = decode(response.headers.get("X-Transcript"));
          var reply = decode(response.headers.get("X-Reply"));
          var contactRequested = response.headers.get("X-Contact-Requested") === "true";
          var contactTok = response.headers.get("X-Contact-Token") || "";
          return response.blob().then(function (blob) {
            if (!reply) throw new Error("empty reply");
            return { transcript: transcript, reply: reply, contactRequested: contactRequested, contactToken: contactTok, audio: blob && blob.size > 200 ? blob : null };
          });
        });
      },
      // A voice turn that streams: sentences (text and audio) arrive while the model is still writing, so speech starts almost at once.
      // Returns a queue the Player drains; `ready` settles when the visitor's words are known (or the request failed).
      turnStream: function (history, input) {
        var form = new FormData();
        if (input.text) form.append("text", input.text);
        if (input.audio) form.append("audio", input.audio, input.audio.type.indexOf("mp4") >= 0 ? "speech.m4a" : "speech.webm");
        form.append("history", JSON.stringify(historyForServer(history)));
        form.append("mode", "voice");
        form.append("speak", Player.serverVoiceDown ? "0" : "1");   // server voice already failed on this visit: don't wait for it again
        var ctrl = typeof AbortController === "function" ? new AbortController() : null;
        var q = { items: [], waiting: null, finished: false, cancelled: false, error: null, reply: "", contact: false, voice: "server", voiceNote: "", transcript: "", onSpeak: null };
        var wake = function () { var w = q.waiting; q.waiting = null; if (w) w(); };
        q.next = function () {
          return new Promise(function (resolve) {
            (function check() {
              if (q.items.length) return resolve(q.items.shift());
              if (q.finished || q.cancelled) return resolve(null);
              q.waiting = check;
            })();
          });
        };
        q.abort = function () { q.cancelled = true; q.items = []; if (ctrl) { try { ctrl.abort(); } catch (_e) { /* ignore */ } } wake(); };
        var settled = false, resolveReady, rejectReady;
        q.ready = new Promise(function (res, rej) { resolveReady = res; rejectReady = rej; });
        var fail = function (e) { if (!settled) { settled = true; rejectReady(e); } else { q.error = e; } q.finished = true; wake(); };
        var toBlob = function (b64, mime) {
          var bin = atob(b64), bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return new Blob([bytes], { type: mime || "audio/mpeg" });
        };
        var onEvent = function (ev) {
          if (ev.t === "transcript") { q.transcript = ev.text || ""; if (!settled) { settled = true; resolveReady(q); } }
          else if (ev.t === "sentence") { q.items.push({ text: ev.text || "", blob: ev.audio ? toBlob(ev.audio, ev.mime) : null }); wake(); }
          else if (ev.t === "done") { q.reply = ev.reply || ""; q.contact = ev.contact === true; q.contactToken = ev.contactToken || ""; q.voice = ev.voice; q.voiceNote = ev.voiceNote || ""; q.finished = true; if (!settled) { settled = true; resolveReady(q); } wake(); }
          else if (ev.t === "error") { var e = new Error(ev.message || "Request failed"); e.status = ev.status; e.code = ev.code; fail(e); }
        };
        fetch(api + "/turn?stream=1", { method: "POST", body: form, credentials: CRED, signal: ctrl ? ctrl.signal : undefined }).then(function (response) {
          if (!response.ok) {
            return response.json().catch(function () { return {}; }).then(function (body) { throw apiError(response, body, "Request failed (" + response.status + ")"); });
          }
          var reader = response.body.getReader(), dec = new TextDecoder(), buf = "";
          var pump = function () {
            return reader.read().then(function (r) {
              if (r.done) { if (buf.trim()) { try { onEvent(JSON.parse(buf)); } catch (_e) { /* ignore */ } } if (!q.finished) { q.finished = true; if (!settled) fail(new Error("The reply ended early.")); else wake(); } return; }
              buf += dec.decode(r.value, { stream: true });
              var nl;
              while ((nl = buf.indexOf("\n")) !== -1) {
                var line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
                if (line) { try { onEvent(JSON.parse(line)); } catch (_e) { /* ignore a broken line */ } }
              }
              return pump();
            });
          };
          return pump();
        }).catch(function (e) { if (q.cancelled) { q.finished = true; wake(); return; } fail(e); });
        return q;
      },
      // One of the client's fixed phrases in the configured voice, or null (the browser's built-in voice takes over).
      speakPhrase: function (phrase) {
        if ((cfg && cfg.serverVoice === false) || Player.audioBroken) return Promise.resolve(null);   // free setup / audio not working: the browser voice speaks it at once
        var ctl = window.AbortController ? new AbortController() : null;
        var tmo = setTimeout(function () { if (ctl) ctl.abort(); }, 2500);             // a slow voice service never holds up the browser voice for long
        return fetch(api + "/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phrase: phrase }), credentials: CRED, signal: ctl ? ctl.signal : undefined })
          .then(function (r) { return r.ok ? r.blob() : null; })
          .catch(function () { return null; })
          .then(function (b) { clearTimeout(tmo); if (!b) Player.serverVoiceDown = true; return b; });
      },
      submitLead: function (history, email, phone) {
        return fetch(api + "/lead", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visitorId: visitorId, email: email, phone: phone, history: historyForServer(history).slice(-12), contactToken: contactToken }),
          credentials: CRED,
        }).catch(function () { throw new Error("We could not reach the server. Please check your connection and try again."); }).then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (body) {
            if (!response.ok || body.ok !== true) throw apiError(response, body, "We could not log your request. Please try again.");
            return body;
          });
        });
      },
      event: function (type) {
        if (preview) return;
        fetch(api + "/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: type, visitorId: visitorId }), credentials: "omit", keepalive: true }).catch(function () {});
      },
    };
    function noteFirstMessage() {
      if (firstMessageTracked) return;
      firstMessageTracked = true;
      Transport.event("first_message");
    }

    /* ---------------------------------------------------------------- text + messages (chat transcript) */
    // Bold + linkify on escaped text, so it is safe to inject as innerHTML.
    function renderText(text) {
      var escaped = escapeHtml(text).replace(/\n/g, "<br>");
      var bolded = escaped.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      return bolded.replace(/(https?:\/\/[^\s<]+?)([.,;:!?)]*)(?=\s|<br>|$)/g, function (_m, url, trail) {
        return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + "</a>" + trail;
      });
    }
    function scrollToBottom() { var m = $("messages"); m.scrollTop = m.scrollHeight; }
    // If the logo image cannot load, show the fallback copy instead (once).
    function withFallback(img) {
      var fb = cfg && cfg.logoFallbackUrl;
      if (!img || !fb) return;
      img.addEventListener("error", function once() { img.removeEventListener("error", once); if (img.src !== fb) img.src = fb; });
    }
    // With a plain (transparent) logo, the assistant's avatar is that logo, with no circle behind it.
    function plainAvatar(el) {
      var url = cfg && cfg.logoPlain ? safeUrl(cfg.logoUrl) : "";
      if (!url || !el) return;
      el.textContent = ""; el.classList.add("plain");
      var im = document.createElement("img"); im.src = url; im.alt = ""; withFallback(im); el.appendChild(im);
    }
    function makeMsg(role) {
      var wrapper = document.createElement("div");
      wrapper.className = "msg " + role;
      var avatarEl = document.createElement("div");
      avatarEl.className = "msg-avatar";
      avatarEl.setAttribute("aria-hidden", "true");
      avatarEl.textContent = role === "assistant" ? (COPY.agent.trim().charAt(0) || "A").toUpperCase() : "You";
      if (role === "assistant") plainAvatar(avatarEl);
      var bubble = document.createElement("div");
      bubble.className = "bubble";
      wrapper.appendChild(avatarEl);
      wrapper.appendChild(bubble);
      $("messages").appendChild(wrapper);
      scrollToBottom();
      return { wrapper: wrapper, bubble: bubble };
    }
    // Greeting: dashboard rich text. Plain text with a blank line reads as a bold opening + a normal follow-up.
    function renderGreetingInto(bubble) {
      bubble.textContent = "";
      bubble.parentElement.querySelector(".msg-avatar").textContent = (COPY.agent.trim().charAt(0) || "A").toUpperCase();
      plainAvatar(bubble.parentElement.querySelector(".msg-avatar"));
      var g = COPY.greetingHtml;
      if (!/<[a-z][\s\S]*>/i.test(g) && /\n\s*\n/.test(g)) {
        var parts = g.split(/\n\s*\n/);
        var strong = document.createElement("strong");
        strong.textContent = parts.shift().trim();
        bubble.appendChild(strong);
        bubble.appendChild(document.createElement("br"));
        bubble.appendChild(document.createElement("br"));
        bubble.appendChild(document.createTextNode(parts.join("\n\n").trim()));
        bubble.style.whiteSpace = "pre-wrap";
      } else {
        sanitizeInto(g.replace(/\n/g, "<br>"), bubble);
      }
    }
    var endEl = null;
    function addEndNotice() {
      removeEndNotice();
      endEl = document.createElement("div");
      endEl.className = "chat-end";
      endEl.setAttribute("role", "status");
      endEl.textContent = "This conversation has ended. To keep talking, just send another message.";
      $("messages").appendChild(endEl);
      scrollToBottom();
    }
    function removeEndNotice() { if (endEl && endEl.parentNode) endEl.parentNode.removeChild(endEl); endEl = null; }
    // The visitor wrote again after the chat ended: it simply carries on (and a new request can be taken).
    function resumeChat() { if (!chatEnded) return; chatEnded = false; leadSubmitted = false; removeEndNotice(); touchSession(); }
    function restoreTranscript() {
      conversationHistory.forEach(function (m) { addMessage(m.role === "user" ? "user" : "assistant", m.content); });
      if (chatEnded) addEndNotice();
    }
    function addGreeting() {
      var m = makeMsg("assistant");
      m.wrapper.classList.add("greeting");
      renderGreetingInto(m.bubble);
    }
    function addMessage(role, content) {
      var m = makeMsg(role);
      m.bubble.innerHTML = renderText(content);
      scrollToBottom();
      return m.bubble;
    }
    // Reveals a reply in small, unevenly paced word-bursts (display-only; the full text is already here).
    function addAssistantMessageAnimated(content, onDone) {
      var m = makeMsg("assistant");
      var bubble = m.bubble;
      var tokens = content.split(/(\s+)/);
      var i = 0, shown = "";
      function step() {
        if (destroyed) return;
        if (i >= tokens.length) { bubble.innerHTML = renderText(content); scrollToBottom(); if (onDone) onDone(); return; }
        var burst = 1 + Math.floor(Math.random() * 3);
        for (var n = 0; n < burst && i < tokens.length; n++, i++) shown += tokens[i];
        bubble.innerHTML = renderText(shown);
        scrollToBottom();
        var lastChar = shown.trimEnd().slice(-1);
        var delay = 35 + Math.random() * 55;
        if (/[.!?]/.test(lastChar)) delay += 220 + Math.random() * 180;
        else if (/[,;:]/.test(lastChar)) delay += 90 + Math.random() * 70;
        setTimeout(step, delay);
      }
      step();
    }
    function showTyping() {
      var m = makeMsg("assistant");
      m.wrapper.classList.add("typing");
      m.wrapper.id = "typing-indicator";
      m.wrapper.setAttribute("role", "status");
      m.wrapper.setAttribute("aria-label", COPY.agent + " is thinking");
      m.bubble.innerHTML = '<div class="dot"></div><div class="dot"></div><div class="dot"></div>';
    }
    function hideTyping() { var el = $("typing-indicator"); if (el) el.remove(); }
    function showError(message, lastUserText) {
      var messages = $("messages");
      var last = messages.lastElementChild;
      if (!lastUserText && last && last.classList.contains("error-msg") && last.textContent.trim() === message.trim()) return;
      var errEl = document.createElement("div");
      errEl.className = "error-msg";
      errEl.setAttribute("role", "alert");
      errEl.textContent = message + " ";
      if (lastUserText) {
        var retry = document.createElement("button");
        retry.className = "retry-btn";
        retry.type = "button";
        retry.textContent = "Try again";
        retry.onclick = function () { errEl.remove(); sendMessage(lastUserText); };
        errEl.appendChild(retry);
      }
      messages.appendChild(errEl);
      scrollToBottom();
    }

    /* ---------------------------------------------------------------- chat input */
    function autoResize(el) {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 120) + "px";
      updateSendButtonPulse();
    }
    // The send arrow pulses whenever there is text ready to go (typed or dictated), and rests while a reply is on its way.
    function updateSendButtonPulse() {
      var hasText = $("input").value.trim().length > 0;
      $("send-btn").classList.toggle("pulsing", hasText && !isLoading);
    }
    function handleKey(e) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendMessage(); }
    }

    /* ---------------------------------------------------------------- dictation (chat mode: the mic inside the input field) */
    var TAP_MS = 350;               // a press shorter than this latches dictation on; longer = hold-to-talk
    var drec = null, dActive = false, dLatched = false, dPressAt = 0, dCancelled = false, dPre = "", dSession = "", dInterim = "";
    function recLang() { return cfg.language || document.documentElement.lang || navigator.language || "en-US"; }

    function ensureMicrophoneAccess() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.resolve({ granted: true });
      var check = navigator.permissions && navigator.permissions.query
        ? navigator.permissions.query({ name: "microphone" }).then(function (s) { return s.state; }).catch(function () { return "unknown"; })
        : Promise.resolve("unknown");
      return check.then(function (state) {
        if (state === "denied") return { granted: false, blocked: true };
        return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
          stream.getTracks().forEach(function (t) { t.stop(); });   // only needed to surface the permission prompt
          return { granted: true };
        }).catch(function (err) {
          return { granted: false, blocked: !!err && (err.name === "NotAllowedError" || err.name === "SecurityError") };
        });
      });
    }
    function updateDictVisual() {
      var b = $("dictate-btn");
      b.classList.toggle("recording", dActive);
      b.setAttribute("aria-pressed", String(dActive));
    }
    function renderDictation() {
      var input = $("input");
      input.value = [dPre, dSession, dInterim].filter(Boolean).join(" ");
      autoResize(input);
      input.selectionStart = input.selectionEnd = input.value.length;
    }
    function dictStart(latched) {
      if (!SpeechRecognition) { showError(COPY.voiceUnsupported); return; }
      dCancelled = false; dActive = true; dLatched = !!latched; updateDictVisual();
      ensureMicrophoneAccess().then(function (access) {
        if (!dActive) return;                                   // released/cancelled while the permission prompt was up
        if (!access.granted) {
          dActive = false; dLatched = false; updateDictVisual();
          showError(access.blocked ? "Microphone access is blocked for this site. Please allow it in your browser settings, then try again."
            : "We could not access your microphone. Please check that one is connected and try again.");
          return;
        }
        var rec = new SpeechRecognition();
        drec = rec;
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = recLang();
        dPre = $("input").value.trim(); dSession = ""; dInterim = "";
        rec.onresult = function (event) {
          if (dCancelled || drec !== rec) return;
          var fin = "", interim = "";
          for (var i = event.resultIndex; i < event.results.length; i += 1) {
            var r = event.results[i];
            if (r.isFinal) fin += r[0].transcript; else interim += r[0].transcript;
          }
          if (fin.trim()) dSession = (dSession + " " + fin).trim();
          dInterim = interim.trim();
          renderDictation();
        };
        rec.onerror = function (event) {
          if (drec !== rec) return;
          dActive = false; dLatched = false; updateDictVisual();
          if (event.error === "not-allowed" || event.error === "service-not-allowed") showError("Microphone access is blocked for this site. Please allow it in your browser settings, then try again.");
          else if (event.error !== "aborted" && event.error !== "no-speech") showError("Voice input is unavailable. Please try again.");
        };
        rec.onend = function () {
          if (drec !== rec) return;
          drec = null; dActive = false; dLatched = false; updateDictVisual();
          if (!dCancelled) renderDictation();                   // keep a last phrase the browser never marked final
          dSession = ""; dInterim = ""; dPre = "";
          if (mode === "chat") $("input").focus();
        };
        try { rec.start(); } catch (_e) { dActive = false; dLatched = false; updateDictVisual(); }
      });
    }
    function dictStop() {
      dActive = false; dLatched = false; updateDictVisual();
      if (drec) { try { drec.stop(); } catch (_e) { /* already stopping */ } }
    }
    function dictAbort() {                                      // discard: used on send, Esc, and mode switches
      dCancelled = true; dActive = false; dLatched = false; updateDictVisual();
      var r = drec; drec = null;
      if (r) { try { r.onresult = r.onerror = r.onend = null; r.abort(); } catch (_e) { /* ignore */ } }
    }
    function dictCancel() {                                     // Esc: throw the dictation away and restore the box
      var restore = dPre;
      dictAbort();
      $("input").value = restore;
      autoResize($("input"));
    }
    function dictPress(e) {
      e.preventDefault();                                       // also suppresses the synthetic mouse event after touch
      if (dActive && dLatched) { dictStop(); return; }
      if (dActive || isLoading || awaitingContact) return;
      dPressAt = Date.now();
      dictStart(false);
    }
    function dictRelease(e) {
      e.preventDefault();
      if (!dActive || dLatched) return;
      if (Date.now() - dPressAt < TAP_MS) { dLatched = true; return; }   // quick tap: keep listening until the next click/tap
      dictStop();                                                         // a real hold: release ends it
    }

    /* ---------------------------------------------------------------- contact form (shared by both modes) */
    function hideContactForm() {
      var form = $("contact-form");
      form.classList.remove("active");
      $("contact-error").classList.remove("visible");
      $("contact-email").value = "";
      $("contact-phone").value = "";
      $("voice-slot").classList.remove("open");
      if (form.parentElement !== $("input-area")) $("input-area").insertBefore(form, $("footer-note")); // home is the chat input area
      $("input-row").style.display = "";
    }
    function showContactForm() {
      var form = $("contact-form");
      if (mode === "voice") {
        $("voice-slot-inner").appendChild(form);                 // slides up over the visualizer
        form.classList.add("active");
        $("voice-slot").classList.add("open");
      } else {
        dictAbort();
        $("input-row").style.display = "none";
        form.classList.add("active");
        $("contact-email").focus();
      }
    }
    function showContactError(message) {
      var el = $("contact-error");
      el.textContent = message;
      el.classList.add("visible");
    }
    function dismissContactForm() {
      if (isLoading || leadSubmitted) return;
      hideContactForm();
      awaitingContact = false;
      if (mode === "voice") {
        conversationHistory.push({ role: "assistant", content: COPY.voiceDeclined });
        addMessage("assistant", COPY.voiceDeclined);
        Voice.afterDismiss();
      } else {
        addMessage("assistant", COPY.declined);
        conversationHistory.push({ role: "assistant", content: COPY.declined });
        $("input").focus();
      }
    }
    function submitContact(event) {
      event.preventDefault();
      if (isLoading || leadSubmitted) return;
      var email = $("contact-email").value.trim();
      var phone = $("contact-phone").value.trim();
      if (!email && !phone) return showContactError("Please provide an email address or phone number.");
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showContactError("Please check the email address.");
      $("contact-error").classList.remove("visible");
      var userContact = [email && "Email: " + email, phone && "Phone: " + phone].filter(Boolean).join("\n");
      var userBubble = addMessage("user", userContact);
      conversationHistory.push({ role: "user", content: userContact });
      isLoading = true;
      $("contact-submit").disabled = true;
      if (mode === "chat") showTyping();
      Transport.submitLead(conversationHistory, email, phone).then(function () {
        hideTyping();
        addMessage("assistant", COPY.confirmation);
        conversationHistory.push({ role: "assistant", content: COPY.confirmation });
        awaitingContact = false;
        leadSubmitted = true;
        chatEnded = true;
        touchSession();
        addEndNotice();
        // (the server already records the submission when the lead is saved)
        if (mode === "voice") { hideContactForm(); Voice.afterLead(); }
        else $("contact-form").style.display = "none";
      }).catch(function (err) {
        hideTyping();
        conversationHistory.pop();
        if (userBubble && userBubble.parentElement) userBubble.parentElement.remove();
        showContactError((err && err.message) || "We could not log your request. Please try again.");
      }).then(function () {
        isLoading = false;
        $("contact-submit").disabled = leadSubmitted;
        updateSendButtonPulse();
      });
    }

    /* ---------------------------------------------------------------- sending a typed message (chat mode; silent) */
    function sendMessage(prefillText) {
      if (isLoading) return;
      resumeChat();
      var input = $("input");
      var text = (prefillText != null ? prefillText : input.value).trim();
      if (!text) return;
      dictAbort();                                              // the text is taken; don't let a live mic refill the box
      if (prefillText == null) { input.value = ""; input.style.height = "auto"; }
      var prior = conversationHistory.slice();
      addMessage("user", text);
      conversationHistory.push({ role: "user", content: text });
      noteFirstMessage();
      isLoading = true;
      $("send-btn").disabled = true;
      updateSendButtonPulse();
      showTyping();
      Transport.turn(prior, { text: text }, "text").then(function (res) {
        hideTyping();
        conversationHistory.push({ role: "assistant", content: res.reply });
        addAssistantMessageAnimated(res.reply, function () {
          // Deferred until the reply has finished animating in, so the form never appears mid-sentence.
          awaitingContact = res.contactRequested; if (res.contactToken) contactToken = res.contactToken;
          if (awaitingContact && mode === "chat") showContactForm();
        });
      }).catch(function (err) {
        hideTyping();
        conversationHistory.pop();
        if (err && err.code === "quota_exceeded") { closeForLimit(err.title, err.message); return; }
        showError((err && err.status && err.message) || "Something went wrong reaching " + COPY.agent + ".", text);
      }).then(function () {
        isLoading = false;
        $("send-btn").disabled = false;
        updateSendButtonPulse();
        if (mode === "chat" && isOpen) $("input").focus();
      });
    }

    /* ==================================================================================
       VOICE MODE
       ================================================================================== */
    /* ---- audio plumbing + the visualizer's "ears" ----
       The visualizer reacts to whatever signal it is handed, with a fixed internal sensitivity, and real voices are quiet
       in signal terms. So the widget LEVELS the signal FOR THE VISUALIZER ONLY (what the visitor hears is untouched): an
       auto-level stage lifts quiet voices toward a target, with a noise gate and a floor so room noise is not lifted into motion. */
    function knob(name, parse) { var v = knobs[name]; return v == null || v === "" ? NaN : parse(v); }
    var LVL = { target: knob("target", parseFloat) || 0.165, floor: 0.03, maxGain: 8, gate: 0.006, user: knob("gain", parseFloat) || 1, float: knob("float", parseFloat) || 1.5 };
    // End of turn: how long to wait after the visitor goes quiet depends on what they have said so far (see turnWait).
    var TURN = { base: knob("silence", function (v) { return parseInt(v, 10); }) || 1300, quick: 0.58, hanging: 1.8, hardCap: 4500 };
    // Talking over the agent. barge="off" disables, a number >1 makes it harder to trigger (loud speakers).
    var BARGE = { off: knobs.barge === "off", sens: knob("barge", parseFloat) || 1, merge: knob("merge", function (v) { return parseInt(v, 10); }) || 7000 };
    var micStream = null;
    var actx = null, tapDest = null, agentSrc = null, micSrc = null, outGain = null, levelTimer = 0;
    var amb = { osc: null, gain: null };   // a very quiet, slowly swelling signal for the visualizer only (see levelTick)
    var agentAudio = $("agent-audio");
    var SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";
    var taps = {   // the two things the visualizer can listen to. pre = measures the raw signal; gain = leveled output to the visualizer
      speak: { pre: null, gain: null, env: 0, rms: 0, g: 1, open: true },
      mic: { pre: null, gain: null, env: 0, rms: 0, g: 1, open: false, voiceAt: 0, noise: 0.004, base: 0 },
    };
    var tbuf = new Uint8Array(512);

    function ensureAudioGraph() {
      if (!actx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          try {
            actx = new AC();
            tapDest = actx.createMediaStreamDestination();
            ["speak", "mic"].forEach(function (k) {
              var t = taps[k];
              t.pre = actx.createAnalyser(); t.pre.fftSize = 512;
              t.gain = actx.createGain(); t.gain.gain.value = k === "mic" ? 0 : 1;
              t.pre.connect(t.gain); t.gain.connect(tapDest);
            });
            agentSrc = actx.createMediaElementSource(agentAudio);
            outGain = actx.createGain();                        // what the visitor hears: untouched (only lets us fade out when interrupted)
            agentSrc.connect(outGain); outGain.connect(actx.destination);
            agentSrc.connect(taps.speak.pre);                   // what the visualizer hears: leveled
            amb.osc = actx.createOscillator(); amb.osc.frequency.value = 220;
            amb.gain = actx.createGain(); amb.gain.gain.value = 0;
            amb.osc.connect(amb.gain); amb.gain.connect(tapDest); amb.osc.start();   // visualizer only, never the speakers
          } catch (_e) { actx = null; tapDest = null; taps.speak.pre = taps.mic.pre = null; }
        }
      }
      if (actx && actx.state === "suspended") actx.resume();
    }
    function levelTick() {
      // With a client's own animation script the stage works as it does in that client's standalone widget: a quieter mic gate that
      // follows the room's steady level, the script's own microphone gain and "visitor is talking" sensitivity (read from its
      // getParams), a talking signal passed to its setVoice, and an ambient swell that steps aside while the visitor speaks.
      // Only for a script that declares its own tuning (getParams returns something, as Palmer's does): a script without any (O'Keefe's)
      // was made for the standard stage and gets exactly the standard one, so it reacts as smoothly and slowly as the standard animation.
      var pal = !!(viz && viz.custom && viz.getParams && Object.keys(viz.getParams() || {}).length);
      ["speak", "mic"].forEach(function (k) {
        var p = taps[k];
        if (!p.pre) return;
        p.pre.getByteTimeDomainData(tbuf);
        var s = 0;
        for (var i = 0; i < tbuf.length; i++) { var d = (tbuf[i] - 128) / 128; s += d * d; }
        p.rms = Math.sqrt(s / tbuf.length);
        if (k === "mic") {                                      // is the visitor sounding RIGHT NOW? (the transcript lags the voice)
          var thr = Math.max(0.012, p.noise * 3);
          if (p.rms > thr) p.voiceAt = Date.now(); else p.noise = p.noise * 0.97 + p.rms * 0.03;   // learn the room's noise only while quiet
          p.base = p.rms < p.base ? p.base * 0.8 + p.rms * 0.2 : p.base + (p.rms - p.base) * 0.004;   // the room's steady level
        }
        if (p.rms > (pal && k === "mic" ? Math.max(0.003, p.base * 2.2) : LVL.gate)) p.env = p.rms > p.env ? p.env * 0.35 + p.rms * 0.65 : p.env * 0.96 + p.rms * 0.04;   // quick up, slow down
        else p.env *= 0.995;
        var boost = 1;
        if (pal && k === "mic") {
          // Is the visitor talking? Judged against the room's own steady level, not an absolute level, so a noisy room needs no high threshold.
          var vp = viz.getParams ? viz.getParams() : {}, sense = Math.max(0.3, vp.youSense || 1), now = Date.now();
          // measured in floating point: the byte reading bottoms out at one 8-bit step, so it cannot tell a quiet room from a quiet voice
          var fb = p.fbuf || (p.fbuf = new Float32Array(p.pre.fftSize)); p.pre.getFloatTimeDomainData(fb);
          var fs = 0; for (var q = 0; q < fb.length; q++) fs += fb[q] * fb[q];
          p.frms = Math.sqrt(fs / fb.length); p.fbase = p.fbase || 0;
          p.fbase = p.frms < p.fbase ? p.fbase * 0.8 + p.frms * 0.2 : p.fbase + (p.frms - p.fbase) * 0.004;
          var present = p.open && p.frms > Math.max(0.004, p.fbase * 2.2) / sense;
          if (present) { p.hotAt = now; p.va = Math.min(1, (p.va || 0) + 0.5); }                     // quick to engage...
          else if (now - (p.hotAt || 0) > 250) p.va = Math.max(0, (p.va || 0) - 0.1);               // ...and holds a moment through the gaps between words
          if (!p.open) p.va = 0;
          if (viz.setVoice) viz.setVoice(p.va);
          if (present || now - (p.hotAt || 0) < 450) boost = Math.max(1, vp.micBoost || 1);         // lift quiet voices further, only while a voice is really there
        }
        p.g = Math.min(LVL.maxGain * boost, Math.max(1, LVL.target / Math.max(p.env, LVL.floor / boost))) * LVL.user;
        p.gain.gain.setTargetAtTime(p.open ? p.g : 0, actx.currentTime, 0.05);
      });
      // Passive engagement: while thinking, or while the visitor is listened to, the visualizer gets a gentle swell.
      if (amb.gain) {
        var t = performance.now() / 1000, W = Math.PI * 2, tg = 0;
        if (!Voice.paused && Voice.state === "thinking") tg = 0.20 + 0.18 * (0.5 + 0.5 * Math.sin(t * W * 0.42)) + 0.05 * Math.sin(t * W * 0.9 + 1);
        else if (!Voice.paused && Voice.state === "listening") tg = 0.11 + 0.12 * (0.5 + 0.5 * Math.sin(t * W * 0.31)) + 0.04 * Math.sin(t * W * 0.13 + 2);
        amb.gain.gain.setTargetAtTime(Math.min(0.6, (tg * LVL.float / 7) / 0.7071) * (pal ? 1 - (taps.mic.va || 0) : 1), actx.currentTime, 0.08);
      }
    }
    // the browser's built-in voice can't be tapped, so it is represented by a speech-shaped envelope
    var fake = { osc: null, env: null, timer: 0, t0: 0, boundary: 0 };
    function fakeVoiceStart() {
      if (!actx || !taps.speak.pre || fake.osc) return;
      fake.osc = actx.createOscillator(); fake.osc.frequency.value = 170;
      fake.env = actx.createGain(); fake.env.gain.value = 0;
      fake.osc.connect(fake.env); fake.env.connect(taps.speak.pre);
      fake.osc.start(); fake.t0 = performance.now(); fake.boundary = 0;
      fake.timer = setInterval(function () {
        var t = (performance.now() - fake.t0) / 1000;
        var phrase = Math.sin(t * 3.1) > -0.35 ? 1 : 0.15;
        var syll = 0.35 + 0.65 * Math.abs(Math.sin(t * 13.5) * Math.sin(t * 5.3 + 1));
        fake.env.gain.setTargetAtTime(Math.min(0.2, 0.06 * phrase * syll + 0.12 * fake.boundary), actx.currentTime, 0.02);
        fake.boundary *= 0.86;
      }, 50);
    }
    function fakeVoiceStop() {
      clearInterval(fake.timer);
      try { if (fake.osc) fake.osc.stop(); } catch (_e) { /* ignore */ }
      try { if (fake.osc) fake.osc.disconnect(); if (fake.env) fake.env.disconnect(); } catch (_e) { /* ignore */ }
      fake.osc = fake.env = null;
    }
    // Safari only lets a page start audio from a gesture: this runs inside the click that opens Voice mode.
    function unlockAudio() {
      try {
        if ("speechSynthesis" in window) {                      // the browser's own voice is also locked until a gesture on iOS / Safari
          speechSynthesis.getVoices();
          var warm = new SpeechSynthesisUtterance(" "); warm.volume = 0; speechSynthesis.speak(warm);
        }
      } catch (_e) { /* ignore */ }
      try {
        agentAudio.src = SILENT_WAV;
        var p = agentAudio.play();
        if (p && p.then) p.then(function () { if (agentAudio.src === SILENT_WAV) agentAudio.pause(); }).catch(function () {});
      } catch (_e) { /* ignore */ }
    }
    function primeAudioSystem() {
      ensureAudioGraph();
      unlockAudio();
      if (!levelTimer && actx) levelTimer = setInterval(levelTick, 50);
      try { var v = ensureViz(); if (tapDest) { v.attachStream(tapDest.stream); v.detachAudio(); } } catch (_e) { /* simulated motion */ }
    }
    function acquireMic() {
      if (micStream) return Promise.resolve({ ok: true });
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.resolve({ ok: !!SpeechRecognition });
      return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then(function (stream) {
        micStream = stream;
        if (actx && taps.mic.pre) { micSrc = actx.createMediaStreamSource(micStream); micSrc.connect(taps.mic.pre); }
        return { ok: true };
      }).catch(function (err) {
        return { ok: false, blocked: !!err && (err.name === "NotAllowedError" || err.name === "SecurityError") };
      });
    }
    function releaseMic() {
      if (micSrc) { try { micSrc.disconnect(); } catch (_e) { /* ignore */ } micSrc = null; }
      if (micStream) { micStream.getTracks().forEach(function (t) { t.stop(); }); micStream = null; }
    }

    /* ---- text prepared for the ear (markdown, links and money figures made speakable) ---- */
    function speechText(text) {
      var s = String(text).replace(/\r/g, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/https?:\/\/\S+/gi, "").replace(/www\.\S+/gi, "")
        .replace(/^\s{0,3}#{1,6}\s*/gm, "")
        .replace(/(\*\*|__|`|\*)/g, "")
        .replace(/^\s*(?:[-\u2022]|\d{1,2}[.)])\s+/gm, "")
        .replace(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?/g, function (_m, a, c) {
          var n = parseInt(a.replace(/,/g, ""), 10);
          var cents = c ? parseInt(c, 10) : 0;
          if (!cents && n >= 1e6 && n % 1e6 === 0) return (n / 1e6) + " million dollars";
          if (!cents && n >= 1000 && n % 1000 === 0) return (n / 1000) + " thousand dollars";
          return n + (n === 1 ? " dollar" : " dollars") + (cents ? " and " + cents + " cents" : "");
        })
        .replace(/\be\.g\.,?/gi, "for example,").replace(/\bi\.e\.,?/gi, "that is,")
        .replace(/&/g, " and ").replace(/[\u2014\u2013]/g, ", ");
      s = s.split("\n").map(function (l) { return l.trim().replace(/[ \t]+/g, " "); }).filter(Boolean).map(function (l) { return /[.!?:;]$/.test(l) ? l : l + "."; }).join(" ");
      return s.replace(/\s+([,.;:!?])/g, "$1").replace(/\s+/g, " ").trim().slice(0, 1200);
    }

    /* ---- has the visitor finished? A judgement from the words so far (the transcript has no punctuation) ---- */
    var QUICK = /^(yes|no|yeah|yep|nope|okay|ok|sure|thanks|thank you|correct|right|exactly|please|go ahead|that's right|that is right|i do|i don't|not really|no thanks|yes please|no thank you|sounds good|that works|i think so|i guess so)\W*$/i;
    var HANGING = {};
    ("and but or because if which who when while with for to of in on at the a an my our your their his her is are was were be been am can could will would should does did has had not also " +
      "then like um uh uhm er erm well maybe into as than plus i i'm i've i'd i'll we we're they whether kind sort actually basically probably by through during between some any each every another such both either neither")
      .split(" ").forEach(function (w) { HANGING[w] = true; });
    function turnWait(text) {
      var t = (text || "").trim();
      var words = t.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return { ms: TURN.base, why: "no words yet" };
      var last = words[words.length - 1].replace(/[^a-z']/g, "");
      if (QUICK.test(t)) return { ms: Math.round(TURN.base * TURN.quick), why: "short answer" };
      if (HANGING[last]) return { ms: Math.round(TURN.base * TURN.hanging), why: 'unfinished: ends with "' + last + '"' };
      return { ms: TURN.base, why: "sounds complete" };
    }
    // "I wasn't finished..." and friends: an interruption that opens like this is a continuation, whatever the timing.
    var CONT_RX = /^\s*(?:sorry|wait|hold on|hang on|hold up|one (?:second|moment|sec)|let me finish|i wasn['\u2019]?t (?:done|finished)(?: (?:speaking|talking|yet))?|i['\u2019]?m not (?:done|finished)(?: (?:speaking|talking|yet))?|i was not (?:done|finished)|as i was saying|i['\u2019]?m still (?:talking|speaking)|still talking)\b[\s,.:;!\-]*/i;
    function stripContinuation(t) { var x = String(t); for (var i = 0; i < 3 && CONT_RX.test(x); i++) x = x.replace(CONT_RX, ""); return x.trim(); }

    /* ---- the agent's voice: provider audio when available, else the browser's built-in voice, else a timed stand-in ---- */
    // The voice the browser speaks with. The client's style (female / male, an accent, or an exact name) when the free voice is on;
    // otherwise the most natural voice for the language (local, "natural" / "neural" / Google / Samantha-class voices first).
    // Kept in step with pickVoice in lib/browser-voice.ts, which is tested.
    var FEMALE_RX = /female|woman|samantha|victoria|karen|moira|tessa|fiona|veena|zira|aria|jenny|michelle|emma|ava|allison|susan|catherine|hazel|libby|sonia|natasha|neerja|heera|kalpana|raveena|google us english/i;
    var MALE_RX = /\bmale\b|\bman\b|daniel|alex|fred|oliver|david|mark|guy|ryan|james|george|thomas|aaron|arthur|rishi|ravi|prabhat|william|liam/i;
    function voiceGender(name) {
      if (/\bfemale\b/i.test(name)) return "female";
      if (/\bmale\b/i.test(name)) return "male";
      if (MALE_RX.test(name) && !FEMALE_RX.test(name)) return "male";
      if (FEMALE_RX.test(name)) return "female";
      return "";
    }
    function voiceStyle() {
      var v = String((cfg && cfg.fallbackVoice) || "").trim();
      if (!v || v === "auto") return { gender: "", lang: "", name: "" };
      var parts = v.split("|");
      if ((parts[0] === "female" || parts[0] === "male") && (!parts[1] || /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(parts[1]))) return { gender: parts[0], lang: parts[1] || "", name: "" };
      return { gender: "", lang: "", name: v };
    }
    function bestBrowserVoice(lang) {
      try {
        var voices = speechSynthesis.getVoices() || [];
        if (!voices.length) return null;
        var style = voiceStyle();
        var norm = function (l) { return String(l || "").toLowerCase().replace("_", "-"); };
        if (style.name) {
          var wanted = style.name.toLowerCase();
          for (var i = 0; i < voices.length; i++) if ((voices[i].name || "").toLowerCase() === wanted) return voices[i];
          for (var j = 0; j < voices.length; j++) if ((voices[j].name || "").toLowerCase().indexOf(wanted) !== -1) return voices[j];
        }
        var wantLang = norm(style.lang || lang || "en");
        var base = wantLang.split("-")[0];
        var scored = voices.filter(function (v) { return norm(v.lang).split("-")[0] === base; }).map(function (v) {
          var n = (v.name || "").toLowerCase(), sc = 0;
          if (/natural|neural|premium|enhanced|online/.test(n)) sc += 4;
          if (/google|samantha|ava|allison|serena|daniel|aaron|nicky|jenny|aria/.test(n)) sc += 1;
          if (norm(v.lang) === wantLang) sc += style.lang ? 6 : 2;
          var g = voiceGender(v.name || "");
          if (style.gender && g === style.gender) sc += 5;
          if (style.gender && g && g !== style.gender) sc -= 5;
          if (v["default"]) sc += 0.5;
          return { v: v, sc: sc };
        }).sort(function (a, b) { return b.sc - a.sc; });
        return scored.length ? scored[0].v : null;
      } catch (_e) { return null; }
    }
    var Player = {
      kind: null,                       // 'audio' | 'synth' | 'sim' | null
      resolveCurrent: null, simTimer: null, simRemain: 0, simStart: 0,
      audibleSince: 0,
      // source: a Blob (reply audio from /turn), { phrase } (fetch a fixed phrase), or null (browser voice)
      speak: function (text, g, turn, source) {
        var self = this;
        var getBlob = source && source.phrase ? Transport.speakPhrase(source.phrase) : Promise.resolve(source instanceof Blob ? source : null);
        return getBlob.then(function (blob) { return self.playBlob(text, blob, g, turn); }).then(function () { self.kind = null; });
      },
      // A streamed reply: plays each sentence as it arrives (provider audio, or the browser's voice for a sentence that has none).
      speakStream: function (sq, g, turn) {
        var self = this;
        self.activeStream = sq;
        var stale = function () { return sq.cancelled || g !== Voice.gen || (turn !== undefined && turn !== Voice.turnId); };
        var loop = function () {
          return sq.next().then(function (item) {
            if (!item || stale()) return;
            if (sq.onSpeak) sq.onSpeak(item.text);
            return self.playBlob(item.text, item.blob, g, turn).then(loop);
          });
        };
        return loop().then(function () { if (self.activeStream === sq) self.activeStream = null; self.kind = null; });
      },
      activeStream: null,
      audioBroken: false,
      serverVoiceDown: false,           // set when the server voice was slow or failed: later replies skip it and the browser voice speaks at once               // set when server audio failed to play on this device: the rest of the visit uses the browser voice directly
      // One piece of speech. A provider recording is played; if it cannot play (blocked or broken), or there is none, the browser's own voice speaks instead, so the agent is never silent.
      playBlob: function (text, blob, g, turn) {
        var self = this;
        var clean = speechText(text);
        var stale = function () { return g !== Voice.gen || (turn !== undefined && turn !== Voice.turnId); };
        var browserVoice = function () {
          Voice.speakSource = "voice-sim";
          self.audibleSince = Date.now();
          Voice.setState("speaking");
          if (!Voice.timing.audioStart) Voice.timing.audioStart = Date.now();
          fakeVoiceStart();
          var run = "speechSynthesis" in window ? (self.kind = "synth", self.synth(clean)) : (self.kind = "sim", self.sim(clean));
          return run.then(function () { fakeVoiceStop(); });
        };
        Voice.timing.ttsReady = Date.now();
        if (stale()) return Promise.resolve();
        return Voice.waitIfPaused(g).then(function () {
          if (stale()) return;
          if (blob && blob.size > 200 && !self.audioBroken) {
            self.kind = "audio";
            Voice.speakSource = "audio";
            self.audibleSince = Date.now();
            Voice.setState("speaking");
            return new Promise(function (resolve) {
              var url = URL.createObjectURL(blob), played = false, finished = false, wdog = 0;
              var done = function () { if (finished) return; finished = true; clearTimeout(wdog); agentAudio.onended = agentAudio.onerror = agentAudio.onplaying = null; URL.revokeObjectURL(url); self.resolveCurrent = null; resolve(); };
              // Blocked or broken audio would be silence: say the same words with the browser's voice instead.
              var fallBack = function () {
                if (finished) return;
                if (played || stale()) return done();
                self.audioBroken = true;
                finished = true; clearTimeout(wdog); try { agentAudio.pause(); } catch (_e) { /* ignore */ } agentAudio.onended = agentAudio.onerror = agentAudio.onplaying = null; URL.revokeObjectURL(url);
                browserVoice().then(resolve);
              };
              self.resolveCurrent = done;
              agentAudio.onended = done;
              agentAudio.onerror = fallBack;
              agentAudio.onplaying = function () { played = true; self.audibleSince = Date.now(); if (!Voice.timing.audioStart) Voice.timing.audioStart = Date.now(); };
              agentAudio.src = url;
              wdog = setTimeout(function () { if (!played) fallBack(); }, 2500);   // audio that hasn't started in 2.5 s: the browser voice speaks instead
              var p = agentAudio.play();
              if (p && p.catch) p.catch(fallBack);
            });
          }
          return browserVoice();
        });
      },
      synth: function (text) {
        var self = this;
        return new Promise(function (resolve) {
          var u = new SpeechSynthesisUtterance(text);
          u.lang = recLang();
          var pick = bestBrowserVoice(u.lang);
          if (pick) { u.voice = pick; if (pick.lang) u.lang = pick.lang; }
          var started = false;
          var wd = 0;
          var done = function () { clearTimeout(wd); self.resolveCurrent = null; resolve(); };
          self.resolveCurrent = done;
          wd = setTimeout(function () {                            // no voice available: fall back to a timed stand-in
            if (started || (speechSynthesis.speaking && !speechSynthesis.paused)) { wd = setTimeout(function () { if (!started) { try { speechSynthesis.cancel(); } catch (_e) { /* ignore */ } self.kind = "sim"; self.sim(text).then(done); } }, 3000); return; }
            try { speechSynthesis.cancel(); } catch (_e) { /* ignore */ }
            self.kind = "sim";
            self.sim(text).then(done);
          }, 1800);
          u.onstart = function () { started = true; clearTimeout(wd); };
          u.onboundary = function () { fake.boundary = 1; };       // every word nudges the visualizer
          u.onend = done;
          u.onerror = done;
          speechSynthesis.speak(u);
        });
      },
      sim: function (text) {
        var self = this;
        return new Promise(function (resolve) {
          self.resolveCurrent = function () { self.resolveCurrent = null; resolve(); };
          self.simRemain = Math.max(1400, text.length * 62);
          self.simStart = Date.now();
          self.simTimer = setTimeout(function () { if (self.resolveCurrent) self.resolveCurrent(); }, self.simRemain);
        });
      },
      pause: function () {
        if (this.kind === "audio") agentAudio.pause();
        else if (this.kind === "synth") { try { speechSynthesis.pause(); } catch (_e) { /* ignore */ } fakeVoiceStop(); }
        else if (this.kind === "sim") { clearTimeout(this.simTimer); this.simRemain -= Date.now() - this.simStart; fakeVoiceStop(); }
      },
      resume: function () {                                      // continues exactly where it left off
        var self = this;
        if (this.kind === "audio") { var p = agentAudio.play(); if (p && p.catch) p.catch(function () {}); }
        else if (this.kind === "synth") { try { speechSynthesis.resume(); } catch (_e) { /* ignore */ } fakeVoiceStart(); }
        else if (this.kind === "sim") { this.simStart = Date.now(); this.simTimer = setTimeout(function () { if (self.resolveCurrent) self.resolveCurrent(); }, Math.max(0, this.simRemain)); fakeVoiceStart(); }
      },
      stop: function () {
        if (this.activeStream) { var as = this.activeStream; this.activeStream = null; as.abort(); }
        clearTimeout(this.simTimer);
        if (this.kind === "audio") agentAudio.pause();
        if (this.kind === "synth") { try { speechSynthesis.cancel(); } catch (_e) { /* ignore */ } }
        var r = this.resolveCurrent;
        this.resolveCurrent = null;
        this.kind = null;
        if (r) r();
        fakeVoiceStop();
        if (outGain) outGain.gain.value = 1;
        agentAudio.onended = agentAudio.onerror = agentAudio.onplaying = null;
        agentAudio.removeAttribute("src");
        try { agentAudio.load(); } catch (_e) { /* ignore */ }
      },
      // Interrupted by the visitor: fade out over ~0.1 s instead of cutting off with a click.
      stopFade: function () {
        if (this.activeStream) { var as = this.activeStream; this.activeStream = null; as.abort(); }
        if (this.kind === "audio" && outGain && actx) {
          outGain.gain.setTargetAtTime(0, actx.currentTime, 0.025);
          var r = this.resolveCurrent;
          this.resolveCurrent = null;
          this.kind = null;
          if (r) r();
          setTimeout(function () {
            agentAudio.pause(); agentAudio.removeAttribute("src");
            try { agentAudio.load(); } catch (_e) { /* ignore */ }
            outGain.gain.value = 1;
          }, 140);
        } else this.stop();
      },
    };

    /* ---- the conversation engine: agent speaks -> visitor speaks -> thinking -> agent speaks ... (either side can be interrupted) ---- */
    function status(s) {
      return {
        starting: "Connecting\u2026", speaking: COPY.agent + " is speaking", thinking: COPY.agent + " is thinking\u2026", listening: "Listening\u2026",
        paused: "Paused \u2014 click the talking icon to resume", form: "Share your details below", done: "Request sent. This conversation has ended.",
      }[s];
    }
    var Voice = {
      gen: 0,                      // bumped on every exit; stale async work checks it and quietly stops
      turnId: 0,                   // bumped on every interruption; the reply (and voice) that was on its way is dropped
      state: "off", paused: false, prePause: null, waiters: [],
      greeted: false, vrec: null, emptyRuns: 0, speakSource: null, timing: {}, turn: null,
      lastUtt: null, pendingMerge: null,
      bargeOk: false, bargeRun: 0, bargeTimer: 0, bargeLevel: 0, bargeThr: 0,
      engine: SpeechRecognition ? "browser" : "server",   // browser = live SpeechRecognition; server = record + the dashboard's STT provider
      netErrors: 0, recorder: null,

      setState: function (s, msg) {
        this.state = s;
        $("voice-stage").setAttribute("data-voice-state", s);
        var text = msg || status(s) || "";
        $("voice-status-visible").textContent = text;
        $("voice-status").textContent = text;
        $("voice-retry").hidden = s !== "blocked" && s !== "unavailable" && s !== "done";
        $("voice-retry").textContent = s === "done" ? "Keep talking" : "Try again";
        if (s === "paused") {                                    // paused playback reads as silence; paused listening closes the mic tap
          ensureViz().setState("idle"); lastVizState = "idle"; taps.mic.open = false;
          if (this.prePause === "listening") vizDetach();
        } else if (s !== "off") vizDrive(s, this.speakSource);
      },
      enter: function () {
        var self = this;
        var g = ++this.gen;
        this.paused = false; this.prePause = null; this.emptyRuns = 0; this.lastUtt = null; this.pendingMerge = null; this.bargeOk = false;
        updatePausedUI();
        this.setState("starting");
        primeAudioSystem();
        clearInterval(this.bargeTimer);
        this.bargeTimer = setInterval(function () { self.bargeTick(); }, 60);
        acquireMic().then(function (mic) {
          if (g !== self.gen) { releaseMic(); return; }
          if (!mic.ok) { self.setState("blocked", mic.blocked ? COPY.micBlocked : COPY.micMissing); return; }
          var greet = Promise.resolve(true);
          if (!self.greeted && conversationHistory.length === 0) {
            self.greeted = true;
            self.bargeOk = true;                                 // an eager visitor may talk over the greeting
            var turn = ++self.turnId;
            self.timing = {};
            greet = Player.speak(COPY.greetingText, g, turn, { phrase: "greeting" }).then(function () { return g === self.gen && turn === self.turnId; });
          }
          return greet.then(function (proceed) {
            if (!proceed) return;                                // interrupted: the interruption already opened the mic
            if (leadSubmitted) { self.setState("done"); return; }
            if (awaitingContact) { self.openContact(g); return; }
            self.listen(g);
          });
        });
      },
      exit: function () {
        this.gen++; this.turnId++;
        this.paused = false; this.prePause = null;
        clearInterval(this.bargeTimer); this.bargeTimer = 0; this.bargeOk = false; this.bargeRun = 0;
        this.releaseWaiters();
        this.abortListening();
        Player.stop();
        releaseMic();
        if (viz) { viz.setState("idle"); vizDetach(); }
        taps.mic.open = false; taps.mic.env = taps.speak.env = 0;
        if (amb.gain) amb.gain.gain.value = 0;
        clearInterval(levelTimer); levelTimer = 0;
        this.setState("off");
        $("voice-slot").classList.remove("open");
        updatePausedUI();
      },
      releaseWaiters: function () { var w = this.waiters; this.waiters = []; w.forEach(function (r) { r(); }); },
      waitIfPaused: function (g) {
        var self = this;
        if (!(this.paused && g === this.gen)) return Promise.resolve();
        return new Promise(function (r) { self.waiters.push(r); }).then(function () { return self.waitIfPaused(g); });
      },
      togglePause: function () { if (this.paused) this.resume(); else this.pause(); },
      pause: function () {
        if (this.paused || this.state === "off" || this.state === "blocked" || this.state === "unavailable") return;
        this.paused = true;
        this.prePause = this.state;
        this.abortListening();
        Player.pause();
        this.setState("paused");
        updatePausedUI();
      },
      resume: function () {
        if (!this.paused) return;
        this.paused = false;
        var s = this.prePause;
        this.prePause = null;
        updatePausedUI();
        ensureAudioGraph();
        if (s === "listening") this.listen(this.gen);
        else if (s === "speaking") { this.setState("speaking"); Player.resume(); }
        else if (s) this.setState(s);
        this.releaseWaiters();
      },
      abortListening: function () {
        var r = this.vrec;
        this.vrec = null;
        if (r) { try { r.onresult = r.onerror = r.onend = null; r.abort(); } catch (_e) { /* ignore */ } }
        var m = this.recorder;
        this.recorder = null;
        if (m) { try { m.ondataavailable = m.onstop = null; if (m.state !== "inactive") m.stop(); } catch (_e) { /* ignore */ } }
      },

      // Is the visitor starting to talk while the agent is thinking or speaking? Only SUSTAINED voice counts, and while
      // the agent is speaking it must also be clearly louder than what its own voice can leak back into the mic.
      bargeTick: function () {
        var st = this.state;
        if (!this.bargeOk || this.paused || BARGE.off || (st !== "speaking" && st !== "thinking") || !micStream) { this.bargeRun = 0; return; }
        if (st === "speaking" && Date.now() - Player.audibleSince < 450) { this.bargeRun = 0; return; }
        var leak = st === "speaking" ? taps.speak.rms * 0.55 * BARGE.sens : 0;
        var thr = Math.max(0.02, taps.mic.noise * 4, taps.mic.base * 2.5, leak);
        this.bargeLevel = taps.mic.rms; this.bargeThr = thr;
        if (taps.mic.rms > thr) this.bargeRun += 60; else this.bargeRun = Math.max(0, this.bargeRun - 90);
        if (this.bargeRun >= (st === "speaking" ? 320 : 260)) this.bargeIn();
      },
      bargeIn: function () {
        this.bargeRun = 0;
        var g = this.gen;
        var u = this.lastUtt;
        this.turnId++;                                           // whatever reply (and voice) was on its way is cancelled
        if (u && u.open) {
          this.pendingMerge = { text: u.text, sentAt: u.sentAt, bargedAt: Date.now(), userEl: u.userEl, replyEl: u.replyEl, replied: u.replied };
          awaitingContact = false;
        } else this.pendingMerge = null;
        Player.stopFade();
        this.emptyRuns = 0;
        this.listen(g);
      },
      retractLast: function (u) {                                // take the interrupted exchange back out of the history and transcript
        var h = conversationHistory;
        if (u.replied && h.length && h[h.length - 1].role === "assistant") h.pop();
        if (h.length && h[h.length - 1].role === "user" && h[h.length - 1].content === u.text) h.pop();
        if (u.replyEl) u.replyEl.remove();
        if (u.userEl) u.userEl.remove();
      },

      listen: function (g) {
        if (g !== this.gen || this.paused) return;
        if (this.engine === "server") return this.listenRecorded(g);
        var self = this;
        this.setState("listening");
        this.abortListening();
        var rec = new SpeechRecognition();
        this.vrec = rec;
        rec.continuous = false;
        rec.interimResults = true;
        rec.lang = recLang();
        var finalText = "", interim = "", err = "", heard = false, lastAt = 0, stopping = false, voicedMs = 0, tickAt = Date.now(), deaf = false;
        // We decide when the visitor has finished: once there is silence in BOTH the transcript and the live mic level for
        // longer than turnWait() says, stop and answer with what we have. A hard cap stops a noisy room holding the turn open.
        var guard = setInterval(function () {
          if (self.vrec !== rec) { clearInterval(guard); return; }
          var now = Date.now();
          // The mic clearly hears someone talking but the browser's speech service returns nothing at all (some browsers
          // expose the API without a working service): switch to recording + the dashboard's speech-to-text provider.
          if (!heard && now - taps.mic.voiceAt < 120) voicedMs += now - tickAt;
          tickAt = now;
          if (!heard && !stopping && voicedMs > 2500 && canRecord && micStream) { deaf = true; stopping = true; try { rec.abort(); } catch (_e) { /* ignore */ } setTimeout(function () { if (self.vrec === rec && rec.onend) rec.onend(); }, 300); return; }
          if (!heard || stopping) { self.turn = null; return; }
          var w = turnWait((finalText + " " + interim).trim());
          var quietFor = now - Math.max(lastAt, taps.mic.voiceAt);
          self.turn = { waitMs: w.ms, why: w.why, quietFor: quietFor, voice: now - taps.mic.voiceAt < 300 };
          if (quietFor > w.ms || now - lastAt > TURN.hardCap) { stopping = true; try { rec.stop(); } catch (_e) { /* ignore */ } }
        }, 80);
        rec.onresult = function (e) {
          var fin = "", inter = "";
          for (var i = e.resultIndex; i < e.results.length; i++) {
            var r = e.results[i];
            if (r.isFinal) fin += " " + r[0].transcript; else inter += " " + r[0].transcript;
          }
          if (fin.trim()) finalText += fin;
          interim = inter.trim();
          if (fin.trim() || interim) { heard = true; lastAt = Date.now(); self.netErrors = 0; }
          if (fin.trim() && !stopping) { stopping = true; try { rec.stop(); } catch (_e) { /* ignore */ } }
        };
        rec.onerror = function (e) { err = e.error || ""; };
        rec.onend = function () {
          clearInterval(guard);
          if (self.vrec !== rec) return;
          self.vrec = null;
          if (g !== self.gen || self.paused || self.state !== "listening") return;
          var text = (finalText.trim() || interim).trim();
          if (text.length > 1) { self.emptyRuns = 0; self.submitUtterance({ text: text }, g, lastAt); return; }
          if (deaf) {
            if (serverSttOk()) self.engine = "server";
            self.setState("error", "Sorry, I missed that. Please say it again.");
            setTimeout(function () { self.listen(g); }, 1600);
            return;
          }
          if (err === "not-allowed" || err === "audio-capture") {
            self.setState("blocked", err === "audio-capture" ? COPY.micMissing : COPY.micBlocked);
            return;
          }
          // The browser's speech service is unreachable (no network to it, blocked, or a browser without one):
          // switch to recording + the dashboard's speech-to-text provider.
          if ((err === "network" && ++self.netErrors >= 2) || err === "service-not-allowed" || err === "language-not-supported") {
            if (serverSttOk() && micStream) { self.engine = "server"; self.listen(g); return; }
            if (err === "service-not-allowed") { self.setState("blocked", COPY.micBlocked); return; }
            if (err === "network" || err === "language-not-supported") {   // free setup: no server to fall back to, so say so and keep trying
              self.setState("error", "Voice is having trouble connecting. Keep talking, or switch to Chat to type.");
              setTimeout(function () { if (g === self.gen && !self.paused) self.listen(g); }, 2500);
              return;
            }
          }
          self.emptyRuns++;                                      // silence: simply keep listening
          setTimeout(function () { self.listen(g); }, err === "network" ? 1500 : (self.emptyRuns > 3 ? 700 : 250));
        };
        try { rec.start(); } catch (_e) { setTimeout(function () { self.listen(g); }, 500); }
      },
      // Server speech-to-text: record the mic, end the turn from the live level (no words to judge, so the base wait),
      // and send the audio to /turn, which transcribes it with the client's STT provider.
      listenRecorded: function (g) {
        var self = this;
        this.setState("listening");
        this.abortListening();
        if (!micStream || !canRecord) { this.setState("unavailable", COPY.voiceUnsupported); return; }
        var type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].filter(function (t) { return MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t); })[0];
        var rec;
        try { rec = new MediaRecorder(micStream, type ? { mimeType: type } : undefined); } catch (_e) { this.setState("unavailable", COPY.voiceUnsupported); return; }
        this.recorder = rec;
        var chunks = [], started = Date.now(), voiced = 0, lastTick = Date.now(), stopping = false, speechEnd = 0;
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        var guard = setInterval(function () {
          if (self.recorder !== rec) { clearInterval(guard); return; }
          var now = Date.now();
          var sounding = now - taps.mic.voiceAt < 120;
          if (sounding) voiced += now - lastTick;
          lastTick = now;
          var heard = voiced >= 250;
          var quietFor = now - Math.max(taps.mic.voiceAt, started);
          self.turn = heard ? { waitMs: TURN.base, why: "recorded (server speech-to-text)", quietFor: quietFor, voice: sounding } : null;
          if (stopping) return;
          if ((heard && quietFor > TURN.base) || now - started > 30000) { stopping = true; speechEnd = taps.mic.voiceAt; rec.stop(); }
          else if (!heard && now - started > 12000) { stopping = true; rec.stop(); }   // nothing said: start a fresh, small recording
        }, 80);
        rec.onstop = function () {
          clearInterval(guard);
          if (self.recorder !== rec) return;
          self.recorder = null;
          if (g !== self.gen || self.paused || self.state !== "listening") return;
          var blob = new Blob(chunks, { type: rec.mimeType || type || "audio/webm" });
          if (voiced >= 250 && blob.size > 1000) { self.submitUtterance({ audio: blob }, g, speechEnd); return; }
          setTimeout(function () { self.listen(g); }, 150);
        };
        try { rec.start(250); } catch (_e) { this.setState("unavailable", COPY.voiceUnsupported); }
      },
      submitUtterance: function (input, g, speechEnd) {
        var self = this;
        var sendText = input.text || "";
        var pend = this.pendingMerge;
        this.pendingMerge = null;
        // They interrupted before the agent finished answering their last words. Soon after, or opening with
        // "I wasn't finished..." / "wait...", it is the same thought: answer the whole of it once.
        if (input.text && pend && (CONT_RX.test(sendText) || pend.bargedAt - pend.sentAt < BARGE.merge)) {
          sendText = (pend.text + " " + stripContinuation(sendText)).replace(/\s+/g, " ").trim();
          this.retractLast(pend);
        }
        var turn = ++this.turnId;
        this.bargeOk = true;
        this.timing = { speechEnd: speechEnd || Date.now(), sent: Date.now() };
        this.setState("thinking");
        var prior = conversationHistory.slice();
        var userEl = null;
        var utt = { text: sendText, sentAt: Date.now(), userEl: null, replyEl: null, replied: false, open: true };
        if (sendText) {
          userEl = addMessage("user", sendText).parentElement;
          conversationHistory.push({ role: "user", content: sendText });
          utt.userEl = userEl;
        }
        this.lastUtt = utt;
        noteFirstMessage();
        var handleError = function (err) {
          if (turn !== self.turnId) return;
          if (sendText) { conversationHistory.pop(); if (userEl) userEl.remove(); }
          self.lastUtt = null;
          if (g !== self.gen) return;
          if (err && err.code === "no_speech") { self.listen(g); return; }
          diagNote("The server answered " + (err && err.status ? "HTTP " + err.status : "with a network error") + (err && err.code ? " (" + err.code + ")" : "") + (err && err.message ? ": " + String(err.message).slice(0, 160).replace(/\.+$/, "") : "") + (err && err.code && /^(llm|stt|tts)_/.test(err.code) ? ". That is the " + ({ llm: "language model", stt: "speech-to-text", tts: "text-to-speech" })[err.code.slice(0, 3)] + " provider refusing or failing: check its key, credit and model under the client's AI & voice tab (Test providers)." : ""));
          // Configuration / quota problems will not fix themselves on the next sentence: stop and offer a retry.
          if (err && err.code === "quota_exceeded") { closeForLimit(err.title, err.message); return; }
          if (err && (err.status === 503 || err.status === 403)) { self.setState("unavailable", err.message); return; }
          self.setState("error", err && err.status === 429 ? err.message : COPY.voiceError);
          setTimeout(function () { self.listen(g); }, err && err.status === 429 ? 6000 : 1800);
        };
        if (!STREAMING) {
          Transport.turn(prior, sendText ? { text: sendText } : { audio: input.audio }, "voice").then(function (res) {
          if (g !== self.gen || turn !== self.turnId) return;    // interrupted (or left Voice mode) while thinking: dropped
          if (!sendText) {                                       // recorded audio: the server's transcript is the visitor's words
            utt.text = res.transcript;
            utt.userEl = addMessage("user", res.transcript).parentElement;
            conversationHistory.push({ role: "user", content: res.transcript });
          }
          self.timing.reply = Date.now();
          conversationHistory.push({ role: "assistant", content: res.reply });
          utt.replied = true;
          utt.replyEl = addMessage("assistant", res.reply).parentElement;   // keeps the transcript complete for Chat mode
          awaitingContact = res.contactRequested; if (res.contactToken) contactToken = res.contactToken;
          return Player.speak(res.reply, g, turn, res.audio).then(function () {
            if (g !== self.gen || turn !== self.turnId) return;
            utt.open = false;                                    // fully heard
            if (awaitingContact) self.openContact(g); else self.listen(g);
          });
        }, handleError);
        return;
        }
        // Streaming turn: speech starts with the first sentence, while the model is still writing the rest.
        var sq = Transport.turnStream(prior, sendText ? { text: sendText } : { audio: input.audio });
        self.stream = sq;
        sq.ready.then(function () {
          if (g !== self.gen || turn !== self.turnId) { sq.abort(); return; }    // interrupted (or left Voice mode) while thinking: dropped
          if (!sendText) {                                       // recorded audio: the server's transcript is the visitor's words
            utt.text = sq.transcript;
            utt.userEl = addMessage("user", sq.transcript).parentElement;
            conversationHistory.push({ role: "user", content: sq.transcript });
          }
          var entry = null, bubble = null, shown = "";
          sq.onSpeak = function (spoken) {                       // the transcript grows sentence by sentence, as each is spoken
            shown = shown ? shown + " " + spoken : spoken;
            if (!entry) {
              self.timing.reply = Date.now();
              entry = { role: "assistant", content: shown };
              conversationHistory.push(entry);
              bubble = addMessage("assistant", shown);
              utt.replyEl = bubble.parentElement;
              utt.replied = true;
            } else { entry.content = shown; bubble.innerHTML = renderText(shown); scrollToBottom(); }
          };
          return Player.speakStream(sq, g, turn).then(function () {
            if (g !== self.gen || turn !== self.turnId) return;
            if (!entry && sq.error) { handleError(sq.error); return; }   // failed before a single sentence could be spoken
            if (sq.reply && entry) { entry.content = sq.reply; if (bubble) bubble.innerHTML = renderText(sq.reply); }
            if (sq.voice === "browser" && cfg.serverVoice !== false) Player.serverVoiceDown = true;
            if (sq.voice === "browser" && sq.voiceNote) diagNote("Spoke with the browser's own voice: " + (({ no_voice_chosen: "no voice is chosen for this agent (AI & voice)", no_voice_key: "no voice key is stored for this agent" })[sq.voiceNote] || "the voice provider answered " + sq.voiceNote) + ".");
            awaitingContact = sq.contact; if (sq.contactToken) contactToken = sq.contactToken;
            utt.open = false;                                    // fully heard
            if (awaitingContact) self.openContact(g); else self.listen(g);
          });
        }, function (err) { if (turn === self.turnId) handleError(err); });
      },
      openContact: function (g) {
        if (g !== this.gen) return;
        this.bargeOk = false;
        this.setState("form");
        showContactForm();
      },
      afterLead: function () {
        var self = this, g = this.gen;
        this.bargeOk = false;
        Player.speak(COPY.confirmation, g, undefined, { phrase: "confirmation" }).then(function () { if (g === self.gen) self.setState("done"); });
      },
      afterDismiss: function () {
        var self = this, g = this.gen;
        this.bargeOk = false;
        Player.speak(COPY.voiceDeclined, g, undefined, { phrase: "declined" }).then(function () { if (g === self.gen) self.listen(g); });
      },
    };

    /* ---- Voice visualizer: VR3 (rectangular), from the reference build. Its gold and ground follow the dashboard colours. ---- */
    /* ---- "Volt ring" voice animation (GloryGain build) ----
       A ring of bars around a disc with the brand icon, after the Closer "Volt ring" theme. Same methods as createVisualizer, so the
       rest of the widget drives it the same way: setState, attachStream (the leveled voice feed: the visitor's mic, the agent's voice or
       the browser voice's speech envelope, and the ambient swell while thinking), detachAudio, setColors, setArt, stats, destroy.
       Smoothness: the level rises quickly and falls slowly (frame-rate independent), each bar eases toward its target, and the
       pattern drifts faster as the voice gets louder, so it reads as "following the voice" rather than flickering. */
    function createVoltRing(canvas, o) {
      var ctx = canvas.getContext("2d");
      var BOLT = "M15.84 -48.96 L-26.16 6.24 L-2.16 8.64 L-12.72 51.12 L29.76 -6.24 L2.88 -8.4 Z";   // the original bolt, in 100-unit space
      var state = "idle", level = 0, think = 0, analyser = null, actx = null, fbuf = null, raf = 0, alive = true;
      var w = 0, h = 0, dpr = 1, last = 0, BARS = 72, bars = new Float32Array(BARS);
      var art = null, artUrl = "", iconPath = null, iconSrc = "", artFallback = o.fallback || "";
      var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      var col = {};
      function rgb(hex, fb) { var m = /^#([0-9a-f]{6})$/i.exec(hex || ""); if (!m) return fb; var n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
      function colors() {
        var c = o.colors();
        col.stage = rgb(c.stage, [22, 22, 20]); col.ring = rgb(c.ring, [212, 255, 0]); col.disc = c.disc === "none" ? null : rgb(c.disc, col.ring); col.icon = rgb(c.icon, col.stage);
        var p = c.iconPath == null ? BOLT : c.iconPath;
        if (p !== iconSrc) { iconSrc = p; try { iconPath = p ? new Path2D(p) : null; } catch (_e) { iconPath = null; } }
      }
      function css(a, al) { return "rgba(" + a[0] + "," + a[1] + "," + a[2] + "," + (al == null ? 1 : al).toFixed(3) + ")"; }
      function lift(a, k) { return [a[0] + (255 - a[0]) * k, a[1] + (255 - a[1]) * k, a[2] + (255 - a[2]) * k].map(Math.round); }
      function shade(a, k) { return [a[0] * (1 - k), a[1] * (1 - k), a[2] * (1 - k)].map(Math.round); }
      function fit() {
        dpr = Math.min(2, window.devicePixelRatio || 1);
        w = canvas.clientWidth; h = canvas.clientHeight;
        if (!w || !h) return;
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      function setArt(url) {
        url = url || "";
        if (url === artUrl) return;
        artUrl = url; art = null;
        if (!url) return;
        var im = new Image(); im.onload = function () { if (artUrl === url) art = o.tint ? tinted(im, o.tint) : im; };
        im.onerror = function () { if (artFallback && im.src !== artFallback) im.src = artFallback; };
        im.src = url;
      }
      // The logo in one flat colour: drawn on a canvas of its own and filled where it is opaque. Drawing a picture from another site
      // marks that canvas as unreadable, which does not matter here: it is only ever drawn, never read back.
      function tinted(im, color) {
        try {
          var c = document.createElement("canvas"), k = c.getContext("2d");
          c.width = im.naturalWidth; c.height = im.naturalHeight;
          k.drawImage(im, 0, 0); k.globalCompositeOperation = "source-in"; k.fillStyle = color; k.fillRect(0, 0, c.width, c.height);
          c.naturalWidth = c.width; c.naturalHeight = c.height;
          return c;
        } catch (_e) { return im; }
      }
      // the voice level from the leveled feed (0..1); a perceptual curve so quiet speech still shows and loud speech doesn't clip
      function read() {
        if (!analyser) return 0;
        if (!fbuf || fbuf.length !== analyser.fftSize) fbuf = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(fbuf);
        var s = 0; for (var i = 0; i < fbuf.length; i++) s += fbuf[i] * fbuf[i];
        return 1 - Math.exp(-Math.sqrt(s / fbuf.length) * 9);
      }
      function ease(cur, want, up, down, dt) { var k = want > cur ? up : down; return cur + (want - cur) * (1 - Math.pow(1 - k, dt * 60)); }
      function draw(now) {
        if (!alive) return;
        raf = requestAnimationFrame(draw);
        var dt = Math.min(0.1, last ? (now - last) / 1000 : 0.016); last = now;
        if (canvas.clientWidth !== w || canvas.clientHeight !== h) fit();
        if (!w || !h || document.hidden) return;                     // hidden (chat/start screen or background tab): nothing to draw
        var t = now / 1000, live = read();
        var want = state === "speaking" || state === "listening" ? Math.max(live, state === "listening" ? 0.06 : 0.1)
          : state === "thinking" ? Math.max(live, 0.22 + 0.08 * Math.sin(t * 2.6))
          : 0.045 + 0.02 * Math.sin(t * 1.3);                         // idle: a slow breath
        level = ease(level, Math.min(1, want), 0.32, 0.075, dt);       // quick to rise with a syllable, slow to fall between words
        think = ease(think, state === "thinking" ? 1 : 0, 0.08, 0.08, dt);
        var m = Math.min(w, h), cx = w / 2, cy = h / 2 - m * 0.02, r0 = m * 0.2;
        // stage + glow
        ctx.fillStyle = css(col.stage); ctx.fillRect(0, 0, w, h);
        var glow = ctx.createRadialGradient(cx, cy, r0 * 0.4, cx, cy, m * 0.5);
        glow.addColorStop(0, css(col.ring, o.solid ? level * 0.18 : 0.1 + level * 0.24)); glow.addColorStop(1, css(col.ring, 0));   // solid: no halo at rest, so the stage stays its own colour
        ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
        // bars
        var speed = reduce ? 0.2 : 0.6 + level * 2.4, sweep = t * 2.4;
        ctx.lineCap = "round"; ctx.lineWidth = Math.max(2, m * 0.0125);
        for (var i = 0; i < BARS; i++) {
          var a = (i / BARS) * Math.PI * 2 - Math.PI / 2;
          var wob = 0.5 + 0.5 * Math.sin(t * 1.9 * speed + i * 0.9) * Math.sin(t * 0.7 * speed + i * 0.37);
          wob = 0.25 + 0.75 * (0.6 * wob + 0.4 * (0.5 + 0.5 * Math.sin(t * 3.1 * speed - i * 0.52)));
          var len = m * (0.014 + level * 0.18 * wob);
          bars[i] = ease(bars[i], len, 0.35, 0.12, dt);
          var near = Math.cos(a - sweep); near = near > 0 ? Math.pow(near, 6) * think : 0;   // thinking: a soft light travels round
          var r1 = r0 + m * 0.018, r2 = r1 + Math.max(2, bars[i]);
          ctx.strokeStyle = css(near > 0.02 ? lift(col.ring, 0.45 * near) : col.ring, o.solid ? 1 : Math.min(1, 0.55 + 0.45 * wob * (0.3 + level) + near * 0.4));   // solid: the exact brand colour
          ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); ctx.stroke();
        }
        // disc, with a soft light from the top left so a flat brand colour still looks finished
        var rd = r0 * (0.8 + level * 0.08);
        if (col.disc) {
          var dg = ctx.createRadialGradient(cx - rd * 0.35, cy - rd * 0.4, rd * 0.1, cx, cy, rd);
          dg.addColorStop(0, css(lift(col.disc, 0.14))); dg.addColorStop(1, css(shade(col.disc, 0.06)));
          ctx.beginPath(); ctx.arc(cx, cy, rd, 0, Math.PI * 2); ctx.fillStyle = dg; ctx.fill();
        }
        // icon: uploaded artwork, or the vector icon (brand logo / the bolt)
        if (art) {
          var s = rd * (col.disc ? 1.25 : 1.7) / Math.max(art.naturalWidth, art.naturalHeight);   // no disc: the logo itself fills the centre
          ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
          ctx.drawImage(art, cx - art.naturalWidth * s / 2, cy - art.naturalHeight * s / 2, art.naturalWidth * s, art.naturalHeight * s);
        } else if (iconPath) {
          ctx.save(); ctx.translate(cx, cy); var k = rd * 1.2 / 100; ctx.scale(k, k);
          ctx.fillStyle = css(col.icon); ctx.fill(iconPath, "evenodd"); ctx.restore();
        }
      }
      function connect(make) {
        try {
          actx = actx || new (window.AudioContext || window.webkitAudioContext)();
          analyser = actx.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.6;
          make(actx, analyser);
        } catch (_e) { analyser = null; }
      }
      colors(); fit(); window.addEventListener("resize", fit); raf = requestAnimationFrame(draw);
      setArt(o.art);
      return {
        setState: function (s) { state = s; },
        setColors: function () { colors(); },
        setArt: setArt,
        stats: function () { return { bars: BARS, art: !!art, level: +level.toFixed(3) }; },
        attachAudio: function (audioEl) { connect(function (c, an) { var src = c.createMediaElementSource(audioEl); src.connect(an); an.connect(c.destination); }); },
        attachStream: function (stream) { connect(function (c, an) { c.createMediaStreamSource(stream).connect(an); }); },
        detachAudio: function () { analyser = null; },
        destroy: function () { alive = false; cancelAnimationFrame(raf); window.removeEventListener("resize", fit); },
      };
    }

    function createVisualizer(canvas, overrides) {
      var S = Object.assign({ n: 12, g: 55, p: 53, h: 45, u: 84, o: 48, l: 6, v: 11, ground: "#F4EAD3", gold: "223,177,96" }, overrides || {});
      var LOGO = [
        { x: 0, y: 0, w: 1, h: 1, a: .612, dx: -1, dy: -1 },
        { x: 0, y: .316, w: .688, h: .684, a: .564, dx: -1, dy: 1 },
        { x: .170, y: .652, w: .830, h: .348, a: .667, dx: 1, dy: 1 },
      ];
      var LA = 595 / 852, x = canvas.getContext("2d");
      // Optional client artwork (dashboard upload) replaces the three-rectangle mark; the surrounding field still animates.
      var art = null, artUrl = "";
      function setArt(url) {
        url = url || "";
        if (url === artUrl) return;
        artUrl = url; art = null;
        if (!url) return;
        var im = new Image();
        im.onload = function () { if (artUrl === url && im.naturalWidth && im.naturalHeight) art = im; };
        im.onerror = function () { if (artUrl === url) art = null; };
        im.src = url;
      }
      setArt(S.art);
      var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
      var FB = [], nvis = 0, W = 0, H = 0, state = "idle", amp = 0, env = 0, analyser = null, buf = null, ac = null, F = [], raf = 0, alive = true;
      var hA = new Array(400).fill(0), hE = new Array(400).fill(0);
      function fit() { var d = window.devicePixelRatio || 1, r = canvas.getBoundingClientRect(); W = r.width; H = r.height; canvas.width = W * d; canvas.height = H * d; x.setTransform(d, 0, 0, d, 0, 0); }
      fit(); window.addEventListener("resize", fit);
      function rng(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; var t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
      (function build() {
        var r = rng(S.v * 977 + 13);
        for (var i = 0; i < S.n; i++) {
          var ang = r() * 6.283, rad = .9 + r() * 1.6;
          F.push({ hx: .15 + r() * .7, hy: .15 + r() * .7, ax: Math.cos(ang) * rad, ay: Math.sin(ang) * rad * .75, w: .25 + Math.floor(r() * 4) * .2, h: .15 + Math.floor(r() * 3) * .15, dx: r() < .5 ? -1 : 1, dy: r() < .5 ? -1 : 1, ph: r() * 6.28 });
        }
        F.sort(function (a, b) { return b.w * b.h - a.w * a.h; });
        // Bubble field, used when the client uploads artwork: the same home -> target spread as the cubes, but as bubbles that
        // wobble and float upward like free bubbles. Outer ones follow the voice a little later (the ripple).
        var rb = rng(S.v * 313 + 7);
        for (var j = 0; j < 58; j++) {
          var ang2 = rb() * 6.283, rad2 = .35 + Math.pow(rb(), .8) * 2.3;
          FB.push({ hx: .06 + rb() * .88, hy: .06 + rb() * .88, ax: Math.cos(ang2) * rad2, ay: Math.sin(ang2) * rad2 * .75, r: .016 + Math.pow(rb(), 2.2) * .07, rise: .2 + rb() * .8, wf: 1.6 + rb() * 2.6, wa: .15 + rb() * .5, ph: rb() * 6.28 });
        }
        FB.sort(function (a, b) { return b.r - a.r; });
      })();
      function connect(makeSource) {
        ac = ac || actx || new (window.AudioContext || window.webkitAudioContext)();
        if (ac.state === "suspended") ac.resume();
        analyser = ac.createAnalyser(); analyser.fftSize = 512; buf = new Uint8Array(512);
        return makeSource(ac, analyser);
      }
      function target(t) {
        if (analyser) { analyser.getByteTimeDomainData(buf); var s = 0; for (var i = 0; i < buf.length; i++) { var d = (buf[i] - 128) / 128; s += d * d; } return Math.min(1, Math.sqrt(s / 512) * 7); }
        if (state === "idle") return 0;
        if (state === "thinking") return .12 + .1 * Math.sin(t * 1.4);
        if (state === "listening") return .1 + .15 * Math.abs(Math.sin(t * 3.1) * Math.sin(t * 1.3));
        return (Math.sin(t * .55) > -.35 ? 1 : 0) * (.45 + .55 * Math.abs(Math.sin(t * 4.1) * Math.sin(t * 1.7 + 1)));
      }
      var ease = function (v) { return v < .5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2; };
      function frame(ms) {
        if (!alive) return;
        if (!W || !H) fit();
        var t = ms / 1000, tg = reduce ? Math.min(target(t), .25) : target(t);
        amp += (tg - amp) * (tg > amp ? .12 : .06);
        var fall = .004 + (1 - S.h / 100) * .05; env += (Math.min(1, amp * 1.6) - env) * (amp * 1.6 > env ? .06 : fall);
        hA.unshift(amp); hA.length = 400; hE.unshift(env); hE.length = 400;
        x.fillStyle = S.ground; x.fillRect(0, 0, W, H);
        var L = Math.min(W * .3, H * .5 / LA), LH = L * LA, ox = W / 2 - L / 2, oy = H / 2 - LH / 2, u = L / 6, ex = S.g / 100, sp = S.p / 100, pu = S.u / 100;
        if (!art) F.forEach(function (f) {
          var i = Math.min(399, Math.round(Math.hypot(f.ax, f.ay) * S.l * 2)), e = ease(Math.min(1, hE[i] * ex)), a = hA[i]; if (e < .002) return;
          var hx = ox + f.hx * L, hy = oy + f.hy * LH, tx = W / 2 + f.ax * L * (.55 + sp * .6), ty = H / 2 + f.ay * LH * (.55 + sp * .9);
          var s = 1 + pu * .5 * a * Math.sin(t * 3 + f.ph) + pu * .4 * a;
          x.fillStyle = "rgba(" + S.gold + "," + ((S.o / 100) * Math.min(1, e * 1.8)) + ")";
          x.fillRect(hx + (tx - hx) * e, hy + (ty - hy) * e, f.w * L * e * s * f.dx, f.h * L * e * s * f.dy);
        });
        if (art) {
          // The uploaded mark replaces the cubes. It grows with the cubes' envelope, spread and pulse, and its bubbles multiply
          // outward from it the way the cube field does (home inside the mark -> target further out), floating up and wobbling
          // like free bubbles. Quiet = just the picture; louder = more bubbles, farther out, bigger.
          var ae = ease(Math.min(1, hE[0] * ex)), aa = hA[0], ia = art.naturalWidth / art.naturalHeight, bw0 = L * 1.25, bh0 = LH * 1.25;   // close to the cube mark's footprint at rest
          var dw = ia > bw0 / bh0 ? bw0 : bh0 * ia, dh = ia > bw0 / bh0 ? bw0 / ia : bh0, as = (dw * (1 + ae * (.35 + sp * .5) + pu * .25 * aa * ae) + 2 * ae * (L / 6) * (.6 + sp * 1.6)) / dw;   // the cubes' growth plus the same outward spread
          as = Math.min(as, H * .8 / dh, W * .94 / dw);
          var rimC = S.gold.split(",").map(function (v) { return Math.round(v * .55); }).join(",");
          nvis = 0;
          FB.forEach(function (f) {
            var i = Math.min(399, Math.round(Math.hypot(f.ax, f.ay) * S.l * 2)), e = ease(Math.min(1, hE[i] * ex)), a = hA[i]; if (e < .04) return;      // quiet = only the picture
            var hx = W / 2 - dw / 2 + f.hx * dw, hy = H / 2 - dh / 2 + f.hy * dh, tx = W / 2 + f.ax * L * (.55 + sp * .6), ty = H / 2 + f.ay * LH * (.55 + sp * .9) - f.rise * LH * .45;
            var px = hx + (tx - hx) * e + Math.sin(t * f.wf + f.ph) * f.wa * u * e, py = hy + (ty - hy) * e + Math.cos(t * f.wf * .7 + f.ph) * f.wa * u * .5 * e;
            var R = f.r * L * (.25 + .75 * e) * (1 + pu * .5 * a * Math.sin(t * 3 + f.ph) + pu * .4 * a), al = Math.min(1, (e - .04) * 3);
            if (R < .6) return;
            if (e > .25) nvis++;      // (diagnostics) bubbles that have clearly spread out of the picture
            x.beginPath(); x.arc(px, py, R, 0, 6.2832);
            x.fillStyle = "rgba(255,255,255," + (.3 * al).toFixed(3) + ")"; x.fill();
            x.lineWidth = Math.max(.8, R * .14); x.strokeStyle = "rgba(" + rimC + "," + (.6 * al).toFixed(3) + ")"; x.stroke();
            if (R > 3) { x.beginPath(); x.arc(px - R * .35, py - R * .38, R * .26, 0, 6.2832); x.fillStyle = "rgba(255,255,255," + (.85 * al).toFixed(3) + ")"; x.fill(); }
          });
          x.imageSmoothingQuality = "high";
          x.drawImage(art, W / 2 - dw * as / 2, H / 2 - dh * as / 2, dw * as, dh * as);
        } else LOGO.forEach(function (r, k) {
          var e = ease(Math.min(1, hE[Math.min(399, k * S.l)] * ex)), a = hA[Math.min(399, k * S.l)], gr = 1 + e * (.35 + sp * .5) + pu * .25 * a * e;
          var ax = r.dx < 0 ? r.x : r.x + r.w, ay = r.dy < 0 ? r.y : r.y + r.h, sx = ox + ax * L + r.dx * e * u * (.6 + sp * 1.6), sy = oy + ay * LH + r.dy * e * u * (.4 + sp * 1.1);
          x.fillStyle = "rgba(" + S.gold + "," + r.a + ")"; x.fillRect(sx, sy, -r.dx * r.w * L * gr, -r.dy * r.h * LH * gr);
        });
        raf = requestAnimationFrame(frame);
      }
      raf = requestAnimationFrame(frame);
      return {
        setState: function (s) { state = s; },
        setColors: function (ground, gold) { S.ground = ground; S.gold = gold; },
        setArt: setArt,
        stats: function () { return { bubbles: art ? nvis : 0, art: !!art }; },
        attachAudio: function (audioEl) { connect(function (ctx, an) { var src = ctx.createMediaElementSource(audioEl); src.connect(an); an.connect(ctx.destination); }); },
        attachStream: function (stream) { connect(function (ctx, an) { ctx.createMediaStreamSource(stream).connect(an); }); },
        detachAudio: function () { analyser = null; },
        destroy: function () { alive = false; cancelAnimationFrame(raf); window.removeEventListener("resize", fit); },
      };
    }
    /* ---- A client's own animation: their uploaded canvas script, run in a sandboxed iframe ----
       The script only gets a canvas, the voice level and the visitor-talking signal (sent as messages); it cannot reach this page,
       its cookies or the network. The standard animation runs underneath while it loads, and stays if it cannot start, so the Voice
       screen is never blank. This object has the same methods as createVisualizer, so the rest of the widget does not care which
       one is running; getParams / setVoice are passed through so a script's own tuning (microphone gain, how readily it decides the
       visitor is talking) is honoured by the microphone stage exactly as it would be in a standalone page. */
    function createSandboxedVisualizer(canvas, o) {
      o.key = JSON.stringify(o.options || {}) + "|" + o.src;
      // While the client's script loads, only a plain background shows (the same colour the script paints), never the standard
      // animation: it would flash another look for a second or two. The standard animation starts only if the script cannot run.
      var base = null, stage = canvas.parentNode, frame = null, custom = false, gone = false, failMsg = "", note = null, lastStream = null, lastAudio = null;
      var state = "idle", analyser = null, buf = null, ac = null, raf = 0, timer = 0, hardT = 0, reloadT = 0, attached = false, params = {}, voice = 0;
      canvas.style.background = (o.options && o.options.ground) || "";
      function startBase() {
        if (base || gone) return;
        canvas.style.background = ""; canvas.style.display = "";
        base = createVisualizer(canvas, o.base); base.setState(state);
        try { if (lastAudio) base.attachAudio(lastAudio); else if (lastStream && attached) base.attachStream(lastStream); } catch (e) { /* it then runs on its simulated motion */ }
      }
      function level() {
        if (!analyser) return null;
        analyser.getByteTimeDomainData(buf);
        var s = 0; for (var i = 0; i < buf.length; i++) { var d = (buf[i] - 128) / 128; s += d * d; }
        return Math.min(1, Math.sqrt(s / buf.length) * 7);
      }
      function send(m) { try { frame && frame.contentWindow && frame.contentWindow.postMessage(m, "*"); } catch (e) { /* ignore */ } }
      // In the dashboard preview a failure is shown on the screen (so an admin sees why the standard animation is showing); on a customer's site it is only logged.
      function say(text) {
        try { console.warn("[closer-widget] Custom voice animation:", text); } catch (e) { /* ignore */ }
        if (!o.preview) return;
        if (!text) { if (note) { note.remove(); note = null; } return; }
        if (!note) { note = document.createElement("div"); note.setAttribute("role", "status"); note.style.cssText = "position:absolute;left:10px;right:10px;top:10px;z-index:6;background:#fff;color:#8a2222;border:1px solid #e8b4b4;border-radius:8px;padding:6px 10px;font:12px/1.4 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.12)"; stage.appendChild(note); }
        note.textContent = "Custom voice animation is not running: " + text + (base ? ". The standard animation is shown instead." : ".");
      }
      function fail(why) {
        if (gone || custom) return;
        failMsg = why || "failed"; clearTimeout(timer); clearTimeout(hardT);
        if (frame) { frame.remove(); frame = null; }
        startBase();
        say(failMsg);
      }
      function onMsg(e) {
        if (!frame || e.source !== frame.contentWindow) return;
        var d = e.data || {};
        if (d.t === "ready" && !custom) {
          custom = true; failMsg = ""; clearTimeout(timer); clearTimeout(hardT); say("");
          if (base) { base.destroy(); base = null; }
          canvas.style.display = "none"; frame.style.opacity = "1";
          if (attached) send({ t: "attach" });
        } else if (d.t === "params") { if (d.params && typeof d.params === "object") params = d.params; }
        else if (d.t === "error") fail(String(d.m || "error"));
      }
      function load() {
        if (gone || !o.src) return;
        if (frame) frame.remove();
        frame = document.createElement("iframe");
        frame.setAttribute("sandbox", "allow-scripts");                // no same-origin: the script cannot reach this page or its storage
        frame.setAttribute("aria-hidden", "true"); frame.setAttribute("title", "Voice animation"); frame.tabIndex = -1;
        frame.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent;pointer-events:none;opacity:0;transition:opacity .35s";
        frame.addEventListener("load", function () { send({ t: "init", options: o.options }); });
        stage.insertBefore(frame, canvas.nextSibling);
        frame.src = o.src;
        // A first load can be slow (the server wakes up and fetches the file). Keep waiting; say so after 6 s and give up after 40 s.
        clearTimeout(timer); clearTimeout(hardT);
        timer = setTimeout(function () { if (!custom && frame) say("still starting"); }, 6000);
        hardT = setTimeout(function () { fail("it did not start within 40 seconds"); }, 40000);
      }
      window.addEventListener("message", onMsg);
      load();
      function tick() {
        if (gone) return;
        if (custom) send({ t: "frame", level: level(), state: state, voice: voice });
        raf = requestAnimationFrame(tick);
      }
      raf = requestAnimationFrame(tick);
      function connect(makeSource) {
        ac = ac || actx || new (window.AudioContext || window.webkitAudioContext)();
        if (ac.state === "suspended") ac.resume();
        analyser = ac.createAnalyser(); analyser.fftSize = 512; buf = new Uint8Array(512);
        attached = true; send({ t: "attach" });
        return makeSource(ac, analyser);
      }
      return {
        get custom() { return custom; },
        setState: function (s) { state = s; if (base) base.setState(s); },
        setColors: function (g, gold) { if (base) base.setColors(g, gold); },
        setArt: function (u) { if (base) base.setArt(u); },
        getParams: function () { return params; },
        setVoice: function (v) { voice = v; },
        reload: function (options, src) {                               // the saved script or the colours changed (dashboard preview): start afresh
          var key = JSON.stringify(options || {}) + "|" + (src || o.src);
          if (key === o.key) return;
          o.key = key; o.options = options || o.options; if (src) o.src = src; clearTimeout(reloadT);
          reloadT = setTimeout(function () { if (!gone && (custom || frame)) { custom = false; if (base) { base.destroy(); base = null; } canvas.style.display = ""; canvas.style.background = (o.options && o.options.ground) || ""; load(); } }, 400);
        },
        stats: function () { var b = base ? base.stats() : null; return { custom: custom, loading: !custom && !base && !failMsg, failed: failMsg, bubbles: b ? b.bubbles : -1, art: b ? b.art : false }; },
        attachAudio: function (audioEl) { lastAudio = audioEl; if (base) base.attachAudio(audioEl); else if (custom) connect(function (ctx, an) { var src = ctx.createMediaElementSource(audioEl); src.connect(an); an.connect(ctx.destination); }); },
        attachStream: function (stream) { lastStream = stream; lastAudio = null; connect(function (ctx, an) { ctx.createMediaStreamSource(stream).connect(an); }); if (base) base.attachStream(stream); },
        detachAudio: function () { analyser = null; attached = false; send({ t: "detach" }); if (base) base.detachAudio(); },
        destroy: function () { gone = true; cancelAnimationFrame(raf); clearTimeout(timer); clearTimeout(hardT); clearTimeout(reloadT); window.removeEventListener("message", onMsg); if (frame) frame.remove(); if (note) note.remove(); if (base) base.destroy(); canvas.style.display = ""; canvas.style.background = ""; },
      };
    }
    var vizCustom = false;              // the running visualizer is a sandboxed script (not the built-in one)
    var viz = null;                     // created when Voice mode first opens: its canvas has to be visible to be measured
    // text on the Voice stage: the classic tint, or plain dark/light on a chosen stage colour
    function stageInk() { var st = cfg.voiceStageColor; if (!st) return mix(cfg.accent, "#1A1A1A", 0.55); return luminance(st) > 0.36 ? "#2A251C" : "#FFFFFF"; }
    function voltColors() {
      var st = cfg.voiceStageColor || "#161614", ring = cfg.voiceRingColor || cfg.accent || "#D4FF00";
      return { stage: st, ring: ring, disc: cfg.voiceDiscColor || ring, icon: cfg.voiceLogoColor || st, iconPath: cfg.voiceIconPath };
    }
    function vizColors() { return [mix(cfg.topbarColor, "#FFFFFF", 0.72), (hexToRgb(cfg.topbarColor) || [223, 177, 96]).join(",")]; }
    function scriptSrc() {
      // The dashboard's own preview can show a saved theme straight from the dashboard (the widget there is not a client).
      var ps = cfg.animation && cfg.animation.previewSrc;
      if (opts.preview && typeof ps === "string" && /^\/api\/voice-themes\/[0-9a-f-]{36}\/preview$/i.test(ps)) return api.replace(/\/api\/widget\/[^/]+$/, "") + ps;
      return api + "/animation?v=" + encodeURIComponent((cfg.animation && cfg.animation.codeVersion) || "");
    }
    // What a custom animation script is told. The colours follow the brand the way the Voice screen's own theme does: the ground is a
    // light wash of the brand, the liquid a touch of brand in it, the bubble rims a deeper shade of the brand.
    function scriptOptions() {
      var top = cfg.topbarColor, ground = mix(top, "#FFFFFF", 0.82);
      var out = { ground: ground, liquid: mix(ground, top, 0.3), rim: mix(top, "#000000", 0.2), gold: (hexToRgb(top) || [223, 177, 96]).join(","), art: safeUrl(cfg.iconUrls.visualizer) || "" };
      // A prebuilt theme can be tinted (a main colour and a background chosen in the dashboard): they replace the brand-derived ones.
      var tc = cfg.animation && cfg.animation.colors, ok = function (v) { return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v); };
      if (tc && (ok(tc.primary) || ok(tc.background))) {
        if (ok(tc.background)) { out.ground = tc.background; out.liquid = ok(tc.primary) ? mix(tc.background, tc.primary, 0.3) : tc.background; }
        if (ok(tc.primary)) { out.gold = hexToRgb(tc.primary).join(","); out.rim = mix(tc.primary, "#000000", 0.2); }
        out.theme = { primary: ok(tc.primary) ? tc.primary : "", background: ok(tc.background) ? tc.background : "" };
      }
      return out;
    }
    function ensureViz() {
      if (!viz) {
        var c = vizColors(), base = { ground: c[0], gold: c[1], art: safeUrl(cfg.iconUrls.visualizer) };
        vizCustom = !!(cfg.animation && cfg.animation.codeVersion);
        viz = vizCustom
          ? createSandboxedVisualizer($("voice-canvas"), { base: base, src: scriptSrc(), options: scriptOptions(), preview: !!opts.preview })
          : cfg.voiceAnimation === "volt" ? createVoltRing($("voice-canvas"), { colors: voltColors, art: base.art, fallback: cfg.logoFallbackUrl, tint: cfg.logoTint, solid: cfg.voiceRingSolid })
          : createVisualizer($("voice-canvas"), base);
      }
      return viz;
    }
    // Why a turn failed. The visitor only ever sees a plain message; the real reason (what the server answered) is logged to the page's
    // console and, in the dashboard preview, shown on the Voice screen so an admin can see at once what to fix.
    var diagT = 0, diagEl = null;
    function diagNote(text) {
      try { console.warn("[closer-widget] " + text); } catch (e) { /* ignore */ }
      if (!opts.preview) return;
      var stage = $("voice-stage");
      if (!diagEl) { diagEl = document.createElement("div"); diagEl.setAttribute("role", "status"); diagEl.style.cssText = "position:absolute;left:10px;right:10px;top:46px;z-index:6;background:#fff;color:#8a2222;border:1px solid #e8b4b4;border-radius:8px;padding:6px 10px;font:12px/1.4 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.12);word-break:break-word"; stage.appendChild(diagEl); }
      diagEl.textContent = text; diagEl.style.display = "";
      clearTimeout(diagT); diagT = setTimeout(function () { if (diagEl) diagEl.style.display = "none"; }, 25000);
    }
    var VIZSTATE = { speaking: "speaking", listening: "listening", thinking: "thinking" };
    var vizAttached = false, lastVizState = "idle", vizSource = "sim";
    function vizDetach() { if (viz) viz.detachAudio(); vizAttached = false; vizSource = "sim"; }
    // speaking -> the agent's voice through the leveled tap; listening -> the visitor's mic PLUS the ambient swell;
    // thinking -> the ambient swell. Paused / idle / everything else -> nothing attached, so it rests.
    function vizDrive(widgetState, speakSource) {
      var v = ensureViz();
      var s = VIZSTATE[widgetState] || "idle";
      lastVizState = s;
      v.setState(s);
      taps.mic.open = (s === "listening" && !!micStream && !!taps.mic.pre);
      var live = !!tapDest && (s === "speaking" ? !!speakSource : (s === "listening" || s === "thinking"));
      try {
        if (live) {
          if (!vizAttached) { v.attachStream(tapDest.stream); vizAttached = true; }
          vizSource = s === "speaking" ? speakSource : (taps.mic.open ? "mic+ambient" : "ambient");
        } else vizDetach();
      } catch (_e) { vizDetach(); }
    }

    /* diagnostics: data-debug="1" shows live levels and where each turn's time goes */
    function initHud() {
      if (!knobs.debug) return;
      var el = document.createElement("pre");
      el.className = "voice-hud";
      $("voice-stage").appendChild(el);
      every(function () {
        var T = Voice.timing || {};
        var d = function (a, b) { return (a && b) ? ((b - a) / 1000).toFixed(2) + "s" : "-"; };
        el.textContent =
          "state " + Voice.state + "   viz " + lastVizState + "/" + vizSource + "   input " + Voice.engine + "\n" +
          "agent    raw " + taps.speak.rms.toFixed(3) + "  lift x" + taps.speak.g.toFixed(1) + "\n" +
          "visitor  raw " + taps.mic.rms.toFixed(3) + "  lift x" + taps.mic.g.toFixed(1) + (taps.mic.open ? "  (open)" : "") + "\n" +
          "end of turn: " + (Voice.turn ? ((Voice.turn.quietFor / 1000).toFixed(2) + "s quiet of " + (Voice.turn.waitMs / 1000).toFixed(2) + "s  [" + Voice.turn.why + "]" + (Voice.turn.voice ? "  \u25cf voice" : "")) : "-") + "\n" +
          "talk-over: " + (BARGE.off ? "off" : (Voice.bargeOk ? "armed" : "idle")) + "  mic " + Voice.bargeLevel.toFixed(3) + " vs " + Voice.bargeThr.toFixed(3) + "  held " + Voice.bargeRun + "ms\n" +
          "last turn: you stopped -> sent " + d(T.speechEnd, T.sent) + "  | reply+voice " + d(T.sent, T.reply) + "  | first sound " + d(T.reply, T.audioStart) + "\n" +
          "TOTAL (you stopped -> heard) " + d(T.speechEnd, T.audioStart);
      }, 150);
    }

    /* ==================================================================================
       MODES + MASTHEAD
       ================================================================================== */
    function serverSttOk() { return canRecord && !(cfg && cfg.serverStt === false); }   // free setup: the server has no speech-to-text
    function voiceAvailable() { return !!SpeechRecognition || serverSttOk(); }
    function updatePausedUI() {
      var v = $("mode-voice");
      var p = mode === "voice" && Voice.paused;
      v.classList.toggle("paused", p);
      var label = mode === "voice" ? (p ? "Resume the conversation" : "Pause " + COPY.agent) : "Voice mode";
      v.setAttribute("aria-label", label);
      v.title = label;
    }
    function updateModeButtons() {
      $("mode-chat").classList.toggle("selected", mode === "chat");
      $("mode-voice").classList.toggle("selected", mode === "voice");
      $("mode-chat").setAttribute("aria-pressed", String(mode === "chat"));
      $("mode-voice").setAttribute("aria-pressed", String(mode === "voice"));
      updatePausedUI();
    }
    function setMode(next) {
      if (next === mode) return;
      if (cfg.unavailable && next !== "start") return;
      if (next === "voice" && !voiceAvailable()) { $("start-note").textContent = COPY.voiceUnsupported; return; }
      var prev = mode;
      var formWasOpen = $("contact-form").classList.contains("active");
      mode = next;
      $("widget").setAttribute("data-mode", next);
      if (prev === "chat") dictAbort();
      if (prev === "voice") Voice.exit();
      if (formWasOpen) hideContactForm();
      updateModeButtons();
      if (next === "chat") {
        scrollToBottom();
        updateSendButtonPulse();
        if (window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches) $("input").focus({ preventScroll: true });
        if (formWasOpen && awaitingContact && !leadSubmitted) showContactForm();
      } else if (next === "voice") {
        Voice.enter();
      }
    }

    /* ---- open / close (floating launcher) ---- */
    var pageOverflow = null;
    function isFullScreen() { return !!(window.matchMedia && window.matchMedia("(max-width:520px), (max-height:560px)").matches); }
    function fitOpenPanel() {
      var w = $("widget");
      if (inline || !isOpen || !isFullScreen() || !window.visualViewport) { w.style.height = ""; w.style.top = ""; return; }
      w.style.height = window.visualViewport.height + "px";
      w.style.top = window.visualViewport.offsetTop + "px";
    }
    function setOpen(open) {
      if (inline || open === isOpen) return;
      isOpen = open;
      $("frame").classList.toggle("open", open);
      renderLauncher();
      if (open) {
        Transport.event("open");
        if (conversationHistory.length) touchSession();
        if (isFullScreen() && pageOverflow === null) { pageOverflow = document.documentElement.style.overflow; document.documentElement.style.overflow = "hidden"; }
        fitOpenPanel();
        if (mode === "voice") Voice.enter();                     // the launcher click is the gesture that unlocks audio again
        setTimeout(function () {
          if (!isOpen) return;
          var target = mode === "start" ? $("choose-chat") : mode === "chat" ? $("input") : $("mode-voice");
          if (target && !target.disabled) target.focus({ preventScroll: true });
        }, 60);
      } else {
        if (pageOverflow !== null) { document.documentElement.style.overflow = pageOverflow; pageOverflow = null; }
        dictAbort();
        if (mode === "voice") Voice.exit();                      // closing releases the microphone
        var l = $("launch"); if (l) l.focus({ preventScroll: true });
      }
    }

    function init(rawConfig) {
      applyConfig(rawConfig);
      addGreeting();                                             // the transcript is complete from the first moment, in either mode
      restoreTranscript();                                       // a returning visitor's earlier messages, within the retention period

      // Dashboard preview: tell the page which mode the person clicked, so the settings can follow (opts.onModeChoice).
      var chose = function (m) { if (preview && typeof opts.onModeChoice === "function") { try { opts.onModeChoice(m); } catch (e) { /* the page's handler */ } } };
      listen($("choose-chat"), "click", function () { setMode("chat"); chose("chat"); });
      listen($("choose-voice"), "click", function () { setMode("voice"); chose("voice"); });
      listen($("mode-chat"), "click", function () { var was = mode; setMode("chat"); if (was !== "chat") chose("chat"); });
      listen($("mode-voice"), "click", function () { if (mode === "voice") Voice.togglePause(); else { setMode("voice"); chose("voice"); } });
      listen($("voice-retry"), "click", function () { if (mode === "voice") { resumeChat(); Voice.exit(); Voice.enter(); } });
      listen($("send-btn"), "click", function () { sendMessage(); });
      listen($("input"), "keydown", handleKey);
      listen($("input"), "input", function () { autoResize($("input")); });
      listen($("contact-form"), "submit", submitContact);
      listen($("contact-close"), "click", dismissContactForm);
      listen($("contact-skip"), "click", dismissContactForm);
      listen($("head-close"), "click", function () { setOpen(false); });

      if (!voiceAvailable()) {                                   // voice needs speech recognition or a recorder
        ["choose-voice", "mode-voice"].forEach(function (id) { $(id).disabled = true; $(id).title = COPY.voiceUnsupported; });
        $("start-note").textContent = COPY.voiceUnsupported;
      }
      if (!SpeechRecognition) $("dictate-btn").hidden = true;   // dictation in Chat mode uses the browser's speech recognition

      var d = $("dictate-btn");
      listen(d, "mousedown", dictPress);
      listen(d, "mouseup", dictRelease);
      listen(d, "mouseleave", dictRelease);
      listen(d, "touchstart", dictPress, { passive: false });
      listen(d, "touchend", dictRelease, { passive: false });
      listen(d, "touchcancel", dictRelease, { passive: false });
      listen(d, "click", function (e) { if (e.detail === 0) { if (dActive) dictStop(); else if (!isLoading && !awaitingContact) dictStart(true); } }); // keyboard

      listen(document, "keydown", function (e) {
        if (e.key !== "Escape") return;
        if (mode === "chat" && dActive) { e.preventDefault(); dictCancel(); return; }
        if (!inline && isOpen) setOpen(false);
      });
      listen(window, "blur", function () { if (dActive) dictStop(); });
      listen(document, "visibilitychange", function () {
        if (document.hidden) { if (dActive) dictStop(); if (mode === "voice" && !Voice.paused) Voice.pause(); }
      });
      listen(window, "resize", fitOpenPanel);
      if (window.visualViewport) listen(window.visualViewport, "resize", fitOpenPanel);

      // The visualizer re-measures its canvas on window 'resize'; nudge it whenever the stage changes size.
      if (window.ResizeObserver) {
        var raf = 0;
        var ro = new ResizeObserver(function () { cancelAnimationFrame(raf); raf = requestAnimationFrame(function () { window.dispatchEvent(new Event("resize")); }); });
        ro.observe($("voice-stage"));
        cleanups.push(function () { ro.disconnect(); });
      }
      initHud();
    }

    var previewVoiceShown = false;                              // dashboard preview: the Voice screen is shown without a session
    var api$ = {
      host: host,
      // read-only hooks for automated tests
      get mode() { return mode; },
      get voiceState() { return Voice.state; },
      get paused() { return Voice.paused; },
      get isOpen() { return isOpen; },
      get inputEngine() { return Voice.engine; },
      history: function () { return conversationHistory.slice(); },
      vizState: function () { return lastVizState; },
      vizSource: function () { return vizSource; },
      vizStats: function () { return viz && viz.stats ? viz.stats() : null; },
      timing: function () { return Object.assign({}, Voice.timing); },
      levels: function () { return { speak: taps.speak.rms, mic: taps.mic.rms, speakLift: taps.speak.g, micLift: taps.mic.g, amb: amb.gain ? amb.gain.gain.value : 0 }; },
      barge: function () { return { run: Voice.bargeRun, level: Voice.bargeLevel, thr: Voice.bargeThr, ok: Voice.bargeOk }; },
      config: function () { return Object.assign({}, cfg); },
      // controls
      open: function () { setOpen(true); },
      close: function () { setOpen(false); },
      setMode: function (m) { setMode(m); },
      // Dashboard preview only: show a screen. "start" and "chat" as a visitor would see them; "voice" shows the Voice screen without
      // starting the microphone (its animation plays as if the agent were speaking); "voice-live" starts a real voice session, as a
      // visitor's click would: the browser asks for the microphone and the agent's greeting is heard.
      showView: function (v) {
        if (destroyed || !cfg || !preview) return;
        if (v === "voice-live") {
          if (mode === "voice" && !previewVoiceShown) return;   // a real session is already running
          previewVoiceShown = false;
          if (mode === "voice") Voice.enter(); else setMode("voice");
          return;
        }
        if (v === "voice") {
          if (mode === "voice") return;                         // shown already (or a real session runs): leave it
          if (mode === "chat") dictAbort();
          if ($("contact-form").classList.contains("active")) hideContactForm();
          mode = "voice"; $("widget").setAttribute("data-mode", "voice"); updateModeButtons();
          previewVoiceShown = true;
          Voice.setState("speaking");
          return;
        }
        if (v === "start" || v === "chat") { previewVoiceShown = false; setMode(v); }
      },
      update: function (rawConfig) {
        if (destroyed || !cfg) return;
        applyConfig(rawConfig);
        // Switching between a script (custom or a theme) and the standard animation changes the kind of visualizer: swap it now, no page reload.
        if (viz && vizCustom !== !!(cfg.animation && cfg.animation.codeVersion)) {
          try { viz.destroy(); } catch (_e) { /* ignore */ }
          viz = null; vizAttached = false;
          if (mode === "voice") { try { var nv = ensureViz(); if (tapDest) { nv.attachStream(tapDest.stream); nv.detachAudio(); } nv.setState(lastVizState); } catch (_e2) { /* simulated motion */ } }
        } else if (viz) { var c = vizColors(); viz.setColors(c[0], c[1]); viz.setArt(safeUrl(cfg.iconUrls.visualizer)); if (viz.reload && cfg.animation && cfg.animation.codeVersion) viz.reload(scriptOptions(), scriptSrc()); }
      },
      destroy: function () {
        if (destroyed) return;
        destroyed = true; clearInterval(persistTimer); persistSession();
        try { if (mode === "voice") Voice.exit(); dictAbort(); } catch (_e) { /* ignore */ }
        if (pageOverflow !== null) document.documentElement.style.overflow = pageOverflow;
        cleanups.forEach(function (fn) { fn(); });
        timers.forEach(clearInterval);
        clearInterval(levelTimer);
        if (viz) viz.destroy();
        if (badge) badge.destroy();
        if (actx) { try { actx.close(); } catch (_e) { /* ignore */ } }
        host.remove();
      },
    };

    var configReady = opts.config
      ? Promise.resolve(opts.config)
      : fetch(api + "/config", { credentials: "omit" }).then(function (r) {
        if (!r.ok) throw new Error("config " + r.status);
        return r.json();
      });
    api$.ready = configReady.then(function (raw) {
      if (destroyed) return api$;
      init(raw);
      var mountInto = opts.container || document.body;
      var attach = function () { (opts.container || document.body).appendChild(host); };
      if (mountInto) attach(); else document.addEventListener("DOMContentLoaded", attach, { once: true });
      return api$;
    });
    api$.ready.catch(function (error) { console.warn("[closer-widget] Widget not shown:", error && error.message); });
    return api$;
  }

  /* ================================================================== public API + auto-mount from the embed snippet */
  var instances = (window.CloserWidget && window.CloserWidget.instances) || {};
  var CloserWidget = {
    build: BUILD,
    instances: instances,
    // Dashboard preview of the launcher on its own: CloserWidget.badge({ container, config }) -> { update(config), destroy() }
    badge: function (o) {
      var host = document.createElement("div"), sh = host.attachShadow({ mode: "open" }), area = document.createElement("div");
      sh.appendChild(area); o.container.appendChild(host);
      var inst = null, key = "";
      function render(c) {
        var k = JSON.stringify([c.logoBgColor, c.logoColor, c.logoUrl, c.position, c.agentName, c.popupText]);
        if (inst && k === key) return;
        if (inst) inst.destroy();
        key = k;
        inst = LauncherBadge.create(badgeOptions(c, {
          root: sh, parent: area, storageKey: "closer_preview_bubble",
          params: { bubbleDelay: 0.5, bubbleDays: 0, firstStrike: 1.5 },
          onToggle: function () { inst.showBubble(); }, onOpen: function () {},
        }));
      }
      render(o.config || {});
      return { update: render, showBubble: function () { if (inst) inst.showBubble(); }, destroy: function () { if (inst) inst.destroy(); host.remove(); } };
    },
    mount: function (o) {
      if (!o || !/^pk_[A-Za-z0-9_-]{10,40}$/.test(o.key || "")) throw new Error("CloserWidget.mount: a valid key is required");
      return createWidget(o);
    },
  };
  window.CloserWidget = CloserWidget;

  var script = document.currentScript || document.querySelector('script[src*="voice-widget.js"][data-key]');
  if (!script || !script.dataset || !script.dataset.key) return;
  var data = script.dataset;
  if (!/^pk_[A-Za-z0-9_-]{10,40}$/.test(data.key)) return;
  if (instances[data.key]) return;                                // the snippet was pasted twice
  var q = new URLSearchParams(location.search);
  var knobs = {};
  ["debug", "gain", "target", "float", "silence", "barge", "merge"].forEach(function (k) {
    var v = data[k] != null ? data[k] : q.get("closer-" + k);
    if (v != null && v !== "") knobs[k] = v;
  });
  var server = data.server || new URL(script.src, location.href).origin;
  instances[data.key] = createWidget({ key: data.key, server: server, knobs: knobs });
  window.__closer = instances[data.key];
})();
