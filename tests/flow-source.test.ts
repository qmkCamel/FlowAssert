import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { appendAuthoringDocument, describeAuthoringDocument, editAuthoringDocument, editAuthoringHeader, exportAuthoringProject } from '../src/workbench-authoring-document.js'
import { lintWorkbenchFlow, lintWorkbenchSyntax, validationErrorLine } from '../src/workbench-lint.js'
import { compilePlan } from '../src/workbench-plan.js'
import { emptyProject } from '../src/workbench-project.js'
import { assertLocatorOnlyDiff } from '../src/workbench-repair-diff.js'
import { parseWorkbenchFlow } from '../src/workbench-flow.js'

const source = await readFile(new URL('../examples/flows/demo.json', import.meta.url), 'utf8')

it('maps JSON positions to original lines and preserves source on edits and export', async () => {
  const { digest, cards } = describeAuthoringDocument({ yaml: source })
  expect(cards.map(card => card.kind)).toEqual(['launchApp', 'assertVisible', 'tap', 'assertVisible', 'done'])
  const edited = editAuthoringDocument({ yaml: source, digest, index: 2, field: 'accessibilityId', value: 'next' })
  expect(edited.yaml).toBe(source.replace('action-card', 'next'))
  expect(() => assertLocatorOnlyDiff(source, edited.yaml, 2)).not.toThrow()
  expect(() => assertLocatorOnlyDiff(source, edited.yaml.replace('1 actions', '2 actions'), 2)).toThrow()
  expect(editAuthoringHeader({ yaml: source, key: 'platform', value: 'android' }).yaml).toBe(source.replace('ios', 'android'))
  expect(lintWorkbenchFlow(source).map(issue => issue.line)).toEqual([7, 9])
  const invalid = source.replace('"ios"', '"phone"')
  const failure = await compilePlan(invalid, emptyProject()).catch(error => error)
  expect(validationErrorLine(invalid, failure)).toBe(3)
  const { files } = await exportAuthoringProject({ yaml: source, params: {}, publicData: true })
  expect(files['flows/acceptance.json']).toBe(source)
  expect(JSON.parse(files['mobile-mirror.project.json']).flows.acceptance).toBe('flows/acceptance.json')
  expect((await parseWorkbenchFlow(source)).parsed.steps).toHaveLength(5)
})

it('appends a generated YAML step to JSON without losing earlier source or changing targets', () => {
  const yaml = source.replace(',\n    "done"', '')
  const addition = 'name: Extra\nplatform: ios\nappId: com.example.mobilemirror.mock\n---\n- assertNotVisible: {text: "x"}\n'
  const appended = appendAuthoringDocument({ yaml, addition })
  expect(JSON.parse(appended.yaml).steps.at(-1)).toEqual({ assertNotVisible: { text: 'x' } })
  expect(appended.yaml.startsWith(yaml.slice(0, yaml.indexOf('1 actions')))).toBe(true)
  expect(() => appendAuthoringDocument({ yaml: source, addition })).toThrow('after-done')
  expect(() => appendAuthoringDocument({ yaml, addition: addition.replace('ios', 'android') })).toThrow('target-mismatch')
})

it('rejects malformed JSON, duplicate keys, unsupported headers and missing assertions before execution', async () => {
  const trailingComma = source.replace('Hello, harness.', 'Text with ,] and ,}').replace('"done"', '"done",')
  expect(lintWorkbenchSyntax(trailingComma)[0]).toMatchObject({ code: 'json-syntax', line: 11 })
  for (const invalid of [source.replace('"done"', '"done",'), source.replace('"ios"', '"ios", "platform":"ios"'), '{"steps":{}}']) {
    expect(lintWorkbenchSyntax(invalid)[0]?.code).toMatch(/^json-/)
    await expect(compilePlan(invalid, emptyProject())).rejects.toThrow()
  }
  await expect(compilePlan(source.replace('"steps":', '"unknown":true, "steps":'), emptyProject())).rejects.toThrow()
  await expect(compilePlan(JSON.stringify({ ...JSON.parse(source), steps: ['launchApp', 'done'] }), emptyProject())).rejects.toThrow('assertion')
})
