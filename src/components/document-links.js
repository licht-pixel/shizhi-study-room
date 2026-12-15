export function isDocumentAssetUrl(value) {
  return (
    typeof value === "string" &&
    /^\/api\/document-editions\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/assets\/[a-f0-9]{64}$/.test(
      value,
    )
  );
}

export function citationPage(source) {
  const value = source.page_number ?? source.page;
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function citationHref(source) {
  if (typeof source.doc_id !== "string" || !source.doc_id) return null;
  const params = new URLSearchParams({ doc: source.doc_id });
  const page = citationPage(source);
  if (page !== undefined) params.set("page", String(page));
  if (typeof source.edition_id === "string" && source.edition_id)
    params.set("edition", source.edition_id);
  // Reconstruct internal links; never navigate a citation_url supplied by document text.
  return `/knowledge?${params}`;
}
