// SKILL.md files are imported as text (Wrangler Text rule in wrangler.jsonc,
// and the text-modules plugin in vitest.config.ts). Declare the module shape
// so tsc accepts the import; Wrangler generates *.html but not *.md.
declare module "*.md" {
  const value: string;
  export default value;
}
