/* Copying text puts it on the clipboard without Hooivork's looks. By itself a browser adds the computed colours, fonts
   and backgrounds to the HTML it copies, so text copied in dark mode is pasted as a dark area with light text. This
   builds that HTML itself: the selected elements (lists, tables, links, bold, code) without any styling. */

/** The attributes that say something about the content. All others (class, style, data-*, ...) are left out */
const keptAttributes = ["href", "src", "alt", "title", "colspan", "rowspan", "start"];

/** Controls and drawings, which aren't text to copy */
const skippedElements = "button, input, select, textarea, svg, script, style, iframe";

const inlineFormatting = "a, b, strong, i, em, s, del, code, kbd, sub, sup";
const tableParts = "table, thead, tbody, tfoot, tr";

/** An element like the source, without its content and its styling */
function copyElement(source: Element): HTMLElement {
  // Without its styling, a span shown as a block (eg. a line of a diff) would run on in the line before it
  const tag = source.localName === "span" && getComputedStyle(source).display === "block" ? "div" : source.localName;
  const copy = document.createElement(tag);
  for (const name of keptAttributes) {
    const value = source.getAttribute(name);
    if (value !== null) {
      const isUrl = (name === "href" || name === "src") && URL.canParse(value, document.baseURI);
      copy.setAttribute(name, isUrl ? new URL(value, document.baseURI).href : value);
    }
  }
  return copy;
}

/** Add text, keeping the line breaks and spaces that were only visible because of the CSS white-space property */
function appendText(target: Node, text: string, parent: Element | null) {
  if (!parent || parent.closest("pre") || !/^(pre|break-spaces)/.test(getComputedStyle(parent).whiteSpace)) {
    target.appendChild(document.createTextNode(text));
    return;
  }
  text.split("\n").forEach((line, index) => {
    if (index)
      target.appendChild(document.createElement("br"));
    target.appendChild(document.createTextNode(line.replace(/ (?= )/g, "\u00a0")));
  });
}

/** Add the part of a node that is in the range, as far as it is visible (eg. not the inside of a closed <details>) */
function appendSelected(target: Node, node: Node, range: Range) {
  if (!range.intersectsNode(node))
    return;
  if (node instanceof Text) {
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end > start)
      appendText(target, node.data.slice(start, end), node.parentElement);
  } else if (node instanceof Element) {
    // checkVisibility() is also false for display: contents, whose children are visible
    if (node.matches(skippedElements) || (!node.checkVisibility() && getComputedStyle(node).display !== "contents"))
      return;
    const copy = copyElement(node);
    for (const child of node.childNodes)
      appendSelected(copy, child, range);
    target.appendChild(copy);
  }
}

function getUnstyledHtml(range: Range): string {
  let content: Node = document.createDocumentFragment();
  const root = range.commonAncestorContainer;
  if (root instanceof Text)
    appendSelected(content, root, range);
  else
    for (const child of root.childNodes)
      appendSelected(content, child, range);

  /* Add what the selection is inside of, as far as it matters: list items need their list, rows their table, and code
     of several lines its <pre> */
  const multiline = range.toString().includes("\n");
  let inTable = root instanceof Element && root.matches(tableParts);
  for (let element = root instanceof Element ? root : root.parentElement; element; element = element.parentElement) {
    if (inTable && !element.matches(tableParts))
      inTable = false;
    if (inTable
      || element.matches(inlineFormatting)
      || (element === root && element.matches("ul, ol"))
      || (multiline && element.matches("pre"))) {
      const wrapper = copyElement(element);
      wrapper.appendChild(content);
      content = wrapper;
    }
    if (element.localName === "table")
      inTable = false;
  }

  const container = document.createElement("div");
  container.appendChild(content);
  return container.innerHTML;
}

document.addEventListener("copy", event => {
  const selection = getSelection();
  // Text fields copy plain text already
  if (event.defaultPrevented || !event.clipboardData || !selection || selection.isCollapsed || !selection.rangeCount
    || (event.target instanceof Element && event.target.closest("input, textarea")))
    return;
  let html = "";
  for (let i = 0; i < selection.rangeCount; ++i) // Firefox can select several ranges
    html += getUnstyledHtml(selection.getRangeAt(i));
  event.clipboardData.setData("text/plain", selection.toString());
  event.clipboardData.setData("text/html", html);
  event.preventDefault();
});
