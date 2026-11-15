/**
 * Serializes a value for safe embedding inside a <script type="application/ld+json"> tag.
 *
 * `JSON.stringify` alone is not enough: a string containing `</script>` would close the
 * tag and allow HTML injection. Escaping `<`, `>`, `&` and the JS line separators keeps
 * the payload valid JSON while preventing the HTML parser from breaking out.
 */
export function serializeJsonLd(value: unknown): string {
  const json = JSON.stringify(value);
  if (!json) return '';

  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
