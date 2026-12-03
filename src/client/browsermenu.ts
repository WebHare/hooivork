/* A right click with Ctrl+Shift held always shows the browser's own context menu, eg. to inspect an element when
   debugging. A capturing listener on the window runs before any other handler (React's included, which listen on
   the root) and stops the event there, so no handler can call preventDefault() and show Hooivork's menu instead */
window.addEventListener("contextmenu", event => {
  if (event.ctrlKey && event.shiftKey)
    event.stopImmediatePropagation();
}, { capture: true });
