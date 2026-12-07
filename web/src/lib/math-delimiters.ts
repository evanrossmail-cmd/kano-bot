/**
 * Converts LaTeX \\(...\\) and \\[...\\] delimiters to remark-math $ / $$ outside code fences and inline code,
 * and turns a line that is only `$$...$$` into block maths: remark-math reads `$$` on one line as inline
 * maths, but that is how models usually write a displayed equation.
 */
export function normalizeMathDelimiters(input: string): string {
  if (!input.includes('\\(') && !input.includes('\\[') && !input.includes('$$')) return input;
  const segments = input.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg
        .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body: string) => `\n$$\n${body.trim()}\n$$\n`)
        .replace(/^([ \t]*)\$\$((?:(?!\$\$)[^\n])+)\$\$[ \t]*$/gm, (_m, indent: string, body: string) => `${indent}$$\n${indent}${body.trim()}\n${indent}$$`)
        .replace(/\\\(([^\n]+?)\\\)/g, (_m, body: string) => `$${body.trim()}$`);
    })
    .join('');
}
