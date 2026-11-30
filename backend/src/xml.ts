/** A small XML reader for the documents the app parses (IB Flex statements,
 * xlsx parts): elements, attributes and text, like xml.etree's iter/findtext. */
export interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const unescapeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e] ?? m);

export class XmlParseError extends Error {}

/** Parse a document; throws XmlParseError when it is not well-formed enough to read. */
export function parseXml(src: string): XmlElement {
  const root: XmlElement = { tag: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlElement[] = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(src))) {
    if (m.index !== last) throw new XmlParseError("not well-formed (invalid token)");
    last = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2] !== undefined) {
      if (stack.length < 2 || top.tag !== m[2]) throw new XmlParseError("mismatched tag");
      stack.pop();
    } else if (m[3] !== undefined) {
      const attrs: Record<string, string> = {};
      for (const a of m[4].matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unescapeXml(a[2] ?? a[3]);
      const el: XmlElement = { tag: m[3], attrs, children: [], text: "" };
      if (stack.length === 1 && root.children.length) throw new XmlParseError("junk after document element");
      top.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] !== undefined) {
      if (stack.length === 1) {
        if (m[6].trim()) throw new XmlParseError("syntax error");
      } else top.text += unescapeXml(m[6]);
    }
  }
  if (last !== src.length || stack.length !== 1 || root.children.length !== 1) throw new XmlParseError("no element found");
  return root.children[0];
}

/** Every element with this tag, document order, the root included (Element.iter). */
export function* iter(el: XmlElement, tag: string): Generator<XmlElement> {
  if (el.tag === tag) yield el;
  for (const c of el.children) yield* iter(c, tag);
}

/** Element.findtext(tag): the text of the first direct child, "" if empty, null if absent. */
export const findtext = (el: XmlElement, tag: string): string | null => el.children.find((c) => c.tag === tag)?.text ?? null;
