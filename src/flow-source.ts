import { Document, isMap, isSeq, parseAllDocuments, YAMLParseError, type ParseOptions, type ParsedNode } from 'yaml'

// A flow-style YAML header may also start with "{". Keep its document separator.
export function flowFormat(source: string): 'json' | 'yaml' {
  return /^\s*(?:\{|\[)/.test(source) && !/^---(?:[ \t#]|$)/m.test(source) ? 'json' : 'yaml'
}

function jsonErrorOffset(source: string, error: unknown): number {
  const position = error instanceof SyntaxError && /at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(error.message)
  if (position) return Math.min(Number(position[1]), source.length)
  // V8 may only quote the surrounding text for a trailing comma. Skip quoted
  // strings so punctuation inside an assertion cannot move its diagnostic.
  for (const token of source.matchAll(/"(?:\\.|[^"\\])*"|,\s*[\]}]/g)) {
    if (token[0][0] === ',') return token.index + token[0].length - 1
  }
  return 0
}

/**
 * Expose the same header and step documents to the planner, editors and browser
 * Mock. Retain node ranges in the submitted text for diagnostics and field edits.
 */
export function parseFlowDocuments(source: string, options: ParseOptions = {}): Document<ParsedNode>[] {
  if (flowFormat(source) === 'yaml') return parseAllDocuments(source, options)

  // JSON.parse enforces JSON syntax. The AST pass also rejects duplicate keys,
  // including escaped spellings, which JSON.parse alone would silently replace.
  try { JSON.parse(source) } catch (error) {
    const doc = new Document<ParsedNode>()
    const offset = options.lineCounter ? jsonErrorOffset(source, error) : 0
    if (options.lineCounter) {
      options.lineCounter.addNewLine(0)
      for (const line of source.matchAll(/\r\n?|\n/g)) options.lineCounter.addNewLine(line.index + line[0].length)
    }
    doc.errors.push(new YAMLParseError([offset, offset], 'UNEXPECTED_TOKEN', 'Invalid JSON. Check double quotes, commas and brackets.'))
    return [doc]
  }
  const docs = parseAllDocuments(source, { ...options, schema: 'json', uniqueKeys: true })
  const header = docs[0]
  if (!header || docs.length !== 1 || header.errors.length || !isMap(header.contents)) return docs
  const steps = header.contents.items.find(pair => pair.key.toJSON() === 'steps')?.value
  if (!isSeq(steps)) return docs
  header.delete('steps')
  const body = new Document<ParsedNode>()
  body.contents = steps
  return [header, body]
}
