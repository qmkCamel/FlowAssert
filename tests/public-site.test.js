import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { examples, parseFlow, applyStep, executeFlow, convertFlow } from '../site/playground.js';
import { copy } from '../site/copy.js';
import { buildSite } from '../scripts/site/build.mjs';

describe('public browser Mock', () => {
  it('runs the shared JSON case and keeps its original text when an assertion fails', async () => {
    const source = await readFile(new URL('../examples/flows/demo.json', import.meta.url), 'utf8');
    const plan = parseFlow(source);
    expect(plan.steps).toEqual(parseFlow(examples.pass).steps);
    const edited = source.replace('1 actions received', '2 actions received');
    const result = await executeFlow(parseFlow(edited), { delay: 0 });
    expect(result).toMatchObject({ format: 'json', source: edited, status: 'failed', count: 1 });
    expect(result.steps[3]).toMatchObject({ status: 'failed', expected: '2 actions received' });
    expect(result.steps[4].status).toBe('skipped');
  });
  it('round trips both formats without changing literal text or commands', () => {
    for (const source of [...Object.values(examples), 'name: "中文 # 1"\nplatform: ios\n---\n- assertNotVisible: {text: "false"}\n']) {
      const json = convertFlow(source, 'json');
      expect(JSON.parse(json).steps).toBeInstanceOf(Array);
      expect(parseFlow(convertFlow(json, 'yaml')).steps).toEqual(parseFlow(source).steps);
    }
    expect(parseFlow('{name: A, platform: ios}\n---\n- done').format).toBe('yaml');
  });
  it.each([
    ['trailing comma', '{"name":"A","platform":"ios","steps":["done",]}', 'json'],
    ['duplicate key', '{"name":"A","platform":"ios","steps":[],"steps":["done"]}', 'json'],
    ['escaped duplicate', String.raw`{"name":"A","platform":"ios","steps":[{"assertVisible":{"text":"X","\u0074ext":"Y"}}]}`, 'json'],
    ['missing list', '{"name":"A","platform":"ios"}', 'jsonShape'],
    ['run result', '{"name":"A","platform":"ios","status":"passed","steps":["done"]}', 'header'],
    ['other app', '{"name":"A","platform":"ios","appId":"other.app","steps":["done"]}', 'header'],
    ['invalid argument', '{"name":"A","platform":"ios","steps":[{"tap":{"id":"x"}}]}', 'command'],
    ['steps after done', '{"name":"A","platform":"ios","steps":["done","launchApp"]}', 'done'],
    ['too many steps', JSON.stringify({ name: 'A', platform: 'ios', steps: Array(41).fill('launchApp') }), 'steps'],
  ])('rejects JSON with %s', (_, source, code) => {
    expect(() => parseFlow(source)).toThrow(expect.objectContaining({ code }));
  });
  it('executes edited YAML and retains a failure with unexecuted following steps', async () => {
    const passed = await executeFlow(parseFlow(examples.pass), { delay: 0 });
    const failed = await executeFlow(parseFlow(examples.fail), { delay: 0 });
    const doubled = await executeFlow(parseFlow(examples.double), { delay: 0 });
    expect(passed).toMatchObject({ status: 'passed', count: 1, origin: 'flowassert-browser-mock' });
    expect(failed).toMatchObject({ status: 'failed', count: 1, scope: 'simulation-not-device-evidence' });
    expect(failed.steps.map(step => step.status)).toEqual(['passed', 'passed', 'passed', 'failed', 'skipped']);
    expect(failed.steps[3]).toMatchObject({ expected: '2 actions received', snapshot: { count: 1 } });
    expect(doubled).toMatchObject({ status: 'passed', count: 2, platform: 'android' });
    expect(passed.steps[2].snapshot.count).toBe(1);
  });
  it('matches literal visible text and supports negative assertions without resetting on launch', () => {
    expect(applyStep({ action: 'assertVisible', expected: '.*' }, 1).status).toBe('failed');
    expect(applyStep({ action: 'assertNotVisible', expected: '2 actions received' }, 1).status).toBe('passed');
    expect(applyStep({ action: 'assertNotVisible', expected: '1 actions received' }, 1).status).toBe('failed');
    expect(applyStep({ action: 'launchApp' }, 2).snapshot.count).toBe(2);
  });
  it('cancels before dispatch and does not execute queued steps', async () => {
    const controller = new AbortController();
    const events = [];
    const result = await executeFlow(parseFlow(examples.double), { delay: 1, signal: controller.signal,
      onStep(event) { events.push(event); if (event.phase === 'passed') controller.abort(); } });
    expect(result.status).toBe('cancelled');
    expect(result.steps.map(step => step.status)).toEqual(['passed', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(result.count).toBe(0);
  });
  it.each([
    ['unknown actions', examples.pass.replace('- launchApp', '- runScript: https://example.com/script.js')],
    ['unknown arguments', examples.pass.replace('accessibilityId: action-card', 'accessibilityId: action-card\n    retries: 5')],
    ['non Mock apps', examples.pass.replace('com.example.mobilemirror.mock', 'com.example.other')],
    ['duplicate keys', examples.pass.replace('platform: ios', 'platform: ios\nplatform: android')],
    ['YAML aliases', 'name: &name Demo\nplatform: ios\n---\n- assertVisible: {text: *name}'],
    ['custom tags', 'name: !!js/function hello\nplatform: ios\n---\n- done'],
    ['steps after done', examples.pass + '- tap: {accessibilityId: action-card}\n'],
    ['more than 40 steps', 'name: Many\nplatform: ios\n---\n' + '- launchApp\n'.repeat(41)],
    ['oversized input', '#'.repeat(12001)],
  ])('rejects %s instead of pretending to execute it', (_, source) => {
    expect(() => parseFlow(source)).toThrow();
  });
  it('provides both languages for all static and dynamic UI strings', async () => {
    const html = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
    const keys = [...html.matchAll(/data-(?:i18n|label|alt)="([^"]+)"/g)].map(match => match[1]);
    for (const language of ['en', 'zh-CN']) for (const key of keys) expect(copy[language][key], key).toBeTruthy();
    expect(Object.keys(copy.en)).toEqual(Object.keys(copy['zh-CN']));
  });
  it('publishes only the static allowlist with identical approved video bytes and local dependencies', async () => {
    const output = await mkdtemp(join(tmpdir(), 'flowassert-site-build-'));
    try {
      await buildSite(output);
      expect((await readdir(output)).sort()).toEqual(['.nojekyll', 'app.js', 'assets', 'copy.js', 'index.html', 'playground.js', 'styles.css', 'vendor']);
      const video = await readFile(join(output, 'assets/flowassert-introduction.zh-CN.mp4'));
      expect(video.equals(await readFile(new URL('../docs/communications/product-video/flowassert-introduction.zh-CN.mp4', import.meta.url)))).toBe(true);
      expect(await readFile(join(output, 'assets/subtitles.zh-CN.vtt'), 'utf8')).toMatch(/^WEBVTT/);
      expect(await readFile(join(output, 'vendor/yaml/index.js'), 'utf8')).toContain('./dist/index.js');
      expect(await readFile(join(output, 'vendor/yaml/LICENSE'), 'utf8')).toContain('ISC');
    } finally { await rm(output, { recursive: true, force: true }); }
  });
});
