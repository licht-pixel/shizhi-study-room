// Static built-HTML inspection only; not a general HTML sanitizer or bundle scanner.
export function extractReferences(html) {
  const references = [];
  const tags = /<([A-Za-z][\w:-]*)\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/g;
  for (const tag of html.replace(/<!--[\s\S]*?-->/g, "").matchAll(tags)) {
    const attributes =
      /(?:^|\s)(src|href|action|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    for (const attribute of tag[2].matchAll(attributes)) {
      references.push({
        tag: tag[1].toLowerCase(),
        attribute: attribute[1].toLowerCase(),
        value: attribute[2] ?? attribute[3],
      });
    }
  }
  return references;
}

// Pinned upstream attributions already present in the license page. These are
// navigation-only exceptions, not allowed remote resource origins.
const LICENSE_ATTRIBUTION_URLS = new Set([
  "https://github.com/mattpocock/skills/blob/24fe0ef7737efae15c87225755e9f6f5965e4888/skills/productivity/teach/SKILL.md",
  "https://github.com/zrt-ai-lab/ViNote/tree/e8e46a144caa718eb85bf053619892fc261fc1f9",
]);

// A user-clicked documentation link is not an automatically loaded resource.
// Keep exceptions exact and tag-specific; attribution exceptions are license-page-only.
export function isApprovedDocumentationLink(reference, url) {
  if (reference.tag !== "a" || reference.attribute !== "href") return false;
  return (
    url.href === "https://mineru.net/apiManage/docs" ||
    (reference.page === "/licenses.html" &&
      LICENSE_ATTRIBUTION_URLS.has(url.href))
  );
}
